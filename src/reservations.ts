import { Pool, PoolClient } from "pg";
import { createHash, randomBytes } from "node:crypto";
import { HttpException } from "@nestjs/common";
import { transaction } from "./db";
export const seats = ["A5", "A6", "A7", "A8", "B5", "B6", "B7", "B8"];
export const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
export function fail(status: number, code: string): never {
  throw new HttpException({ code }, status);
}
export type Action =
  | { op: "hold"; seat: string; buyer: string }
  | { op: "cancel" | "confirm"; id: string };
type Answer = {
  status: number;
  body: Record<string, any>;
  replay?: boolean;
  wait?: number;
};
const present = (h: any) => ({
  id: h.id,
  seat: h.seat,
  buyer: h.buyer,
  state: h.state,
  createdAt: h.created,
  expiresAt: h.expires,
});
async function transition(c: PoolClient, id: string, state: string, now: Date) {
  const {
    rows: [h],
  } = await c.query("UPDATE sh_holds SET state=$2 WHERE id=$1 RETURNING *", [
    id,
    state,
  ]);
  await c.query(
    "INSERT INTO sh_history(hold_id,state,recorded) VALUES($1,$2,$3)",
    [id, state, now],
  );
  return h;
}
export class Reservations {
  constructor(readonly pool: Pool) {}
  async create() {
    const token = randomBytes(24).toString("hex");
    return transaction(this.pool, async (c) => {
      await c.query(
        "DELETE FROM sh_events WHERE id IN (SELECT id FROM sh_events WHERE expires<=clock_timestamp() ORDER BY expires LIMIT 12 FOR UPDATE SKIP LOCKED)",
      );
      const {
        rows: [e],
      } = await c.query(
        "INSERT INTO sh_events(token_hash) VALUES($1) RETURNING id,expires",
        [hash(token)],
      );
      await c.query("INSERT INTO sh_seats SELECT $1,unnest($2::text[])", [
        e.id,
        seats,
      ]);
      return {
        token,
        eventId: e.id,
        sessionExpiresAt: e.expires,
        holdSeconds: 120,
        seats,
      };
    });
  }
  async session(c: PoolClient, token: string, lock = false) {
    const {
      rows: [e],
    } = await c.query(
      "SELECT * FROM sh_events WHERE token_hash=$1 AND expires>clock_timestamp()" +
        (lock ? " FOR SHARE" : ""),
      [hash(token)],
    );
    return e ?? fail(401, "session_expired_or_invalid");
  }
  async advance(token: string) {
    const {
      rows: [e],
    } = await this.pool.query(
      'UPDATE sh_events SET shift_seconds=shift_seconds+121 WHERE token_hash=$1 AND expires>clock_timestamp() AND shift_seconds<35000 RETURNING shift_seconds AS "offsetSeconds"',
      [hash(token)],
    );
    return e ?? fail(401, "session_expired_or_invalid");
  }
  async read(token: string, id?: string) {
    return transaction(this.pool, async (c) => {
      const e = await this.session(c, token, true);
      const {
        rows: [{ now }],
      } = await c.query(
        "SELECT clock_timestamp()+$1*interval '1 second' AS now",
        [e.shift_seconds],
      );
      if (id) {
        const {
          rows: [h],
        } = await c.query("SELECT * FROM sh_holds WHERE event=$1 AND id=$2", [
          e.id,
          id,
        ]);
        if (!h) fail(404, "hold_not_found");
        if (h.state === "held" && h.expires <= now) h.state = "expired";
        return present(h);
      }
      const inventory = await c.query(
        `SELECT s.seat,coalesce(h.state,'available') AS state,h.id AS "holdId",h.buyer,h.expires AS "expiresAt"
        FROM sh_seats s LEFT JOIN sh_holds h ON s.event=h.event AND s.seat=h.seat AND
        (h.state='confirmed' OR (h.state='held' AND h.expires>$2)) WHERE s.event=$1 ORDER BY s.seat`,
        [e.id, now],
      );
      const history = await c.query(
        'SELECT seat,buyer,h.id,"recorded",t.state FROM sh_history t JOIN sh_holds h ON h.id=t.hold_id WHERE event=$1 ORDER BY seq DESC LIMIT 50',
        [e.id],
      );
      return {
        eventId: e.id,
        now,
        seats: inventory.rows,
        history: history.rows,
      };
    });
  }
  async write(token: string, key: string, action: Action): Promise<Answer> {
    return transaction(this.pool, async (c) => {
      const { id: event, shift_seconds } = await this.session(c, token, true);
      // Reserve the request key before the seat. A concurrent duplicate waits
      // for commit, then reads the exact outcome in a fresh statement.
      const fp = hash(JSON.stringify(action));
      const claim = await c.query(
        "INSERT INTO sh_receipts(event,key,fingerprint) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
        [event, key, fp],
      );
      if (!claim.rowCount) {
        const {
          rows: [r],
        } = await c.query(
          "SELECT * FROM sh_receipts WHERE event=$1 AND key=$2",
          [event, key],
        );
        if (r.fingerprint !== fp)
          fail(409, "key_reused_with_different_request");
        return { status: r.status, body: r.response, replay: true };
      }
      const finish = async (
        status: number,
        body: Record<string, unknown>,
        wait?: number,
      ) => {
        await c.query(
          "UPDATE sh_receipts SET status=$3,response=$4 WHERE event=$1 AND key=$2",
          [event, key, status, body],
        );
        return { status, body, wait };
      };
      const seat =
        action.op === "hold"
          ? action.seat
          : (
              await c.query(
                "SELECT seat FROM sh_holds WHERE event=$1 AND id=$2",
                [event, action.id],
              )
            ).rows[0]?.seat;
      if (!seat) return finish(404, { code: "hold_not_found" });
      const start = performance.now();
      const lock = await c.query(
        "SELECT seat FROM sh_seats WHERE event=$1 AND seat=$2 FOR UPDATE",
        [event, seat],
      );
      const wait = performance.now() - start;
      if (!lock.rowCount) return finish(404, { code: "seat_not_found" });
      // Read wall time after waiting. Transaction start time could now be stale.
      const {
        rows: [{ now }],
      } = await c.query(
        "SELECT date_trunc('milliseconds',clock_timestamp()+$1*interval '1 second') AS now",
        [shift_seconds],
      );
      let current = (
        await c.query(
          "SELECT * FROM sh_holds WHERE event=$1 AND seat=$2 AND state IN ('held','confirmed')",
          [event, seat],
        )
      ).rows[0];
      if (current?.state === "held" && current.expires <= now) {
        await transition(c, current.id, "expired", now);
        current = null;
      }
      if (action.op === "hold") {
        if (current)
          return finish(409, { code: "seat_unavailable", seat }, wait);
        const {
          rows: [h],
        } = await c.query(
          `INSERT INTO sh_holds(event,seat,buyer,state,created,expires)
          VALUES($1,$2,$3,'held',$4::timestamptz,$4::timestamptz+interval '120 seconds') RETURNING *`,
          [event, seat, action.buyer, now],
        );
        await c.query(
          "INSERT INTO sh_history(hold_id,state,recorded) VALUES($1,'held',$2)",
          [h.id, now],
        );
        return finish(201, present(h), wait);
      }
      if (current?.id !== action.id || current.state !== "held")
        return finish(409, { code: "hold_not_active" }, wait);
      const h = await transition(
        c,
        action.id,
        action.op === "cancel" ? "cancelled" : "confirmed",
        now,
      );
      return finish(200, present(h), wait);
    });
  }
}
