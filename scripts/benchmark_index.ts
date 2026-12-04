// Mehmet Durmaz, 2024502045
import { createClient } from "@libsql/client";
import { and, count, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/libsql";
import * as schema from "../src/schema.ts";
import { tasks, users } from "../src/schema.ts";

/**
 * Benchmarks Bonus 4 (Indexes & EXPLAIN QUERY PLAN on 20,000 rows)
 * and demonstrates Bonus 3 (Naive N+1 vs single GROUP BY query count).
 */
const tempFile = await Deno.makeTempFile({ suffix: ".db" });
const client = createClient({ url: `file:${tempFile}` });

try {
  await client.batch([
    `CREATE TABLE users (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       email TEXT NOT NULL UNIQUE,
       password_hash TEXT NOT NULL,
       role TEXT NOT NULL DEFAULT 'user',
       created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
     )`,
    `CREATE TABLE tasks (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       user_id INTEGER NOT NULL REFERENCES users(id),
       title TEXT NOT NULL,
       status TEXT NOT NULL DEFAULT 'todo',
       priority TEXT NOT NULL DEFAULT 'medium',
       notes TEXT,
       due_date TEXT,
       attachment TEXT,
       attachment_type TEXT,
       deleted_at INTEGER,
       created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
     )`,
  ]);

  const db = drizzle(client, { schema });

  const userRows = Array.from({ length: 20 }, (_, i) => ({
    email: `bench${i + 1}@example.com`,
    passwordHash: "x",
    role: "user" as const,
  }));
  await db.insert(users).values(userRows);

  const statuses = ["todo", "in-progress", "done"] as const;
  const priorities = ["low", "medium", "high"] as const;

  const batchSize = 500;
  for (let offset = 0; offset < 20_000; offset += batchSize) {
    const batch = Array.from({ length: batchSize }, (_, j) => {
      const idx = offset + j;
      return {
        userId: (idx % 20) + 1,
        title: `Benchmark task ${idx}`,
        status: statuses[idx % 3],
        priority: priorities[idx % 3],
      };
    });
    await db.insert(tasks).values(batch);
  }

  console.log("=== Bonus 4: EXPLAIN QUERY PLAN & Timing (20,000 tasks) ===");

  const planBefore = await client.execute({
    sql: "EXPLAIN QUERY PLAN SELECT * FROM tasks WHERE user_id = ? AND status = ?",
    args: [7, "done"],
  });
  console.log("Plan BEFORE index:", planBefore.rows.map((r) => r.detail));

  const t0 = performance.now();
  for (let i = 0; i < 50; i++) {
    await client.execute({
      sql: "SELECT * FROM tasks WHERE user_id = ? AND status = ?",
      args: [7, "done"],
    });
  }
  const beforeMs = performance.now() - t0;
  console.log(`50 runs BEFORE index: ${beforeMs.toFixed(2)} ms`);

  await client.execute(
    "CREATE INDEX idx_tasks_user_status ON tasks(user_id, status)",
  );

  const planAfter = await client.execute({
    sql: "EXPLAIN QUERY PLAN SELECT * FROM tasks WHERE user_id = ? AND status = ?",
    args: [7, "done"],
  });
  console.log("Plan AFTER index:", planAfter.rows.map((r) => r.detail));

  const t1 = performance.now();
  for (let i = 0; i < 50; i++) {
    await client.execute({
      sql: "SELECT * FROM tasks WHERE user_id = ? AND status = ?",
      args: [7, "done"],
    });
  }
  const afterMs = performance.now() - t1;
  console.log(`50 runs AFTER index: ${afterMs.toFixed(2)} ms`);

  console.log("\n=== Bonus 3: Naive N+1 vs Single GROUP BY Query ===");
  const loggedQueries: string[] = [];
  const loggedDb = drizzle(client, {
    schema,
    logger: {
      logQuery(query: string) {
        loggedQueries.push(query);
      },
    },
  });

  // Naive approach: load tasks, then query count per distinct status (1 + K queries)
  loggedQueries.length = 0;
  const userTasks = await loggedDb.select().from(tasks).where(eq(tasks.userId, 7));
  const distinctStatuses = [...new Set(userTasks.map((t) => t.status))];
  const naiveSummary: Record<string, number> = {};
  for (const st of distinctStatuses) {
    const [row] = await loggedDb
      .select({ n: count() })
      .from(tasks)
      .where(and(eq(tasks.userId, 7), eq(tasks.status, st)));
    naiveSummary[st] = row.n;
  }
  console.log(`Naive query count: ${loggedQueries.length}`, naiveSummary);
  for (const q of loggedQueries) console.log("  SQL:", q);

  // Optimized approach: single GROUP BY query (1 query)
  loggedQueries.length = 0;
  const grouped = await loggedDb
    .select({ status: tasks.status, n: count() })
    .from(tasks)
    .where(eq(tasks.userId, 7))
    .groupBy(tasks.status);
  console.log(`GROUP BY query count: ${loggedQueries.length}`, grouped);
  for (const q of loggedQueries) console.log("  SQL:", q);
} finally {
  client.close();
  await Deno.remove(tempFile).catch(() => {});
}
