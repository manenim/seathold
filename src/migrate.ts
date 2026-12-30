import { connect, migrate } from "./db";
if (!process.env.DATABASE_URL) throw Error("DATABASE_URL required");
const db = connect(process.env.DATABASE_URL);
migrate(db).finally(() => db.end());
