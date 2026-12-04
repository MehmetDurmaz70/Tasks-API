// Mehmet Durmaz, 2024502045
import bcrypt from "bcryptjs";
import { jwtVerify, SignJWT } from "jose";
import type { MiddlewareHandler } from "hono";
import type { Role } from "./schema.ts";

export type AppEnv = {
  Variables: {
    userId: number;
    role: Role;
    requestId: string;
  };
};

export interface TokenPayload {
  userId: number;
  role: Role;
}

export const hashPassword = (plain: string): Promise<string> => bcrypt.hash(plain, 10);
export const checkPassword = (plain: string, hash: string): Promise<boolean> =>
  bcrypt.compare(plain, hash);

const encodeSecret = (secret?: string): Uint8Array =>
  new TextEncoder().encode(secret ?? Deno.env.get("JWT_SECRET") ?? "dev-secret");

/** Sign a 1-hour HS256 JWT carrying userId (sub) and role (Bonus 7 + Bonus 9). */
export function signToken(
  userId: number,
  role: Role = "user",
  options: { secret?: string; expiresIn?: string | number } = {},
): Promise<string> {
  return new SignJWT({ role })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(String(userId))
    .setIssuedAt()
    .setExpirationTime(options.expiresIn ?? "1h")
    .sign(encodeSecret(options.secret));
}

/** Verify a JWT and return { userId, role }, or null if invalid/tampered/expired. */
export async function verifyToken(
  token: string,
  secret?: string,
): Promise<TokenPayload | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, encodeSecret(secret));
    const userId = Number(payload.sub);
    if (!Number.isInteger(userId) || userId <= 0) return null;
    const role: Role = payload.role === "admin" ? "admin" : "user";
    return { userId, role };
  } catch {
    return null;
  }
}

/** Extract Bearer token from an Authorization header value. */
export function extractBearerToken(headerValue: string | undefined): string {
  if (!headerValue) return "";
  const prefix = "Bearer ";
  if (!headerValue.startsWith(prefix)) return "";
  return headerValue.slice(prefix.length).trim();
}

/** Middleware that verifies the Bearer JWT and sets userId + role on context (R3 + Bonus 7). */
export const requireAuth =
  (jwtSecret?: string): MiddlewareHandler<AppEnv> => async (c, next) => {
    const token = extractBearerToken(c.req.header("authorization"));
    const verified = await verifyToken(token, jwtSecret);
    if (verified === null) {
      return c.json({ error: "unauthorized", issues: [] }, 401);
    }
    c.set("userId", verified.userId);
    c.set("role", verified.role);
    await next();
  };

/** Middleware that restricts access to specific roles (Bonus 9: RBAC). */
export const requireRole =
  (...roles: Role[]): MiddlewareHandler<AppEnv> => async (c, next) => {
    const role = c.get("role");
    if (!role) {
      return c.json({ error: "unauthenticated", issues: [] }, 401);
    }
    if (!roles.includes(role)) {
      return c.json({ error: "forbidden", issues: [] }, 403);
    }
    await next();
  };
