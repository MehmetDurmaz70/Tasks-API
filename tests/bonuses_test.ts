// Mehmet Durmaz, 2024502045
import { assertEquals, assertExists } from "@std/assert";
import { purgeOldDone } from "../src/jobs.ts";
import { Pool } from "../src/pool.ts";
import { tasks } from "../src/schema.ts";
import { createTask, freshApp, registerAndLogin } from "./helpers.ts";

Deno.test("Pool limits 20 concurrent jobs to at most 3 at once (Bonus 6 Option B)", async () => {
  const pool = new Pool<number>([1, 2, 3]);
  let active = 0;
  let maxActive = 0;
  let completed = 0;

  const jobs = Array.from({ length: 20 }, (_, i) =>
    pool.use(async () => {
      active++;
      if (active > maxActive) maxActive = active;
      await new Promise((r) => setTimeout(r, 5 + (i % 4) * 3));
      active--;
      completed++;
    }));

  await Promise.all(jobs);
  assertEquals(maxActive, 3);
  assertEquals(completed, 20);
  assertEquals(pool.available, 3);
  assertEquals(pool.waiting, 0);
});

Deno.test("OpenAPI spec lists all routes and Swagger UI docs page loads (Bonus 8)", async () => {
  const ctx = await freshApp();
  try {
    const specRes = await ctx.app.request("/openapi.json");
    assertEquals(specRes.status, 200);
    const spec = await specRes.json();
    assertEquals(spec.openapi, "3.0.0");
    assertExists(spec.components.securitySchemes.Bearer);
    assertExists(spec.paths["/auth/register"]);
    assertExists(spec.paths["/auth/login"]);
    assertExists(spec.paths["/api/tasks"]);
    assertExists(spec.paths["/api/tasks/{id}"]);
    assertExists(spec.paths["/api/me/summary"]);
    assertExists(spec.paths["/api/admin/users"]);

    const docsRes = await ctx.app.request("/docs");
    assertEquals(docsRes.status, 200);
    const html = await docsRes.text();
    assertEquals(html.includes("SwaggerUIBundle"), true);
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("RBAC GET /api/admin/users: 401 without token, 403 for user, 200 for admin (Bonus 9)", async () => {
  const ctx = await freshApp({ adminEmail: "boss@example.com" });
  try {
    const noToken = await ctx.app.request("/api/admin/users");
    assertEquals(noToken.status, 401);

    const normal = await registerAndLogin(ctx.app, "normal@example.com");
    const forbidden = await ctx.app.request("/api/admin/users", {
      headers: { authorization: `Bearer ${normal.token}` },
    });
    assertEquals(forbidden.status, 403);
    assertEquals((await forbidden.json()).error, "forbidden");

    const admin = await registerAndLogin(ctx.app, "boss@example.com");
    assertEquals(admin.role, "admin");
    const ok = await ctx.app.request("/api/admin/users", {
      headers: { authorization: `Bearer ${admin.token}` },
    });
    assertEquals(ok.status, 200);
    const body = await ok.json();
    assertEquals(body.users.length, 2);
    assertEquals("passwordHash" in body.users[0], false);
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("Logging middleware emits JSON with requestId and redacts secrets (Bonus 10)", async () => {
  const logs: string[] = [];
  const ctx = await freshApp({
    quietLogs: false,
    logSink: (line) => logs.push(line),
  });
  try {
    const secretPass = "SuperSecretPass999";
    await ctx.app.request("/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "log@example.com", password: secretPass }),
    });
    assertEquals(logs.length, 1);
    const parsed = JSON.parse(logs[0]);
    assertExists(parsed.requestId);
    assertEquals(parsed.method, "POST");
    assertEquals(parsed.path, "/auth/register");
    assertEquals(parsed.status, 201);
    assertEquals(typeof parsed.ms, "number");
    assertEquals(logs[0].includes(secretPass), false);
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("File upload validates missing (400), too large (413), bad type (415) and serves PNG (Bonus 12)", async () => {
  const ctx = await freshApp();
  try {
    const userA = await registerAndLogin(ctx.app, "upload@example.com");
    const userB = await registerAndLogin(ctx.app, "other@example.com");
    const { data: task } = await createTask(ctx.app, userA.token, {
      title: "With image",
    });

    // 400: missing file
    const emptyForm = new FormData();
    const res400 = await ctx.app.request(`/api/tasks/${task.id}/attachment`, {
      method: "POST",
      headers: { authorization: `Bearer ${userA.token}` },
      body: emptyForm,
    });
    assertEquals(res400.status, 400);

    // 413: > 1 MB
    const bigForm = new FormData();
    bigForm.set(
      "file",
      new File([new Uint8Array(1_000_001)], "huge.png", { type: "image/png" }),
    );
    const res413 = await ctx.app.request(`/api/tasks/${task.id}/attachment`, {
      method: "POST",
      headers: { authorization: `Bearer ${userA.token}` },
      body: bigForm,
    });
    assertEquals(res413.status, 413);

    // 415: unsupported type
    const badTypeForm = new FormData();
    badTypeForm.set(
      "file",
      new File(["hello"], "note.txt", { type: "text/plain" }),
    );
    const res415 = await ctx.app.request(`/api/tasks/${task.id}/attachment`, {
      method: "POST",
      headers: { authorization: `Bearer ${userA.token}` },
      body: badTypeForm,
    });
    assertEquals(res415.status, 415);

    // 200: valid PNG upload & download
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const okForm = new FormData();
    okForm.set("file", new File([pngBytes], "a.png", { type: "image/png" }));
    const res200 = await ctx.app.request(`/api/tasks/${task.id}/attachment`, {
      method: "POST",
      headers: { authorization: `Bearer ${userA.token}` },
      body: okForm,
    });
    assertEquals(res200.status, 200);

    const download = await ctx.app.request(`/api/tasks/${task.id}/attachment`, {
      headers: { authorization: `Bearer ${userA.token}` },
    });
    assertEquals(download.status, 200);
    assertEquals(download.headers.get("content-type"), "image/png");
    assertEquals(new Uint8Array(await download.arrayBuffer()), pngBytes);

    // Another user gets 404
    const otherDownload = await ctx.app.request(
      `/api/tasks/${task.id}/attachment`,
      { headers: { authorization: `Bearer ${userB.token}` } },
    );
    assertEquals(otherDownload.status, 404);
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("WebSocket rejects bad token with 401 and broadcasts task creation to owner (Bonus 13)", async () => {
  const ctx = await freshApp();
  try {
    const badWs = await ctx.app.request("/ws?token=invalid-token");
    assertEquals(badWs.status, 401);

    const user = await registerAndLogin(ctx.app, "ws@example.com");

    const controller = new AbortController();
    let port = 0;
    const server = Deno.serve(
      {
        port: 0,
        signal: controller.signal,
        onListen: (addr) => {
          port = addr.port;
        },
      },
      ctx.app.fetch,
    );

    try {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${user.token}`);
      const received = new Promise<string>((resolve, reject) => {
        ws.onmessage = (ev) => resolve(String(ev.data));
        ws.onerror = () => reject(new Error("WebSocket error"));
      });
      await new Promise<void>((resolve) => {
        ws.onopen = () => resolve();
      });

      const res = await fetch(`http://127.0.0.1:${port}/api/tasks`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${user.token}`,
        },
        body: JSON.stringify({ title: "Live WS task" }),
      });
      assertEquals(res.status, 201);
      await res.json();

      const msg = JSON.parse(await received);
      assertEquals(msg.type, "created");
      assertEquals(msg.task.title, "Live WS task");

      ws.close();
      await new Promise<void>((resolve) => {
        ws.onclose = () => resolve();
      });
    } finally {
      controller.abort();
      await server.finished;
    }
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("purgeOldDone deletes only done tasks older than 30 days and is idempotent (Bonus 14)", async () => {
  const ctx = await freshApp();
  try {
    const user = await registerAndLogin(ctx.app, "cron@example.com");
    const now = Math.floor(Date.now() / 1000);
    const fortyDaysAgo = now - 40 * 86_400;
    const fiveDaysAgo = now - 5 * 86_400;

    await ctx.db.db.insert(tasks).values([
      { userId: user.userId, title: "Old done", status: "done", createdAt: fortyDaysAgo },
      { userId: user.userId, title: "Old todo", status: "todo", createdAt: fortyDaysAgo },
      {
        userId: user.userId,
        title: "Recent done",
        status: "done",
        createdAt: fiveDaysAgo,
      },
    ]);

    const first = await purgeOldDone(ctx.db, 30);
    assertEquals(first, 1);

    const second = await purgeOldDone(ctx.db, 30);
    assertEquals(second, 0);

    const remaining = await ctx.db.db.select().from(tasks);
    const titles = remaining.map((t) => t.title);
    assertEquals(titles.includes("Old done"), false);
    assertEquals(titles.includes("Old todo"), true);
    assertEquals(titles.includes("Recent done"), true);
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("Deno KV caches GET /api/tasks/:id, invalidates on PUT, and scopes by userId (Bonus 16)", async () => {
  let dbReads = 0;
  const ctx = await freshApp({
    onTaskDbRead: () => {
      dbReads++;
    },
  });
  try {
    const userA = await registerAndLogin(ctx.app, "cachea@example.com");
    const userB = await registerAndLogin(ctx.app, "cacheb@example.com");
    const { data: task } = await createTask(ctx.app, userA.token, {
      title: "Original title",
    });

    // First GET -> DB miss -> caches in KV
    const r1 = await ctx.app.request(`/api/tasks/${task.id}`, {
      headers: { authorization: `Bearer ${userA.token}` },
    });
    assertEquals(r1.status, 200);
    assertEquals((await r1.json()).title, "Original title");
    assertEquals(dbReads, 1);

    // Second GET -> KV hit -> no DB read
    const r2 = await ctx.app.request(`/api/tasks/${task.id}`, {
      headers: { authorization: `Bearer ${userA.token}` },
    });
    assertEquals(r2.status, 200);
    assertEquals((await r2.json()).title, "Original title");
    assertEquals(dbReads, 1);

    // User B cannot read User A's cached task (key includes userId)
    const rOther = await ctx.app.request(`/api/tasks/${task.id}`, {
      headers: { authorization: `Bearer ${userB.token}` },
    });
    assertEquals(rOther.status, 404);

    // PUT updates task and invalidates KV entry
    const put = await ctx.app.request(`/api/tasks/${task.id}`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${userA.token}`,
      },
      body: JSON.stringify({ title: "Updated title", status: "in-progress" }),
    });
    assertEquals(put.status, 200);

    // Next GET reads fresh data from DB (not stale)
    const r3 = await ctx.app.request(`/api/tasks/${task.id}`, {
      headers: { authorization: `Bearer ${userA.token}` },
    });
    assertEquals(r3.status, 200);
    assertEquals((await r3.json()).title, "Updated title");
    assertEquals(dbReads, 3); // +1 from userB miss, +1 from invalidated read
  } finally {
    await ctx.cleanup();
  }
});
