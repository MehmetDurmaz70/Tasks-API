// Mehmet Durmaz, 2024502045
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { and, count, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import {
  type AppEnv,
  checkPassword,
  hashPassword,
  requireAuth,
  requireRole,
  signToken,
  verifyToken,
} from "./auth.ts";
import type { Db } from "./db.ts";
import { LoginRateLimiter } from "./rate_limit.ts";
import { type Role, type Task, tasks, users } from "./schema.ts";
import { TaskBroadcaster } from "./ws.ts";

export interface CreateAppOptions {
  jwtSecret?: string;
  adminEmail?: string;
  uploadDir?: string;
  kv?: Deno.Kv;
  quietLogs?: boolean;
  logSink?: (line: string) => void;
  /** Test hook to simulate a failure mid-transaction in POST /auth/register (Bonus 2). */
  onRegisterAfterUserInsert?: () => void;
  /** Test hook invoked whenever GET /api/tasks/:id hits the database instead of KV cache (Bonus 16). */
  onTaskDbRead?: (taskId: number) => void;
}

// --- Shared Zod / OpenAPI Schemas ---

const ErrorIssueSchema = z.object({
  path: z.array(z.union([z.string(), z.number()])),
  message: z.string(),
});

const ErrorSchema = z.object({
  error: z.string(),
  issues: z.array(ErrorIssueSchema).optional(),
  requestId: z.string().optional(),
}).openapi("ErrorResponse");

const CredentialsSchema = z.object({
  email: z.email(),
  password: z.string().min(8),
}).openapi("Credentials");

const UserPublicSchema = z.object({
  id: z.number().int(),
  email: z.string(),
  role: z.enum(["user", "admin"]),
}).openapi("UserPublic");

const TokenResponseSchema = z.object({
  token: z.string(),
}).openapi("TokenResponse");

const TaskBodySchema = z.object({
  title: z.string().trim().min(1).max(100),
  status: z.enum(["todo", "in-progress", "done"]).default("todo"),
  priority: z.enum(["low", "medium", "high"]).default("medium"),
  notes: z.string().max(1000).nullable().optional(),
  dueDate: z.string().max(32).nullable().optional(),
}).openapi("TaskBody");

const TaskSchema = z.object({
  id: z.number().int(),
  userId: z.number().int(),
  title: z.string(),
  status: z.enum(["todo", "in-progress", "done"]),
  priority: z.enum(["low", "medium", "high"]),
  notes: z.string().nullable(),
  dueDate: z.string().nullable(),
  attachment: z.string().nullable(),
  attachmentType: z.string().nullable(),
  deletedAt: z.number().int().nullable(),
  createdAt: z.number().int(),
}).openapi("Task");

const TaskListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(["todo", "in-progress", "done"]).optional(),
});

const TaskListResponseSchema = z.object({
  items: z.array(TaskSchema),
  page: z.number().int(),
  limit: z.number().int(),
  total: z.number().int(),
}).openapi("TaskListResponse");

const IdParamSchema = z.object({
  id: z.coerce.number().int().positive(),
});

const SummarySchema = z.object({
  todo: z.number().int(),
  "in-progress": z.number().int(),
  done: z.number().int(),
  total: z.number().int(),
}).openapi("TaskSummary");

const OkSchema = z.object({ ok: z.boolean() }).openapi("OkResponse");

function formatIssues(issues: readonly { path: PropertyKey[]; message: string }[]) {
  return issues.map((issue) => ({
    path: issue.path.map((segment) =>
      typeof segment === "number" ? segment : String(segment)
    ),
    message: issue.message,
  }));
}

/** Build the whole application around a database so tests can pass an isolated DB. */
export function createApp(handle: Db, options: CreateAppOptions = {}) {
  const jwtSecret = options.jwtSecret ?? Deno.env.get("JWT_SECRET") ?? "dev-secret";
  const adminEmail = (options.adminEmail ?? Deno.env.get("ADMIN_EMAIL") ?? "")
    .trim()
    .toLowerCase();
  const uploadDir = options.uploadDir ?? Deno.env.get("UPLOAD_DIR") ?? "./uploads";
  const kv = options.kv;
  const rateLimiter = new LoginRateLimiter(5, 60_000);
  const broadcaster = new TaskBroadcaster();
  const logSink = options.logSink ?? ((line: string) => console.log(line));

  const app = new OpenAPIHono<AppEnv>({
    defaultHook: (result, c) => {
      if (!result.success) {
        return c.json(
          {
            error: "validation failed",
            issues: formatIssues(result.error.issues),
          },
          400,
        );
      }
    },
  });

  // --- Bonus 10: Request ID + single-line JSON request logging ---
  app.use("*", async (c, next) => {
    const requestId = crypto.randomUUID();
    c.set("requestId", requestId);
    const start = performance.now();
    await next();
    c.header("x-request-id", requestId);
    if (!options.quietLogs) {
      logSink(
        JSON.stringify({
          requestId,
          method: c.req.method,
          path: c.req.path,
          status: c.res.status,
          ms: Math.round(performance.now() - start),
        }),
      );
    }
  });

  // --- Protect all /api/* routes with JWT middleware (R3 + Bonus 7) ---
  app.use("/api/*", requireAuth(jwtSecret));

  // --- OpenAPI Security Scheme & Docs (Bonus 8) ---
  app.openAPIRegistry.registerComponent("securitySchemes", "Bearer", {
    type: "http",
    scheme: "bearer",
    bearerFormat: "JWT",
  });

  // --- Health & Readiness Routes (R1 + Bonus 11) ---
  const healthRoute = createRoute({
    method: "get",
    path: "/health",
    summary: "Basic health check",
    responses: {
      200: {
        description: "Service is up",
        content: { "application/json": { schema: OkSchema } },
      },
    },
  });
  app.openapi(healthRoute, (c) => c.json({ ok: true }, 200));

  const healthzRoute = createRoute({
    method: "get",
    path: "/healthz",
    summary: "Liveness probe",
    responses: {
      200: {
        description: "Process is alive",
        content: { "application/json": { schema: OkSchema } },
      },
    },
  });
  app.openapi(healthzRoute, (c) => c.json({ ok: true }, 200));

  const readyzRoute = createRoute({
    method: "get",
    path: "/readyz",
    summary: "Readiness probe checking database connectivity",
    responses: {
      200: {
        description: "Database is reachable",
        content: { "application/json": { schema: z.object({ ready: z.boolean() }) } },
      },
      503: {
        description: "Database is not reachable",
        content: { "application/json": { schema: z.object({ ready: z.boolean() }) } },
      },
    },
  });
  app.openapi(readyzRoute, async (c) => {
    try {
      await handle.db.run(sql`SELECT 1`);
      return c.json({ ready: true }, 200);
    } catch {
      return c.json({ ready: false }, 503);
    }
  });

  // --- Auth Routes (R3 + Bonus 2 Transaction + Bonus 7 JWT + Bonus 9 RBAC + Bonus 15 Rate Limit) ---
  const registerRoute = createRoute({
    method: "post",
    path: "/auth/register",
    summary: "Register a new user and create a welcome task in one transaction",
    request: {
      body: {
        content: { "application/json": { schema: CredentialsSchema } },
      },
    },
    responses: {
      201: {
        description: "User created",
        content: { "application/json": { schema: UserPublicSchema } },
      },
      400: {
        description: "Validation failed",
        content: { "application/json": { schema: ErrorSchema } },
      },
      409: {
        description: "Email already registered",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(registerRoute, async (c) => {
    const { email, password } = c.req.valid("json");
    const normalizedEmail = email.trim().toLowerCase();

    const [existing] = await handle.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, normalizedEmail));

    if (existing) {
      return c.json({ error: "email already registered", issues: [] }, 409);
    }

    const passwordHash = await hashPassword(password);
    const role: Role = adminEmail && normalizedEmail === adminEmail ? "admin" : "user";

    const createdUser = await handle.db.transaction(async (tx) => {
      const [user] = await tx
        .insert(users)
        .values({ email: normalizedEmail, passwordHash, role })
        .returning({ id: users.id, email: users.email, role: users.role });

      if (options.onRegisterAfterUserInsert) {
        options.onRegisterAfterUserInsert();
      }

      await tx.insert(tasks).values({
        userId: user.id,
        title: "Welcome! Create your first task",
        status: "todo",
        priority: "low",
        notes: "Automatically created on registration.",
      });

      return user;
    });

    return c.json(createdUser, 201);
  });

  const loginRoute = createRoute({
    method: "post",
    path: "/auth/login",
    summary: "Authenticate and receive a signed JWT",
    request: {
      body: {
        content: { "application/json": { schema: CredentialsSchema } },
      },
    },
    responses: {
      200: {
        description: "Login succeeded",
        content: { "application/json": { schema: TokenResponseSchema } },
      },
      400: {
        description: "Validation failed",
        content: { "application/json": { schema: ErrorSchema } },
      },
      401: {
        description: "Invalid credentials",
        content: { "application/json": { schema: ErrorSchema } },
      },
      429: {
        description: "Too many failed login attempts",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(loginRoute, async (c) => {
    const { email, password } = c.req.valid("json");
    const normalizedEmail = email.trim().toLowerCase();

    const limitStatus = rateLimiter.check(normalizedEmail);
    if (limitStatus.blocked) {
      c.header("Retry-After", String(limitStatus.retryAfterSeconds));
      return c.json(
        { error: "too many failed login attempts, try again later", issues: [] },
        429,
      );
    }

    const [user] = await handle.db
      .select()
      .from(users)
      .where(eq(users.email, normalizedEmail));

    const valid = user ? await checkPassword(password, user.passwordHash) : false;
    if (!user || !valid) {
      rateLimiter.recordFailure(normalizedEmail);
      return c.json({ error: "invalid email or password", issues: [] }, 401);
    }

    rateLimiter.reset(normalizedEmail);
    const token = await signToken(user.id, user.role, { secret: jwtSecret });
    return c.json({ token }, 200);
  });

  // --- Task Helpers ---
  const activeOwnTask = (id: number, userId: number) =>
    and(eq(tasks.id, id), eq(tasks.userId, userId), isNull(tasks.deletedAt));

  const cacheKey = (userId: number, id: number): Deno.KvKey => ["task", userId, id];

  async function invalidateTaskCache(userId: number, id: number): Promise<void> {
    if (kv) {
      await kv.delete(cacheKey(userId, id));
    }
  }

  // --- GET /api/tasks (R4 + R6 + Bonus 2 + Bonus 6 Pool) ---
  const listTasksRoute = createRoute({
    method: "get",
    path: "/api/tasks",
    summary: "List the logged-in user's tasks with pagination and status filter",
    security: [{ Bearer: [] }],
    request: { query: TaskListQuerySchema },
    responses: {
      200: {
        description: "Paginated tasks",
        content: { "application/json": { schema: TaskListResponseSchema } },
      },
      400: {
        description: "Invalid query parameters",
        content: { "application/json": { schema: ErrorSchema } },
      },
      401: {
        description: "Unauthorized",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(listTasksRoute, async (c) => {
    const userId = c.get("userId");
    const { page, limit, status } = c.req.valid("query");

    const filter = status
      ? and(
        eq(tasks.userId, userId),
        eq(tasks.status, status),
        isNull(tasks.deletedAt),
      )
      : and(eq(tasks.userId, userId), isNull(tasks.deletedAt));

    const { items, total } = await handle.pool.use(async (db) => {
      const rows = await db
        .select()
        .from(tasks)
        .where(filter)
        .orderBy(desc(tasks.id))
        .limit(limit)
        .offset((page - 1) * limit);

      const [{ total: totalCount }] = await db
        .select({ total: count() })
        .from(tasks)
        .where(filter);

      return { items: rows, total: totalCount };
    });

    return c.json({ items, page, limit, total }, 200);
  });

  // --- POST /api/tasks (R4 + Bonus 6 Pool + Bonus 13 WS) ---
  const createTaskRoute = createRoute({
    method: "post",
    path: "/api/tasks",
    summary: "Create a new task for the logged-in user",
    security: [{ Bearer: [] }],
    request: {
      body: { content: { "application/json": { schema: TaskBodySchema } } },
    },
    responses: {
      201: {
        description: "Task created",
        content: { "application/json": { schema: TaskSchema } },
      },
      400: {
        description: "Validation failed",
        content: { "application/json": { schema: ErrorSchema } },
      },
      401: {
        description: "Unauthorized",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(createTaskRoute, async (c) => {
    const userId = c.get("userId");
    const body = c.req.valid("json");

    const created = await handle.pool.use(async (db) => {
      const [row] = await db
        .insert(tasks)
        .values({
          userId,
          title: body.title,
          status: body.status,
          priority: body.priority,
          notes: body.notes ?? null,
          dueDate: body.dueDate ?? null,
        })
        .returning();
      return row;
    });

    broadcaster.broadcast(userId, { type: "created", task: created });
    return c.json(created, 201);
  });

  // --- GET /api/tasks/:id (R4 + Bonus 6 Pool + Bonus 16 KV Cache) ---
  const getTaskRoute = createRoute({
    method: "get",
    path: "/api/tasks/{id}",
    summary: "Fetch a single task owned by the logged-in user",
    security: [{ Bearer: [] }],
    request: { params: IdParamSchema },
    responses: {
      200: {
        description: "Task found",
        content: { "application/json": { schema: TaskSchema } },
      },
      400: {
        description: "Invalid task id",
        content: { "application/json": { schema: ErrorSchema } },
      },
      401: {
        description: "Unauthorized",
        content: { "application/json": { schema: ErrorSchema } },
      },
      404: {
        description: "Task not found",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(getTaskRoute, async (c) => {
    const userId = c.get("userId");
    const { id } = c.req.valid("param");

    if (kv) {
      const hit = await kv.get<Task>(cacheKey(userId, id));
      if (hit.value) {
        return c.json(hit.value, 200);
      }
    }

    if (options.onTaskDbRead) {
      options.onTaskDbRead(id);
    }

    const task = await handle.pool.use(async (db) => {
      const [row] = await db
        .select()
        .from(tasks)
        .where(activeOwnTask(id, userId));
      return row ?? null;
    });

    if (!task) {
      return c.json({ error: "not found", issues: [] }, 404);
    }

    if (kv) {
      await kv.set(cacheKey(userId, id), task, { expireIn: 60_000 });
    }

    return c.json(task, 200);
  });

  // --- PUT /api/tasks/:id (R4 + Bonus 6 Pool + Bonus 13 WS + Bonus 16 KV) ---
  const updateTaskRoute = createRoute({
    method: "put",
    path: "/api/tasks/{id}",
    summary: "Update a task owned by the logged-in user",
    security: [{ Bearer: [] }],
    request: {
      params: IdParamSchema,
      body: { content: { "application/json": { schema: TaskBodySchema } } },
    },
    responses: {
      200: {
        description: "Task updated",
        content: { "application/json": { schema: TaskSchema } },
      },
      400: {
        description: "Validation failed",
        content: { "application/json": { schema: ErrorSchema } },
      },
      401: {
        description: "Unauthorized",
        content: { "application/json": { schema: ErrorSchema } },
      },
      404: {
        description: "Task not found",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(updateTaskRoute, async (c) => {
    const userId = c.get("userId");
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");

    const updated = await handle.pool.use(async (db) => {
      const [row] = await db
        .update(tasks)
        .set({
          title: body.title,
          status: body.status,
          priority: body.priority,
          ...(body.notes !== undefined ? { notes: body.notes } : {}),
          ...(body.dueDate !== undefined ? { dueDate: body.dueDate } : {}),
        })
        .where(activeOwnTask(id, userId))
        .returning();
      return row ?? null;
    });

    if (!updated) {
      return c.json({ error: "not found", issues: [] }, 404);
    }

    await invalidateTaskCache(userId, id);
    broadcaster.broadcast(userId, { type: "updated", task: updated });
    return c.json(updated, 200);
  });

  // --- DELETE /api/tasks/:id (R4 + Bonus 2 Soft Delete + Bonus 13 WS + Bonus 16 KV) ---
  const deleteTaskRoute = createRoute({
    method: "delete",
    path: "/api/tasks/{id}",
    summary: "Soft-delete a task owned by the logged-in user",
    security: [{ Bearer: [] }],
    request: { params: IdParamSchema },
    responses: {
      200: {
        description: "Task soft-deleted",
        content: { "application/json": { schema: OkSchema } },
      },
      400: {
        description: "Invalid task id",
        content: { "application/json": { schema: ErrorSchema } },
      },
      401: {
        description: "Unauthorized",
        content: { "application/json": { schema: ErrorSchema } },
      },
      404: {
        description: "Task not found",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(deleteTaskRoute, async (c) => {
    const userId = c.get("userId");
    const { id } = c.req.valid("param");
    const now = Math.floor(Date.now() / 1000);

    const deleted = await handle.pool.use(async (db) => {
      const [row] = await db
        .update(tasks)
        .set({ deletedAt: now })
        .where(activeOwnTask(id, userId))
        .returning();
      return row ?? null;
    });

    if (!deleted) {
      return c.json({ error: "not found", issues: [] }, 404);
    }

    await invalidateTaskCache(userId, id);
    broadcaster.broadcast(userId, { type: "deleted", task: deleted });
    return c.json({ ok: true }, 200);
  });

  // --- POST /api/tasks/:id/restore (Bonus 2) ---
  const restoreTaskRoute = createRoute({
    method: "post",
    path: "/api/tasks/{id}/restore",
    summary: "Restore a soft-deleted task owned by the logged-in user",
    security: [{ Bearer: [] }],
    request: { params: IdParamSchema },
    responses: {
      200: {
        description: "Task restored",
        content: { "application/json": { schema: TaskSchema } },
      },
      400: {
        description: "Invalid task id",
        content: { "application/json": { schema: ErrorSchema } },
      },
      401: {
        description: "Unauthorized",
        content: { "application/json": { schema: ErrorSchema } },
      },
      404: {
        description: "Deleted task not found",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(restoreTaskRoute, async (c) => {
    const userId = c.get("userId");
    const { id } = c.req.valid("param");

    const restored = await handle.pool.use(async (db) => {
      const [row] = await db
        .update(tasks)
        .set({ deletedAt: null })
        .where(
          and(
            eq(tasks.id, id),
            eq(tasks.userId, userId),
            isNotNull(tasks.deletedAt),
          ),
        )
        .returning();
      return row ?? null;
    });

    if (!restored) {
      return c.json({ error: "not found", issues: [] }, 404);
    }

    await invalidateTaskCache(userId, id);
    broadcaster.broadcast(userId, { type: "restored", task: restored });
    return c.json(restored, 200);
  });

  // --- Bonus 12: File Upload & Download ---
  const uploadAttachmentRoute = createRoute({
    method: "post",
    path: "/api/tasks/{id}/attachment",
    summary: "Attach a PNG or JPEG image (max 1 MB) to a task",
    security: [{ Bearer: [] }],
    request: { params: IdParamSchema },
    responses: {
      200: {
        description: "Attachment uploaded",
        content: {
          "application/json": {
            schema: z.object({
              ok: z.boolean(),
              attachment: z.string(),
              contentType: z.string(),
            }),
          },
        },
      },
      400: {
        description: "Missing file",
        content: { "application/json": { schema: ErrorSchema } },
      },
      401: {
        description: "Unauthorized",
        content: { "application/json": { schema: ErrorSchema } },
      },
      404: {
        description: "Task not found",
        content: { "application/json": { schema: ErrorSchema } },
      },
      413: {
        description: "File exceeds 1 MB limit",
        content: { "application/json": { schema: ErrorSchema } },
      },
      415: {
        description: "Unsupported media type",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(uploadAttachmentRoute, async (c) => {
    const userId = c.get("userId");
    const { id } = c.req.valid("param");

    const [task] = await handle.db
      .select({ id: tasks.id })
      .from(tasks)
      .where(activeOwnTask(id, userId));

    if (!task) {
      return c.json({ error: "not found", issues: [] }, 404);
    }

    const body = await c.req.parseBody();
    const file = body["file"];
    if (!(file instanceof File)) {
      return c.json({ error: "file required", issues: [] }, 400);
    }
    if (file.size > 1_000_000) {
      return c.json({ error: "file too large (max 1 MB)", issues: [] }, 413);
    }
    if (!["image/png", "image/jpeg"].includes(file.type)) {
      return c.json(
        { error: "unsupported media type (only image/png and image/jpeg)", issues: [] },
        415,
      );
    }

    const ext = file.type === "image/png" ? "png" : "jpg";
    const filename = `${crypto.randomUUID()}.${ext}`;
    await Deno.mkdir(uploadDir, { recursive: true });
    const bytes = new Uint8Array(await file.arrayBuffer());
    await Deno.writeFile(`${uploadDir}/${filename}`, bytes);

    await handle.db
      .update(tasks)
      .set({ attachment: filename, attachmentType: file.type })
      .where(activeOwnTask(id, userId));

    await invalidateTaskCache(userId, id);
    return c.json({ ok: true, attachment: filename, contentType: file.type }, 200);
  });

  const downloadAttachmentRoute = createRoute({
    method: "get",
    path: "/api/tasks/{id}/attachment",
    summary: "Download the image attached to a task",
    security: [{ Bearer: [] }],
    request: { params: IdParamSchema },
    responses: {
      200: { description: "Raw image bytes" },
      400: {
        description: "Invalid task id",
        content: { "application/json": { schema: ErrorSchema } },
      },
      401: {
        description: "Unauthorized",
        content: { "application/json": { schema: ErrorSchema } },
      },
      404: {
        description: "Task or attachment not found",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(downloadAttachmentRoute, async (c) => {
    const userId = c.get("userId");
    const { id } = c.req.valid("param");

    const [task] = await handle.db
      .select({
        attachment: tasks.attachment,
        attachmentType: tasks.attachmentType,
      })
      .from(tasks)
      .where(activeOwnTask(id, userId));

    if (!task || !task.attachment) {
      return c.json({ error: "not found", issues: [] }, 404);
    }

    try {
      const bytes = await Deno.readFile(`${uploadDir}/${task.attachment}`);
      const contentType = task.attachmentType ??
        (task.attachment.endsWith(".png") ? "image/png" : "image/jpeg");
      return new Response(bytes, {
        status: 200,
        headers: { "content-type": contentType },
      });
    } catch {
      return c.json({ error: "not found", issues: [] }, 404);
    }
  });

  // --- Bonus 3: GET /api/me/summary (single GROUP BY query, avoids N+1) ---
  const summaryRoute = createRoute({
    method: "get",
    path: "/api/me/summary",
    summary: "Return count of active tasks per status using one GROUP BY query",
    security: [{ Bearer: [] }],
    responses: {
      200: {
        description: "Task counts per status",
        content: { "application/json": { schema: SummarySchema } },
      },
      401: {
        description: "Unauthorized",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(summaryRoute, async (c) => {
    const userId = c.get("userId");
    const rows = await handle.pool.use((db) =>
      db
        .select({ status: tasks.status, n: count() })
        .from(tasks)
        .where(and(eq(tasks.userId, userId), isNull(tasks.deletedAt)))
        .groupBy(tasks.status)
    );

    const summary = { todo: 0, "in-progress": 0, done: 0, total: 0 };
    for (const row of rows) {
      summary[row.status] = row.n;
      summary.total += row.n;
    }
    return c.json(summary, 200);
  });

  // --- Bonus 9: RBAC Admin Route ---
  app.use("/api/admin/*", requireRole("admin"));

  const adminUsersRoute = createRoute({
    method: "get",
    path: "/api/admin/users",
    summary: "List all registered users (admin only)",
    security: [{ Bearer: [] }],
    responses: {
      200: {
        description: "List of users without password hashes",
        content: {
          "application/json": {
            schema: z.object({
              users: z.array(
                z.object({
                  id: z.number().int(),
                  email: z.string(),
                  role: z.enum(["user", "admin"]),
                  createdAt: z.number().int(),
                }),
              ),
            }),
          },
        },
      },
      401: {
        description: "Unauthorized",
        content: { "application/json": { schema: ErrorSchema } },
      },
      403: {
        description: "Forbidden (admin role required)",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });

  app.openapi(adminUsersRoute, async (c) => {
    const rows = await handle.db
      .select({
        id: users.id,
        email: users.email,
        role: users.role,
        createdAt: users.createdAt,
      })
      .from(users);
    return c.json({ users: rows }, 200);
  });

  // --- Bonus 13: WebSocket Live Updates ---
  app.get("/ws", async (c) => {
    const token = c.req.query("token") ?? "";
    const verified = await verifyToken(token, jwtSecret);
    if (!verified) {
      return c.json({ error: "unauthorized", issues: [] }, 401);
    }
    const { socket, response } = Deno.upgradeWebSocket(c.req.raw);
    socket.onopen = () => broadcaster.add(verified.userId, socket);
    socket.onclose = () => broadcaster.remove(verified.userId, socket);
    socket.onerror = () => broadcaster.remove(verified.userId, socket);
    return response;
  });

  // --- Bonus 8: OpenAPI Document & Swagger UI ---
  app.doc("/openapi.json", {
    openapi: "3.0.0",
    info: {
      title: "Tasks API",
      version: "1.0.0",
      description: "MIS 233 Assignment 5 Tasks API (Mehmet Durmaz, 2024502045)",
    },
  });

  app.get("/docs", (c) => {
    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Tasks API Docs</title>
  <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5/swagger-ui.css" />
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
  <script>
    window.ui = SwaggerUIBundle({
      url: "/openapi.json",
      dom_id: "#swagger-ui",
      persistAuthorization: true
    });
  </script>
</body>
</html>`;
    return c.html(html);
  });

  // --- Global Error Handlers (R5 + Bonus 10 requestId) ---
  app.notFound((c) =>
    c.json(
      { error: "not found", issues: [], requestId: c.get("requestId") },
      404,
    )
  );

  app.onError((err, c) => {
    if (err instanceof SyntaxError) {
      return c.json(
        {
          error: "invalid JSON body",
          issues: [],
          requestId: c.get("requestId"),
        },
        400,
      );
    }
    console.error(err);
    return c.json(
      { error: "internal error", issues: [], requestId: c.get("requestId") },
      500,
    );
  });

  return app;
}
