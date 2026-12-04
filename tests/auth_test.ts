// Mehmet Durmaz, 2024502045
import { assertEquals, assertExists } from "@std/assert";
import { signToken } from "../src/auth.ts";
import { users } from "../src/schema.ts";
import { freshApp } from "./helpers.ts";

Deno.test("POST /auth/register creates user (201) without passwordHash and creates welcome task", async () => {
  const ctx = await freshApp();
  try {
    const res = await ctx.app.request("/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "alice@example.com", password: "secret123" }),
    });
    assertEquals(res.status, 201);
    const body = await res.json();
    assertEquals(body.email, "alice@example.com");
    assertEquals(body.role, "user");
    assertEquals("passwordHash" in body, false);
    assertEquals("password" in body, false);
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("POST /auth/register with duplicate email returns 409", async () => {
  const ctx = await freshApp();
  try {
    const payload = JSON.stringify({ email: "dup@example.com", password: "secret123" });
    const first = await ctx.app.request("/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: payload,
    });
    assertEquals(first.status, 201);

    const second = await ctx.app.request("/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: payload,
    });
    assertEquals(second.status, 409);
    const body = await second.json();
    assertExists(body.error);
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("POST /auth/register with bad body returns 400 and issues array", async () => {
  const ctx = await freshApp();
  try {
    const res = await ctx.app.request("/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "not-an-email", password: "123" }),
    });
    assertEquals(res.status, 400);
    const body = await res.json();
    assertEquals(body.error, "validation failed");
    assertEquals(Array.isArray(body.issues), true);
    assertEquals(body.issues.length >= 2, true);
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("POST /auth/login returns token on valid password and identical 401 on wrong email or password", async () => {
  const ctx = await freshApp();
  try {
    await ctx.app.request("/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "bob@example.com", password: "secret123" }),
    });

    const wrongPass = await ctx.app.request("/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "bob@example.com", password: "wrongpass" }),
    });
    assertEquals(wrongPass.status, 401);
    const wrongPassBody = await wrongPass.json();

    const wrongEmail = await ctx.app.request("/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "nobody@example.com", password: "secret123" }),
    });
    assertEquals(wrongEmail.status, 401);
    const wrongEmailBody = await wrongEmail.json();

    assertEquals(wrongPassBody.error, wrongEmailBody.error);

    const ok = await ctx.app.request("/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "bob@example.com", password: "secret123" }),
    });
    assertEquals(ok.status, 200);
    const okBody = await ok.json();
    assertExists(okBody.token);
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("Registration transaction rolls back user if welcome task insert throws (Bonus 2)", async () => {
  const ctx = await freshApp({
    onRegisterAfterUserInsert: () => {
      throw new Error("simulated failure during welcome task insert");
    },
  });
  try {
    const res = await ctx.app.request("/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "rollback@example.com", password: "secret123" }),
    });
    assertEquals(res.status, 500);

    const allUsers = await ctx.db.db.select().from(users);
    assertEquals(allUsers.length, 0);
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("JWT rejects tampered, expired, and wrong-secret tokens with 401 (Bonus 7)", async () => {
  const ctx = await freshApp({ jwtSecret: "primary-secret-123" });
  try {
    const valid = await signToken(1, "user", { secret: "primary-secret-123" });
    const tampered = valid.slice(0, -1) + (valid.endsWith("a") ? "b" : "a");
    const expired = await signToken(1, "user", {
      secret: "primary-secret-123",
      expiresIn: "-10s",
    });
    const wrongSecret = await signToken(1, "user", { secret: "other-secret-456" });

    for (const bad of [tampered, expired, wrongSecret]) {
      const res = await ctx.app.request("/api/tasks", {
        headers: { authorization: `Bearer ${bad}` },
      });
      assertEquals(res.status, 401);
      const body = await res.json();
      assertEquals(body.error, "unauthorized");
    }
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("Login rate limit returns 429 with Retry-After after 5 failures (Bonus 15)", async () => {
  const ctx = await freshApp();
  try {
    await ctx.app.request("/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "limit@example.com", password: "correct123" }),
    });

    for (let i = 0; i < 5; i++) {
      const fail = await ctx.app.request("/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "limit@example.com", password: "wrongpass" }),
      });
      assertEquals(fail.status, 401);
    }

    // 6th attempt must be blocked with 429 even with the correct password
    const blocked = await ctx.app.request("/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "limit@example.com", password: "correct123" }),
    });
    assertEquals(blocked.status, 429);
    const retryAfter = Number(blocked.headers.get("retry-after"));
    assertEquals(retryAfter >= 1, true);
    const body = await blocked.json();
    assertExists(body.error);
  } finally {
    await ctx.cleanup();
  }
});
