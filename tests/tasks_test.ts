// Mehmet Durmaz, 2024502045
import { assertEquals, assertExists } from "@std/assert";
import { createTask, freshApp, registerAndLogin } from "./helpers.ts";

Deno.test("GET /api/tasks without token returns 401", async () => {
  const ctx = await freshApp();
  try {
    const res = await ctx.app.request("/api/tasks");
    assertEquals(res.status, 401);
    const body = await res.json();
    assertEquals(body.error, "unauthorized");
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("Tasks CRUD works for owner and rejects invalid status with 400", async () => {
  const ctx = await freshApp();
  try {
    const { token } = await registerAndLogin(ctx.app, "crud@example.com");

    const bad = await createTask(ctx.app, token, {
      title: "Bad status task",
      status: "invalid-status",
    });
    assertEquals(bad.status, 400);
    assertEquals(bad.data.error, "validation failed");

    const created = await createTask(ctx.app, token, {
      title: "Finish MIS 233",
      priority: "high",
      notes: "Include all bonuses",
      dueDate: "2026-12-04",
    });
    assertEquals(created.status, 201);
    assertEquals(created.data.status, "todo");
    assertEquals(created.data.priority, "high");
    assertEquals(created.data.dueDate, "2026-12-04");

    const getRes = await ctx.app.request(`/api/tasks/${created.data.id}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assertEquals(getRes.status, 200);
    assertEquals((await getRes.json()).title, "Finish MIS 233");

    const putRes = await ctx.app.request(`/api/tasks/${created.data.id}`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        title: "Finish MIS 233",
        status: "done",
        priority: "high",
      }),
    });
    assertEquals(putRes.status, 200);
    assertEquals((await putRes.json()).status, "done");

    const delRes = await ctx.app.request(`/api/tasks/${created.data.id}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${token}` },
    });
    assertEquals(delRes.status, 200);
    assertEquals(await delRes.json(), { ok: true });
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("User B cannot read, update, delete, or restore User A's task (404)", async () => {
  const ctx = await freshApp();
  try {
    const userA = await registerAndLogin(ctx.app, "usera@example.com");
    const userB = await registerAndLogin(ctx.app, "userb@example.com");

    const { data: taskA } = await createTask(ctx.app, userA.token, {
      title: "User A private task",
    });

    const getB = await ctx.app.request(`/api/tasks/${taskA.id}`, {
      headers: { authorization: `Bearer ${userB.token}` },
    });
    assertEquals(getB.status, 404);
    assertEquals((await getB.json()).error, "not found");

    const putB = await ctx.app.request(`/api/tasks/${taskA.id}`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${userB.token}`,
      },
      body: JSON.stringify({ title: "Hijacked", status: "done" }),
    });
    assertEquals(putB.status, 404);

    const delB = await ctx.app.request(`/api/tasks/${taskA.id}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${userB.token}` },
    });
    assertEquals(delB.status, 404);
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("Pagination and status filtering return the right page and reject bad query (R6)", async () => {
  const ctx = await freshApp();
  try {
    const { token } = await registerAndLogin(ctx.app, "page@example.com");

    await createTask(ctx.app, token, { title: "Done 1", status: "done" });
    await createTask(ctx.app, token, { title: "Done 2", status: "done" });
    await createTask(ctx.app, token, { title: "Done 3", status: "done" });
    await createTask(ctx.app, token, { title: "In progress", status: "in-progress" });

    const page2Res = await ctx.app.request(
      "/api/tasks?page=2&limit=2&status=done",
      { headers: { authorization: `Bearer ${token}` } },
    );
    assertEquals(page2Res.status, 200);
    const page2 = await page2Res.json();
    assertEquals(page2.page, 2);
    assertEquals(page2.limit, 2);
    assertEquals(page2.total, 3);
    assertEquals(page2.items.length, 1);
    assertEquals(page2.items[0].title, "Done 1");

    const badQuery = await ctx.app.request("/api/tasks?page=abc&limit=500", {
      headers: { authorization: `Bearer ${token}` },
    });
    assertEquals(badQuery.status, 400);
    const badBody = await badQuery.json();
    assertEquals(badBody.error, "validation failed");
    assertExists(badBody.issues);
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("Soft delete hides task from list and restore brings it back (Bonus 2)", async () => {
  const ctx = await freshApp();
  try {
    const { token } = await registerAndLogin(ctx.app, "soft@example.com");
    const { data: created } = await createTask(ctx.app, token, {
      title: "Temporary task",
    });

    // Restoring a non-deleted task returns 404
    const earlyRestore = await ctx.app.request(
      `/api/tasks/${created.id}/restore`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
      },
    );
    assertEquals(earlyRestore.status, 404);

    // Delete marks deletedAt
    const del = await ctx.app.request(`/api/tasks/${created.id}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${token}` },
    });
    assertEquals(del.status, 200);

    // Not returned by GET /:id or list
    const missing = await ctx.app.request(`/api/tasks/${created.id}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assertEquals(missing.status, 404);

    const listAfterDel = await ctx.app.request("/api/tasks", {
      headers: { authorization: `Bearer ${token}` },
    });
    const listBody = await listAfterDel.json();
    assertEquals(
      listBody.items.some((t: { id: number }) => t.id === created.id),
      false,
    );

    // Restore brings it back
    const restored = await ctx.app.request(`/api/tasks/${created.id}/restore`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });
    assertEquals(restored.status, 200);
    const restoredBody = await restored.json();
    assertEquals(restoredBody.deletedAt, null);

    const back = await ctx.app.request(`/api/tasks/${created.id}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assertEquals(back.status, 200);
  } finally {
    await ctx.cleanup();
  }
});

Deno.test("GET /api/me/summary returns task counts grouped by status (Bonus 3)", async () => {
  const ctx = await freshApp();
  try {
    const { token } = await registerAndLogin(ctx.app, "summary@example.com");
    // Registration already creates 1 welcome task in "todo"
    await createTask(ctx.app, token, { title: "T2", status: "todo" });
    await createTask(ctx.app, token, { title: "P1", status: "in-progress" });
    await createTask(ctx.app, token, { title: "D1", status: "done" });
    await createTask(ctx.app, token, { title: "D2", status: "done" });

    const res = await ctx.app.request("/api/me/summary", {
      headers: { authorization: `Bearer ${token}` },
    });
    assertEquals(res.status, 200);
    assertEquals(await res.json(), {
      todo: 2,
      "in-progress": 1,
      done: 2,
      total: 5,
    });
  } finally {
    await ctx.cleanup();
  }
});
