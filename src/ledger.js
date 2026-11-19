// The Durable Object: one small database that lives in Cloudflare and is shared by every
// Worker instance in the world. Think of it as the guard's notebook.
// All the logic is in ledger-core.js; this file only connects it to Cloudflare.

import { DurableObject } from "cloudflare:workers";
import { LedgerCore } from "./ledger-core.js";

const CLEANUP_EVERY_MS = 6 * 60 * 60 * 1000;

export class BotLedger extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.core = new LedgerCore(ctx.storage.sql, { salt: env.HASH_SALT || null });
    // Create the tables and arm the cleanup timer before the first request is served.
    ctx.blockConcurrencyWhile(async () => {
      this.core.init();
      if ((await ctx.storage.getAlarm()) === null) await ctx.storage.setAlarm(Date.now() + CLEANUP_EVERY_MS);
    });
  }

  // These methods are called directly from the Worker (Workers RPC).
  record(evt) { return this.core.record(evt); }
  snapshot() { return this.core.snapshot(); }
  stats() { return this.core.stats(); }
  admin() { return this.core.admin(); }

  async alarm() {
    this.core.prune();
    await this.ctx.storage.setAlarm(Date.now() + CLEANUP_EVERY_MS);
  }
}
