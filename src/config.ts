// Mehmet Durmaz, 2024502045
import { z } from "zod";

const ConfigSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(8000),
  DATABASE_URL: z.string().min(1).default("file:./tasks.db"),
  DATABASE_AUTH_TOKEN: z.string().optional(),
  JWT_SECRET: z.string().min(8).default("dev-secret"),
  APP_ENV: z.enum(["development", "test", "production"]).default("development"),
  ADMIN_EMAIL: z.string().email().optional(),
  POOL_SIZE: z.coerce.number().int().min(1).max(32).default(4),
  UPLOAD_DIR: z.string().min(1).default("./uploads"),
}).superRefine((data, ctx) => {
  if (
    data.APP_ENV === "production" &&
    (data.JWT_SECRET === "dev-secret" ||
      data.JWT_SECRET === "change-me" ||
      data.JWT_SECRET.startsWith("replace-with-"))
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["JWT_SECRET"],
      message: "JWT_SECRET must be set to a strong secret in production",
    });
  }
});

export type AppConfig = z.infer<typeof ConfigSchema>;

/** Parse and validate environment configuration from a plain key/value object. */
export function loadConfig(
  env: Record<string, string | undefined> = Deno.env.toObject(),
): AppConfig {
  const normalized = {
    PORT: env.PORT || undefined,
    DATABASE_URL: env.DATABASE_URL || undefined,
    DATABASE_AUTH_TOKEN: env.DATABASE_AUTH_TOKEN || undefined,
    JWT_SECRET: env.JWT_SECRET || undefined,
    APP_ENV: env.APP_ENV || undefined,
    ADMIN_EMAIL: env.ADMIN_EMAIL || undefined,
    POOL_SIZE: env.POOL_SIZE || undefined,
    UPLOAD_DIR: env.UPLOAD_DIR || undefined,
  };

  const result = ConfigSchema.safeParse(normalized);
  if (!result.success) {
    const details = result.error.issues
      .map((i) => `${i.path.join(".") || "config"}: ${i.message}`)
      .join("; ");
    throw new Error(`Invalid configuration: ${details}`);
  }
  return result.data;
}
