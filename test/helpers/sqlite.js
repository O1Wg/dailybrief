// Lets the ledger tests run in plain Node. Cloudflare gives a Durable Object a `sql.exec()`
// function; this wraps Node's built-in SQLite so it looks the same to LedgerCore.
import { DatabaseSync } from "node:sqlite";

export function createSql() {
  const db = new DatabaseSync(":memory:");
  return {
    db,
    exec(query, ...values) {
      const statement = db.prepare(query);
      const returnsRows = /^\s*(select|with|pragma)\b/i.test(query);
      const rows = returnsRows ? statement.all(...values) : (statement.run(...values), []);
      return { toArray: () => rows, one: () => rows[0] };
    },
    /** Every value in every table, as one string: used to prove no raw IP is ever stored. */
    dump() {
      const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name);
      return tables.map((t) => JSON.stringify(db.prepare(`SELECT * FROM ${t}`).all())).join("\n");
    },
  };
}
