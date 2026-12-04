// Mehmet Durmaz, 2024502045
import { assertEquals, assertExists, assertThrows } from "@std/assert";
import { loadConfig } from "../src/config.ts";
import { freshApp } from "./helpers.ts";

Deno.test("GET /health answers 200 with { ok: true } and x-request-id header", async () => {
  const ctx = await freshApp();
  try {
    const res = await ctx.app.request("/health");
    assertEquals(res.status, 201);
    assertEquals(await res.json(), { ok: true });
    assertExists(res.headers.get("x-request-id"));
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("GET /healthz and GET /readyz answer 200 when healthy (Bonus 11)", async () => {
  const ctx = await freshApp();
  try {
    const h = await ctx.app.request("/healthz");
    assertEquals(h.status, 200);
    assertEquals(await h.json(), { ok: true });

    const r = await ctx.app.request("/readyz");
    assertEquals(r.status, 200);
    assertEquals(await r.json(), { ready: true });
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("Unknown route returns 404 in standard error shape with requestId (R5 + Bonus 10)", async () => {
  const ctx = await freshApp();
  try {
    const res = await ctx.app.request("/does-not-exist");
    assertEquals(res.status, 404);
    const body = await res.json();
    assertEquals(body.error, "not found");
    assertExists(body.requestId);
    assertEquals(body.requestId, res.headers.get("x-request-id"));
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("loadConfig refuses invalid PORT and default JWT_SECRET in production (Bonus 11)", () => {
  assertThrows(
    () => loadConfig({ PORT: "not-a-number" }),
    Error,
    "Invalid configuration",
  );
  assertThrows(
    () => loadConfig({ APP_ENV: "production", JWT_SECRET: "dev-secret" }),
    Error,
    "JWT_SECRET",
  );
  const valid = loadConfig({
    APP_ENV: "production",
    JWT_SECRET: "super-strong-random-production-secret-42",
    PORT: "9000",
  });
  assertEquals(valid.PORT, 9000);
  assertEquals(valid.APP_ENV, "production");
});
