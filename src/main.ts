import "reflect-metadata";
import {
  Module,
  Controller,
  Get,
  Post,
  Delete,
  Req,
  Res,
  Param,
  Body,
  HttpException,
  HttpCode,
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import {
  FastifyAdapter,
  NestFastifyApplication,
} from "@nestjs/platform-fastify";
import type { FastifyRequest as Request, FastifyReply as Reply } from "fastify";
import { connect, migrate } from "./db";
import { Reservations, fail, Action, seats } from "./reservations";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

let pending: Promise<Reservations> | undefined;
function service() {
  if (!pending)
    pending = (async () => {
      const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
      if (!url) fail(503, "database_not_configured");
      const db = connect(url);
      try {
        if (process.env.AUTO_MIGRATE === "true" || process.env.VERCEL)
          await migrate(db);
        return new Reservations(db);
      } catch (e) {
        await db.end();
        throw e;
      }
    })().catch((e) => {
      pending = undefined;
      throw e;
    });
  return pending;
}
function token(req: Request) {
  return (
    req.headers.authorization?.match(/^Bearer ([a-f0-9]{48})$/)?.[1] ??
    fail(401, "bearer_token_required")
  );
}
function uuid(id: string) {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id))
    fail(400, "invalid_hold_id");
  return id.toLowerCase();
}
async function submit(req: Request, res: Reply, a: Action) {
  const t = token(req);
  const key = req.headers["idempotency-key"];
  if (typeof key !== "string" || !/^[-_.a-zA-Z0-9]{1,96}$/.test(key))
    fail(400, "invalid_idempotency_key");
  const r = await (await service()).write(t, key, a);
  if (r.replay) res.header("Idempotency-Replayed", "true");
  if (r.wait !== undefined)
    res.header("Server-Timing", "row;dur=" + r.wait.toFixed(2));
  res.code(r.status);
  return r.body;
}

@Controller("v1")
class HoldController {
  @Post("sessions") async create() {
    return (await service()).create();
  }
  @Post("clock") @HttpCode(200) async clock(@Req() req: Request) {
    return (await service()).advance(token(req));
  }
  @Get("event") async event(@Req() req: Request) {
    return (await service()).read(token(req));
  }
  @Get("holds/:id") async get(@Param("id") id: string, @Req() req: Request) {
    return (await service()).read(token(req), uuid(id));
  }
  @Post("holds") hold(
    @Body() b: any,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Reply,
  ) {
    if (
      !b ||
      !seats.includes(b.seat) ||
      typeof b.buyer !== "string" ||
      !/^[a-zA-Z0-9_-]{1,24}$/.test(b.buyer) ||
      Object.keys(b).length !== 2
    )
      fail(400, "invalid_seat_or_buyer");
    return submit(req, res, { op: "hold", seat: b.seat, buyer: b.buyer });
  }
  @Post("holds/:id/confirm") confirm(
    @Param("id") id: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Reply,
  ) {
    return submit(req, res, { op: "confirm", id: uuid(id) });
  }
  @Delete("holds/:id") cancel(
    @Param("id") id: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Reply,
  ) {
    return submit(req, res, { op: "cancel", id: uuid(id) });
  }
}
@Controller()
class SiteController {
  @Get("health") async health() {
    await (await service()).pool.query("SELECT 1");
    return { status: "ready", database: "postgresql" };
  }
  @Get("/") home(@Res() res: Reply) {
    return res.type("text/html").send(readFileSync("public/index.html"));
  }
  @Get("docs") docs(@Res() res: Reply) {
    return res.type("text/html").send(readFileSync("public/docs.html"));
  }
  @Get("openapi.json") spec(@Res() res: Reply) {
    return res
      .type("application/json")
      .send(readFileSync("public/openapi.json"));
  }
}
@Module({ controllers: [HoldController, SiteController] })
class AppModule {}
export async function build() {
  const adapter = new FastifyAdapter({
    bodyLimit: 4096,
    routerOptions: { ignoreTrailingSlash: true },
  });
  const server = adapter.getInstance();
  const rates = new Map<string, number>();
  let minute = 0;
  server.addHook("onRequest", async (req, res) => {
    res
      .header("X-Request-Id", randomUUID())
      .header("Cache-Control", "no-store")
      .header("X-Content-Type-Options", "nosniff");
    if (!req.url.startsWith("/v1/")) return;
    const m = Math.floor(Date.now() / 60000);
    if (m !== minute) {
      rates.clear();
      minute = m;
    }
    const create = req.url.startsWith("/v1/sessions");
    const ip = process.env.VERCEL
      ? String(req.headers["x-real-ip"] || req.ip)
      : req.ip;
    const k = ip + ":" + create;
    const n = (rates.get(k) || 0) + 1;
    rates.set(k, n);
    if (n > (create ? 24 : 360))
      return res
        .code(429)
        .header("Retry-After", "60")
        .send({ code: "rate_limited" });
  });
  server.addHook("onResponse", async (req, res) => {
    if (process.env.QUIET !== "1")
      console.log(
        JSON.stringify({
          route: req.routeOptions.url,
          status: res.statusCode,
          id: res.getHeader("x-request-id"),
          ms: Math.round(res.elapsedTime),
        }),
      );
  });
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    adapter,
    { logger: ["error"] },
  );
  app.useGlobalFilters({
    catch(e: any, ctx: any) {
      const res = ctx.switchToHttp().getResponse();
      if (e instanceof HttpException)
        return res.code(e.getStatus()).send(e.getResponse());
      if (e.statusCode === 400 || e.statusCode === 413 || e.statusCode === 415)
        return res.code(e.statusCode).send({ code: "invalid_body" });
      console.error("request failure", e.code || e.name);
      return res.code(503).send({ code: "temporarily_unavailable" });
    },
  });
  // The same assets are served directly from public on Vercel.
  for (const file of [
    "app.js",
    "style.css",
    "swagger-ui.css",
    "swagger-ui-bundle.js",
    "source.zip",
    "architecture.svg",
    "report.json",
  ]) {
    server.get("/" + file, async (_, res) =>
      res
        .type(
          file.endsWith(".js")
            ? "application/javascript"
            : file.endsWith(".css")
              ? "text/css"
              : file.endsWith(".svg")
                ? "image/svg+xml"
                : file.endsWith(".json")
                  ? "application/json"
                  : "application/zip",
        )
        .send(readFileSync("public/" + file)),
    );
  }
  return app;
}
async function bootstrap() {
  const app = await build();
  await app.listen(
    Number(process.env.PORT || 3100),
    process.env.HOST || "0.0.0.0",
  );
}
if (process.env.NODE_ENV !== "test") void bootstrap();
