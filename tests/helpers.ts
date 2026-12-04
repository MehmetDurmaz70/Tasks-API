// Mehmet Durmaz, 2024502045
import { createApp, type CreateAppOptions } from "../src/app.ts";
import { createDb, type Db, migrate } from "../src/db.ts";

export interface TestContext {
  app: ReturnType<typeof createApp>;
  db: Db;
  kv: Deno.Kv;
  dbFile: string;
  uploadDir: string;
  cleanup: () => Promise<void>;
}

/**
 * Every test gets a fresh, empty SQLite database in its own temporary file,
 * an isolated in-memory Deno KV store, and a temporary upload directory.
 */
export async function freshApp(
  options: CreateAppOptions = {},
): Promise<TestContext> {
  const dbFile = await Deno.makeTempFile({ suffix: ".db" });
  const uploadDir = await Deno.makeTempDir({ prefix: "tasks_uploads_" });
  const db = createDb(`file:${dbFile}`, { poolSize: 2 });
  await migrate(db);
  const kv = options.kv ?? (await Deno.openKv(":memory:"));

  const app = createApp(db, {
    jwtSecret: "test-jwt-secret-key",
    adminEmail: "admin@example.com",
    uploadDir,
    kv,
    quietLogs: true,
    ...options,
  });

  const cleanup = async () => {
    db.close();
    if (!options.kv) {
      kv.close();
    }
    await Deno.remove(dbFile).catch(() => {});
    await Deno.remove(`${dbFile}-wal`).catch(() => {});
    await Deno.remove(`${dbFile}-shm`).catch(() => {});
    await Deno.remove(uploadDir, { recursive: true }).catch(() => {});
  };

  return { app, db, kv, dbFile, uploadDir, cleanup };
}

export async function registerAndLogin(
  app: ReturnType<typeof createApp>,
  email: string,
  password = "Password123",
): Promise<{ token: string; userId: number; role: string }> {
  const regRes = await app.request("/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const user = await regRes.json();

  const loginRes = await app.request("/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const { token } = await loginRes.json();

  return { token, userId: user.id, role: user.role };
}

export async function createTask(
  app: ReturnType<typeof createApp>,
  token: string,
  body: Record<string, unknown>,
) {
  const res = await app.request("/api/tasks", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
}
