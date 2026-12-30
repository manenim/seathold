import { Pool, PoolClient } from "pg";
import { readFileSync } from "node:fs";
import { join } from "node:path";
export async function transaction<T>(
  pool: Pool,
  work: (c: PoolClient) => Promise<T>,
) {
  const c = await pool.connect();
  try {
    await c.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    await c.query(
      "SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='8s'",
    );
    const result = await work(c);
    await c.query("COMMIT");
    return result;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}
export async function migrate(pool: Pool) {
  await transaction(pool, async (c) => {
    await c.query("SELECT pg_advisory_xact_lock(1702901)");
    await c.query(
      readFileSync(join(process.cwd(), "migrations", "001.sql"), "utf8"),
    );
  });
}
export function connect(url: string) {
  const pool = new Pool({
    connectionString: url,
    max: 8,
    connectionTimeoutMillis: 9000,
    idleTimeoutMillis: 10000,
    allowExitOnIdle: true,
  });
  pool.on("error", (err) => console.error("database connection", err.name));
  return pool;
}
