// Mehmet Durmaz, 2024502045
import { and, eq, lt } from "drizzle-orm";
import type { Db } from "./db.ts";
import { tasks } from "./schema.ts";

/**
 * Delete tasks whose status is "done" and that were created more than `days` days ago.
 * Idempotent: running it twice in a row removes 0 rows the second time (Bonus 14).
 */
export async function purgeOldDone(handle: Db, days = 30): Promise<number> {
  const cutoff = Math.floor(Date.now() / 1000) - days * 86_400;
  const deleted = await handle.db
    .delete(tasks)
    .where(and(eq(tasks.status, "done"), lt(tasks.createdAt, cutoff)))
    .returning({ id: tasks.id });
  return deleted.length;
}
