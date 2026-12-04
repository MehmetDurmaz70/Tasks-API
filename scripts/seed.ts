// Mehmet Durmaz, 2024502045
import { eq } from "drizzle-orm";
import { hashPassword } from "../src/auth.ts";
import { loadConfig } from "../src/config.ts";
import { createDb, migrate } from "../src/db.ts";
import { type TaskPriority, tasks, type TaskStatus, users } from "../src/schema.ts";

const config = loadConfig();

if (config.APP_ENV === "production") {
  console.error("Refusing to run seed script in production (APP_ENV=production).");
  Deno.exit(1);
}

const db = createDb(config.DATABASE_URL, {
  authToken: config.DATABASE_AUTH_TOKEN,
  poolSize: 1,
});
await migrate(db);

const demoUsers: Array<{ email: string; password: string; role: "admin" | "user" }> = [
  { email: "admin@example.com", password: "AdminPassword123", role: "admin" },
  { email: "demo@example.com", password: "DemoPassword123", role: "user" },
];

for (const u of demoUsers) {
  const passwordHash = await hashPassword(u.password);
  await db.db
    .insert(users)
    .values({ email: u.email, passwordHash, role: u.role })
    .onConflictDoNothing({ target: users.email });
}

const statuses: TaskStatus[] = ["todo", "in-progress", "done"];
const priorities: TaskPriority[] = ["low", "medium", "high"];

const sampleTitles = [
  "Review MIS 233 lecture slides",
  "Set up Drizzle Kit migrations",
  "Implement JWT authentication",
  "Add Zod validation schemas",
  "Write pagination tests",
  "Benchmark SQLite query plan",
  "Configure Deno KV task cache",
  "Test WebSocket live updates",
  "Implement login rate limiter",
  "Prepare final submission README",
];

let insertedTasks = 0;

for (const u of demoUsers) {
  const [row] = await db.db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, u.email));
  if (!row) continue;

  const existing = await db.db
    .select({ id: tasks.id })
    .from(tasks)
    .where(eq(tasks.userId, row.id))
    .limit(1);

  if (existing.length > 0) {
    console.log(`Skipping tasks for ${u.email} (already seeded).`);
    continue;
  }

  const batch = sampleTitles.map((title, idx) => ({
    userId: row.id,
    title: `${title} (${u.role})`,
    status: statuses[idx % statuses.length],
    priority: priorities[idx % priorities.length],
    notes: `Seeded demo task #${idx + 1}`,
  }));

  await db.db.insert(tasks).values(batch);
  insertedTasks += batch.length;
}

console.log(`Seed complete. Inserted ${insertedTasks} new tasks.`);
db.close();
