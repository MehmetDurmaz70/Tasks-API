// Mehmet Durmaz, 2024502045
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { createDb, migrate } from "./db.ts";
import { purgeOldDone } from "./jobs.ts";

const config = loadConfig();

const db = createDb(config.DATABASE_URL, {
  authToken: config.DATABASE_AUTH_TOKEN,
  poolSize: config.POOL_SIZE,
});
await migrate(db);

const kv = await Deno.openKv();

// Bonus 14: Scheduled background job to purge done tasks older than 30 days.
if (typeof Deno.cron === "function") {
  Deno.cron("purge old done tasks", "0 3 * * *", async () => {
    const removed = await purgeOldDone(db, 30);
    console.log(JSON.stringify({ job: "purge", removed }));
  });
}

const app = createApp(db, {
  jwtSecret: config.JWT_SECRET,
  adminEmail: config.ADMIN_EMAIL,
  uploadDir: config.UPLOAD_DIR,
  kv,
});

Deno.serve({ port: config.PORT }, app.fetch);
