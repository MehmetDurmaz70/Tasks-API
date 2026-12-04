// Mehmet Durmaz, 2024502045
import { drizzle } from "drizzle-orm/libsql";
import { migrate as runMigrations } from "drizzle-orm/libsql/migrator";
import { type Client, createClient } from "@libsql/client";
import * as schema from "./schema.ts";
import { Pool } from "./pool.ts";

export type DrizzleDb = ReturnType<typeof drizzle<typeof schema>>;

export interface CreateDbOptions {
  authToken?: string;
  poolSize?: number;
  logger?: boolean;
}

export interface Db {
  db: DrizzleDb;
  client: Client;
  pool: Pool<DrizzleDb>;
  poolClients: Client[];
  isFileDb: boolean;
  close: () => void;
}

/**
 * Open a database with a connection pool (Bonus 6 Option B) and optional
 * authToken support for remote libSQL / Turso (Bonus 19).
 */
export function createDb(url: string, options: CreateDbOptions = {}): Db {
  const isFileDb = url.startsWith("file:") && url !== "file::memory:";
  const poolSize = isFileDb ? Math.max(1, options.poolSize ?? 4) : 1;
  const clientConfig = options.authToken
    ? { url, authToken: options.authToken }
    : { url };

  const client = createClient(clientConfig);
  const db = drizzle(client, { schema, logger: options.logger ?? false });

  const poolClients: Client[] = [client];
  const poolDbs: DrizzleDb[] = [db];

  for (let i = 1; i < poolSize; i++) {
    const c = createClient(clientConfig);
    poolClients.push(c);
    poolDbs.push(drizzle(c, { schema, logger: options.logger ?? false }));
  }

  const pool = new Pool<DrizzleDb>(poolDbs);

  return {
    db,
    client,
    pool,
    poolClients,
    isFileDb,
    close: () => {
      for (const c of poolClients) {
        c.close();
      }
    },
  };
}

/** Configure SQLite WAL mode + busy_timeout and apply Drizzle Kit migrations (Bonus 1). */
export async function migrate(
  handle: Db,
  migrationsFolder = "./drizzle",
): Promise<void> {
  if (handle.isFileDb) {
    for (const c of handle.poolClients) {
      await c.execute("PRAGMA journal_mode=WAL");
      await c.execute("PRAGMA busy_timeout=5000");
      await c.execute("PRAGMA foreign_keys=ON");
    }
  } else {
    await handle.client.execute("PRAGMA foreign_keys=ON");
  }
  await runMigrations(handle.db, { migrationsFolder });
}
