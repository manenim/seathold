const assert = require("node:assert/strict");
const { writeFileSync } = require("node:fs");
const { cpus } = require("node:os");
process.env.NODE_ENV = "test";
process.env.QUIET = "1";
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || "";
assert(
  process.env.DATABASE_URL,
  "TEST_DATABASE_URL must point to a disposable Postgres database",
);
const validator = require("@apidevtools/swagger-parser");
const { build } = require("../dist/main");
const { connect, migrate } = require("../dist/db");
const db = connect(process.env.DATABASE_URL);
const bench = process.argv.includes("--bench");
async function run() {
  await migrate(db);
  await validator.validate(require("../public/openapi.json"));
  const app = await build();
  await app.listen(0, "127.0.0.1");
  const base = (await app.getUrl()) + "/v1/";
  const tokens = [];
  async function request(t, route, method = "GET", key, payload) {
    const headers = {};
    if (t) headers.authorization = "Bearer " + t;
    if (key) headers["idempotency-key"] = key;
    if (payload) headers["content-type"] = "application/json";
    const start = performance.now();
    const res = await fetch(base + route, {
      method,
      headers,
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    return {
      status: res.status,
      data,
      replayed: res.headers.has("idempotency-replayed"),
      ms: performance.now() - start,
      lock: Number(res.headers.get("server-timing")?.split("=")[1]),
    };
  }
  async function session() {
    const r = await request(null, "sessions", "POST");
    assert.equal(r.status, 201, JSON.stringify(r.data));
    tokens.push(r.data.eventId);
    return r.data.token;
  }
  try {
    for (const path of [
      "/",
      "/health",
      "/docs",
      "/openapi.json",
      "/app.js",
      "/style.css",
      "/swagger-ui-bundle.js",
      "/architecture.svg",
      "/report.json",
      "/source.zip",
    ]) {
      const response = await fetch(new URL(path, base));
      assert.equal(response.status, 200, path);
      assert((await response.arrayBuffer()).byteLength > 8);
    }
    const t = await session();
    const hold = (key, buyer, seat = "A7") =>
      request(t, "holds", "POST", key, { buyer, seat });
    const stats = (a) => {
      a.sort((a, b) => a - b);
      return {
        count: a.length,
        p50: +a[Math.ceil(a.length * 0.5) - 1].toFixed(2),
        p95: +a[Math.ceil(a.length * 0.95) - 1].toFixed(2),
        max: +a.at(-1).toFixed(2),
      };
    };
    // All clients wait at a common barrier. The pool has eight connections.
    let release;
    const ready = new Promise((r) => (release = r));
    const jobs = Array.from({ length: 100 }, (_, i) =>
      ready.then(() => hold("race-" + i, "buyer" + i)),
    );
    release();
    const all = await Promise.all(jobs);
    const wins = all.filter((r) => r.status === 201),
      lost = all.filter(
        (r) => r.status === 409 && r.data.code === "seat_unavailable",
      );
    assert.equal(wins.length, 1, JSON.stringify(all.slice(0, 2)));
    assert.equal(lost.length, 99);
    const owners = await db.query(
      "SELECT id FROM sh_holds WHERE event=$1 AND state='held'",
      [tokens[0]],
    );
    assert.deepEqual(owners.rows, [{ id: wins[0].data.id }]);
    const report = {
      node: process.version,
      postgres: (await db.query("SHOW server_version")).rows[0].server_version,
      cpu: cpus()[0]?.model,
      connections: 8,
      clients: 100,
      successMs: stats(wins.map((x) => x.ms)),
      conflictMs: stats(lost.map((x) => x.ms)),
      lockStatementMs: stats(all.map((x) => x.lock)),
      errors: 0,
      owners: owners.rowCount,
    };
    console.log(JSON.stringify(report));
    const first = wins[0].data,
      path = "holds/" + first.id;
    const retry = await hold("race-" + first.buyer.slice(5), first.buyer);
    assert(retry.replayed);
    assert.deepEqual(first, retry.data);
    assert.equal(
      (await hold("race-0", "other")).data.code,
      "key_reused_with_different_request",
    );
    const same = await Promise.all(
      Array.from({ length: 16 }, () => hold("same", "Lee", "B7")),
    );
    assert.equal(new Set(same.map((r) => r.data.id)).size, 1);
    assert.equal(same.filter((r) => r.replayed).length, 15);
    assert(same.every((r) => r.status === 201));
    const actionPath = "holds/" + same[0].data.id;
    const actions = await Promise.all([
      request(t, actionPath + "/confirm", "POST", "approve"),
      request(t, actionPath, "DELETE", "drop"),
    ]);
    assert.deepEqual(actions.map((x) => x.status).sort(), [200, 409]);
    const other = await session();
    assert.equal((await request(other, path)).status, 404);
    assert.equal(
      (await request(other, path + "/confirm", "POST", "other")).status,
      404,
    );
    assert.equal((await request(null, "event")).status, 401);
    assert.equal(
      (await request(t, "holds", "POST", "bad", { seat: "X1", buyer: "bad" }))
        .status,
      400,
    );
    assert.equal((await hold(null, "Z")).status, 400);
    const cancel = await hold("c1", "Kim", "A8");
    const cp = "holds/" + cancel.data.id;
    assert.equal(
      (await request(t, cp, "DELETE", "cancel")).data.state,
      "cancelled",
    );
    assert((await request(t, cp, "DELETE", "cancel")).replayed);
    const rebook = await hold("c2", "Bob", "A8");
    assert.equal(rebook.status, 201);
    const conf = await request(
      t,
      "holds/" + rebook.data.id + "/confirm",
      "POST",
      "confirm",
    );
    assert.equal(conf.data.state, "confirmed");
    assert.equal((await request(t, "clock", "POST")).status, 200);
    assert.equal((await request(t, path)).data.state, "expired");
    assert.equal((await hold("c3", "Dana", "A8")).status, 409);
    const next = await hold("fresh", "Sam");
    assert.equal(next.status, 201);
    assert.equal(
      (await request(t, path + "/confirm", "POST", "old")).status,
      409,
    );
    assert.equal((await request(t, path, "DELETE", "old-cancel")).status, 409);
    const snap = await request(t, "event");
    assert.equal(
      snap.data.seats.find((x) => x.seat === "A7").holdId,
      next.data.id,
    );
    assert.deepEqual(
      snap.data.history.filter((x) => x.seat === "A7").map((x) => x.state),
      ["held", "expired", "held"],
    );
    // The test-only broken strategy splits read and write at a deterministic barrier.
    const clients = await Promise.all([db.connect(), db.connect()]);
    try {
      const results = await Promise.all(
        clients.map((c) =>
          c.query(
            "SELECT count(*)::int AS n FROM sh_holds WHERE event=$1 AND seat='B8'",
            [tokens[0]],
          ),
        ),
      );
      assert(results.every((r) => r.rows[0].n === 0));
      const attempts = await Promise.allSettled(
        clients.map((c) =>
          c.query(
            "INSERT INTO sh_holds(event,seat,buyer,state,created,expires) VALUES($1,'B8','test','held',now(),now()+interval '1 minute')",
            [tokens[0]],
          ),
        ),
      );
      assert.equal(
        attempts.filter(
          (x) => x.status === "rejected" && x.reason.code === "23505",
        ).length,
        1,
      );
    } finally {
      clients.forEach((c) => c.release());
    }
    await db.query("UPDATE sh_events SET expires=now() WHERE id=$1", [
      tokens[0],
    ]);
    assert.equal((await request(t, "event")).status, 401);
    console.log(
      "PASS race, receipts, duplicate requests, opposing transitions, isolation, expiry, stale owner, index and validation",
    );
    if (bench)
      writeFileSync(
        "public/report.json",
        JSON.stringify(report, null, 2) + "\n",
      );
  } finally {
    await app.close();
    await db.query("DELETE FROM sh_events WHERE id=ANY($1::uuid[])", [tokens]);
    await db.end();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
