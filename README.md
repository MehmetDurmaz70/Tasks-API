# Tasks API: Mehmet Durmaz, 2024502045

A complete Tasks API built with **Deno 2**, **Hono** (`@hono/zod-openapi`), **Drizzle
ORM**, **SQLite / libSQL**, **Zod 4**, **bcrypt**, **JWT (`jose`)**, and **Deno KV**.

## Run it

```bash
cp .env.example .env
deno task dev        # API on http://localhost:8000
deno task test       # 25 automated tests (no server needed)
deno task check      # TypeScript type-check across src/, tests/, scripts/
deno fmt --check     # Format check
deno lint            # Lint check
```

## Try it in a browser (given, not graded)

Start the API first (`deno task dev`), then in a second terminal:

```bash
deno task ui:install   # once
deno task ui:dev       # UI on http://localhost:5173
```

Interactive OpenAPI documentation (Swagger UI) is also available at
`http://localhost:8000/docs` (spec at `/openapi.json`).

---

## Design decisions (R8)

### Tables

- **`users`**: `id`, `email` (unique, normalized to lowercase), `password_hash` (bcrypt
  cost 10), `role` (`"user" | "admin"`, default `"user"`), `created_at` (SQL default
  `(strftime('%s','now'))`).
- **`tasks`**: `id`, `user_id` (foreign key to `users.id`), `title`, `status`
  (`"todo" | "in-progress" | "done"`, default `"todo"`), `priority`
  (`"low" | "medium" | "high"`, default `"medium"`), `notes` (nullable), `due_date`
  (nullable ISO date string, added via second Drizzle Kit migration), `attachment` &
  `attachment_type` (nullable, for uploaded PNG/JPEG images), `deleted_at` (nullable Unix
  timestamp for soft delete), `created_at` (SQL default). Indexed by
  `idx_tasks_user_status(user_id, status)`.
- **`sessions`**: Kept in the schema for reference/compatibility, while active
  authentication uses signed HS256 JWTs (Bonus 7).

### Routes & Security Choices

- **404 instead of 403 for another user's task**: Every task query filters by
  `and(eq(tasks.id, id), eq(tasks.userId, userId), isNull(tasks.deletedAt))`. Returning
  `404` avoids leaking whether a task ID exists in another user's account.
- **Identical 401 message on login**: Wrong email and wrong password both return
  `401 { "error": "invalid email or password", "issues": [] }` to prevent account
  enumeration.
- **Single error shape**: Every validation error (`400`), auth failure (`401`/`403`),
  conflict (`409`), rate limit (`429`), not-found (`404`), and server error (`500`) uses
  `{ "error": "...", "issues": [...] }` (with `requestId` included on `404` and `500`).
- **No string-concatenated SQL**: All queries use Drizzle operators (`eq`, `and`,
  `isNull`, `count`, `groupBy`) or parameterized SQL.
- **SQL default for `created_at`**: Using `sql\`(strftime('%s','now'))\`` ensures each
  inserted row gets its own timestamp instead of a single module-load timestamp.

---

## API with curl (R8)

All outputs below were captured from a live run of `src/main.ts`:

```bash
# 1. Health check
curl -s http://localhost:8000/health
# {"ok":true}

# 2. Register
curl -s -X POST http://localhost:8000/auth/register \
  -H 'content-type: application/json' \
  -d '{"email":"mehmet@example.com","password":"secret123"}'
# {"id":1,"email":"mehmet@example.com","role":"user"}

# 3. Login
curl -s -X POST http://localhost:8000/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"mehmet@example.com","password":"secret123"}'
# {"token":"eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoidXNlciIsInN1YiI6IjEiLCJpYXQiOjE3OTYzNTg0ODMsImV4cCI6MTc5NjM2MjA4M30.N728TUkHl93hj2VlpKD6v2t4PdgoZZma6SkHgc4pSE4"}

# 4. Create a task
curl -s -X POST http://localhost:8000/api/tasks \
  -H 'content-type: application/json' \
  -H "Authorization: Bearer $TOKEN" \
  -d '{"title":"Submit Assignment 5","priority":"high","dueDate":"2026-12-04"}'
# {"id":2,"userId":1,"title":"Submit Assignment 5","status":"todo","priority":"high","notes":null,"dueDate":"2026-12-04","attachment":null,"attachmentType":null,"deletedAt":null,"createdAt":1796358483}

# 5. List tasks (paginated)
curl -s "http://localhost:8000/api/tasks?page=1&limit=10" \
  -H "Authorization: Bearer $TOKEN"
# {"items":[{"id":2,"userId":1,"title":"Submit Assignment 5","status":"todo","priority":"high","notes":null,"dueDate":"2026-12-04","attachment":null,"attachmentType":null,"deletedAt":null,"createdAt":1796358483},{"id":1,"userId":1,"title":"Welcome! Create your first task","status":"todo","priority":"low","notes":"Automatically created on registration.","dueDate":null,"attachment":null,"attachmentType":null,"deletedAt":null,"createdAt":1796358482}],"page":1,"limit":10,"total":2}

# 6. Get one task
curl -s http://localhost:8000/api/tasks/2 \
  -H "Authorization: Bearer $TOKEN"
# {"id":2,"userId":1,"title":"Submit Assignment 5","status":"todo","priority":"high","notes":null,"dueDate":"2026-12-04","attachment":null,"attachmentType":null,"deletedAt":null,"createdAt":1796358483}

# 7. Update a task
curl -s -X PUT http://localhost:8000/api/tasks/2 \
  -H 'content-type: application/json' \
  -H "Authorization: Bearer $TOKEN" \
  -d '{"title":"Submit Assignment 5","status":"done","priority":"high"}'
# {"id":2,"userId":1,"title":"Submit Assignment 5","status":"done","priority":"high","notes":null,"dueDate":"2026-12-04","attachment":null,"attachmentType":null,"deletedAt":null,"createdAt":1796358483}

# 8. Task summary (Bonus 3)
curl -s http://localhost:8000/api/me/summary \
  -H "Authorization: Bearer $TOKEN"
# {"todo":1,"in-progress":0,"done":1,"total":2}

# 9. Soft-delete a task
curl -s -X DELETE http://localhost:8000/api/tasks/2 \
  -H "Authorization: Bearer $TOKEN"
# {"ok":true}

# 10. Restore a soft-deleted task (Bonus 2)
curl -s -X POST http://localhost:8000/api/tasks/2/restore \
  -H "Authorization: Bearer $TOKEN"
# {"id":2,"userId":1,"title":"Submit Assignment 5","status":"done","priority":"high","notes":null,"dueDate":"2026-12-04","attachment":null,"attachmentType":null,"deletedAt":null,"createdAt":1796358483}
```

---

## My own log (R8)

1. **Starter UI failed `deno lint` on Deno 2.9.8**
   - _Error:_
     `error[jsx-button-has-type]: button elements must have a type attribute --> ui/src/App.tsx:126:14`
     (6 occurrences).
   - _Cause:_ Newer Deno lint rules flag `<button>` without an explicit `type` inside the
     given `ui/` folder, which the assignment states should not be modified.
   - _Fix:_ Added `"lint": { "exclude": ["ui/", "drizzle/"] }` and matching `fmt.exclude`
     in `deno.json` so all backend, test, and script files stay strictly linted without
     altering `ui/`.

2. **Malformed JSON in PowerShell `curl.exe` triggered HTTP 500 instead of 400**
   - _Error:_
     `{"error":"internal error","issues":[],"requestId":"b538ddc5-bb42-42b4-88d0-73747dc293a2"}`
     when sending escaped quotes in PowerShell `curl.exe -d '{\"title\":...}'`.
   - _Cause:_ PowerShell stripped inner quotes, producing invalid JSON, and `c.req.json()`
     threw a `SyntaxError` that fell through to `app.onError` as 500.
   - _Fix:_ Updated `app.onError` in `src/app.ts` to catch `SyntaxError` and return
     `400 { error: "invalid JSON body", issues: [], requestId }`, and piped raw JSON via
     `--data-binary "@-"` in PowerShell.

3. **Zod 4 + `@hono/zod-openapi` error shape mismatch**
   - _What surprised me:_ By default, `OpenAPIHono` returns Zod's raw
     `{ success: false, error: { name: "ZodError", ... } }` payload instead of the
     assignment's `{ error: "validation failed", issues: [...] }` format.
   - _Fix:_ Passed a custom `defaultHook` to `new OpenAPIHono({ defaultHook })` that
     normalizes `result.error.issues` into `{ error: "validation failed", issues }` with
     status `400`.

4. **Welcome task created on registration affected pagination counts**
   - _What surprised me:_ After adding Bonus 2's transactional welcome task in
     `POST /auth/register`, every newly registered user starts with 1 `"todo"` task
     instead of 0.
   - _Fix:_ Updated summary and pagination tests to explicitly account for the initial
     `"todo"` welcome task (or filter by `status=done`), making the test assertions
     accurate and deterministic.

5. **Deno test resource sanitizers with libSQL clients and Deno KV**
   - _What went wrong:_ Keeping temporary SQLite clients and `Deno.openKv(":memory:")`
     handles open at the end of a test causes Deno's resource sanitizer to fail the test
     with leaked resources.
   - _Fix:_ Added `close()` to `Db` (closing every pooled libSQL client) and a `cleanup()`
     helper in `tests/helpers.ts` called inside `try ... finally` in every test to close
     DB + KV handles and remove temporary `.db` / `uploads` files.

---

## Bonuses claimed

### Bonus 1: Migrations with Drizzle Kit

- Configured `drizzle.config.ts`, `db:generate`, and `db:migrate` tasks in `deno.json`,
  and replaced hand-written SQL in `src/db.ts` with
  `migrate(handle.db, { migrationsFolder: "./drizzle" })`.
- First generated `drizzle/0000_massive_chat.sql` for `users`, `sessions`, `tasks`, and
  `idx_tasks_user_status`.
- Then added a nullable `dueDate` (`due_date`) column to `tasks` in `src/schema.ts` and
  ran `deno task db:generate` again, producing `drizzle/0001_nervous_sentry.sql`
  containing `ALTER TABLE \`tasks\` ADD \`due_date\` text;`.

### Bonus 2: Soft delete, restore and a transaction

- Added nullable `deletedAt` (`deleted_at`) to `tasks`. `DELETE /api/tasks/:id` stamps
  `deletedAt` instead of removing the row, and all list/get/update queries filter with
  `isNull(tasks.deletedAt)`.
- Added `POST /api/tasks/:id/restore` which clears `deletedAt` only when
  `isNotNull(tasks.deletedAt)` (returns `404` if active or not owned).
- `POST /auth/register` wraps user creation and the initial
  `"Welcome! Create your first task"` insert in
  `handle.db.transaction(async (tx) => ...)`.
- Tested in `tests/tasks_test.ts` (delete -> hidden -> restore) and `tests/auth_test.ts`
  (mid-transaction throw rolls back the user insert completely).

### Bonus 3: Joins and the N+1 problem

- Added `GET /api/me/summary` using a single `GROUP BY status` query over active tasks for
  the logged-in user.
- Measured with `deno task bench` (`scripts/benchmark_index.ts`) using Drizzle's query
  logger on 1,000 tasks for user 7:
  - **Naive approach (4 queries):** 1 query to fetch all tasks + 3 `SELECT count(*)`
    queries (one per status found):
    - `select "id", ... from "tasks" where "tasks"."user_id" = ?`
    - `select count(*) from "tasks" where ("tasks"."user_id" = ? and "tasks"."status" = ?)`
      (×3)
  - **Optimized `GROUP BY` approach (1 query):**
    - `select "status", count(*) from "tasks" where "tasks"."user_id" = ? group by "tasks"."status"`
- The naive approach scales linearly with the number of groups/rows (`1 + N` round-trips),
  while `GROUP BY` always executes in a single query. Tested in `tests/tasks_test.ts`.

### Bonus 4: Indexes and EXPLAIN

- Defined composite index `idx_tasks_user_status` on `tasks(user_id, status)` in
  `src/schema.ts` and `drizzle/0000_massive_chat.sql`.
- Benchmarked on 20,000 tasks across 20 users with `deno task bench`
  (`scripts/benchmark_index.ts`):
  - **Before index:** `EXPLAIN QUERY PLAN` -> `SCAN tasks` | 50 runs: **245.66 ms**
  - **After index:** `EXPLAIN QUERY PLAN` ->
    `SEARCH tasks USING INDEX idx_tasks_user_status (user_id=? AND status=?)` | 50 runs:
    **193.11 ms**
- **Index cost:** Indexes speed up reads on the indexed columns, but they consume extra
  disk space and add a small write overhead because SQLite must update the B-tree index on
  every `INSERT`, `UPDATE`, and `DELETE`.

### Bonus 5: Seed data

- Created `scripts/seed.ts` with `deno task seed`. Refuses to run when
  `APP_ENV=production`.
- Inserts two demo users (`admin@example.com` / `AdminPassword123` with role `admin`, and
  `demo@example.com` / `DemoPassword123` with role `user`) using `onConflictDoNothing()`,
  plus 20 demo tasks only if the user has no tasks yet.
- Verified idempotency: first run inserted 20 tasks; second run logged
  `Skipping tasks for ... (already seeded)` and inserted 0 tasks.

### Bonus 6: A connection pool (Postgres or SQLite)

- Implemented **Option B** (custom SQLite connection pool) in `src/pool.ts` (`Pool<T>`
  with FIFO wait queue, `acquire`, `release`, and `use` with `finally`).
- `src/db.ts` opens `POOL_SIZE` (default `4`, configurable via env) libSQL clients on the
  same SQLite file, configures `PRAGMA journal_mode=WAL` and `PRAGMA busy_timeout=5000`,
  and task routes borrow connections via `handle.pool.use(...)`.
- **Pool size choice:** Default `4` balances concurrent read requests without exhausting
  file descriptors on a single-node SQLite file.
- **When all connections are busy:** `acquire()` enqueues a Promise resolver in
  `#waiting`; as soon as another request finishes and calls `release()`, the connection is
  handed directly to the next waiting caller in FIFO order.
- **Why SQLite gains less than Postgres:** Postgres runs concurrent server-side workers
  over TCP where pooling avoids expensive TCP/TLS handshakes and allows parallel writes
  across tables. SQLite is an in-process file database that allows only one writer at a
  time even in WAL mode, so pooling mainly bounds concurrency and allows parallel reads.
- Tested in `tests/bonuses_test.ts`: 20 concurrent jobs on a pool of 3 peak at exactly `3`
  active jobs and all 20 complete.

### Bonus 7: JWT instead of sessions

- Replaced database session lookups with HS256 signed JWTs using `jose` (`signToken` /
  `verifyToken` in `src/auth.ts`, 1-hour expiry, `sub` = userId, `role` claim).
- `src/config.ts` refuses to start in `production` if `JWT_SECRET` is still `dev-secret`
  or a placeholder.
- **Sessions vs. JWT:** JWTs eliminate the per-request database lookup and scale cleanly
  across multiple API instances sharing one secret. The trade-off is revocation: a session
  row can be deleted immediately to log a user out, whereas a stateless JWT remains valid
  until its `exp` timestamp unless you add a denylist or short-lived access + refresh
  tokens.
- Tested in `tests/auth_test.ts`: tampered token, expired token, and wrong-secret token
  all return `401`.

### Bonus 8: OpenAPI and a docs page

- Built the app with `OpenAPIHono` (`@hono/zod-openapi`) and `createRoute`, sharing the
  exact Zod schemas used for runtime validation.
- Registered the `Bearer` HTTP security scheme and attached `security: [{ Bearer: [] }]`
  to all protected routes, documenting `400`, `401`, `403`, `404`, `409`, `413`, `415`,
  and `429` responses.
- Served `/openapi.json` and Swagger UI at `/docs`. Verified in `tests/bonuses_test.ts`.

### Bonus 9: Roles (RBAC)

- Added `role` (`"user" | "admin"`, default `"user"`) to `users`, embedded `role` in the
  JWT payload, and implemented `requireRole(...roles)` in `src/auth.ts`.
- Admins are created either via `ADMIN_EMAIL` (matching email receives `"admin"` on
  registration) or via `deno task seed` (`admin@example.com`).
- Protected `GET /api/admin/users` with `requireRole("admin")`.
- **401 vs. 403:** `401 Unauthorized` means the caller is not authenticated (missing,
  invalid, or expired credentials). `403 Forbidden` means the caller's identity is known,
  but their role lacks permission for the requested resource.
- Tested all three cases (`401`, `403`, `200`) in `tests/bonuses_test.ts`.

### Bonus 10: Logging and request ids

- Added a global middleware in `src/app.ts` that generates `crypto.randomUUID()`, sets
  `x-request-id` on every response, includes `requestId` in `404`/`500` error bodies, and
  logs one JSON line per request (`{ requestId, method, path, status, ms }`).
- Verified in `tests/bonuses_test.ts` that neither passwords nor tokens appear in emitted
  log lines (only metadata fields are serialized, never request bodies or `Authorization`
  headers).
- Real log excerpt from live server run:
  ```json
  {"requestId":"ebd8cfe5-5a91-4516-8e03-9ba666d0d71a","method":"POST","path":"/auth/register","status":201,"ms":261}
  {"requestId":"137efba7-ddeb-4f40-bbbd-b1de4ae48c06","method":"POST","path":"/auth/login","status":200,"ms":166}
  {"requestId":"1baf7532-f17b-46a1-8d77-94386570d07f","method":"POST","path":"/api/tasks","status":201,"ms":82}
  ```

### Bonus 11: Health, readiness and configuration

- Added `GET /healthz` (200 liveness) and `GET /readyz` (`SELECT 1` readiness, returning
  `503` if the DB fails).
- Created `src/config.ts` with a single Zod-validated `loadConfig()` object (validating
  `PORT`, `DATABASE_URL`, `JWT_SECRET`, `APP_ENV`, `ADMIN_EMAIL`, `POOL_SIZE`,
  `UPLOAD_DIR`) and refusing `dev-secret` in `production`.
- Added `.env.test`, `.env.production`, and `start:prod` / `test:env` tasks in
  `deno.json`. Tested in `tests/health_test.ts`.

### Bonus 12: File upload

- Added `POST /api/tasks/:id/attachment` and `GET /api/tasks/:id/attachment`.
- Validates file presence (`400`), size <= 1 MB (`413`), and MIME type `image/png` or
  `image/jpeg` (`415`). Stores files in `uploads/` under a generated `crypto.randomUUID()`
  filename (never trusting user filenames), excluded from Git.
- Download verifies task ownership (`404` for other users) and streams bytes with the
  stored `Content-Type`. Tested all 3 failures + upload/download in
  `tests/bonuses_test.ts`.

### Bonus 13: WebSocket live updates

- Added `GET /ws?token=...` which verifies the JWT before upgrading via
  `Deno.upgradeWebSocket` (returns `401` on invalid token).
- `TaskBroadcaster` (`src/ws.ts`) maintains a `Map<number, Set<WebSocket>>` keyed by
  `userId` and broadcasts `{ type, task }` on create, update, delete, and restore only to
  that user's open tabs.
- Tested in `tests/bonuses_test.ts` (both `401` rejection and a live WebSocket client
  receiving `{ type: "created", task }` over an ephemeral server).

### Bonus 14: A background job with Deno.cron

- Implemented idempotent `purgeOldDone(db, days)` in `src/jobs.ts` and registered
  `Deno.cron("purge old done tasks", "0 3 * * *", ...)` in `src/main.ts` with
  `--unstable-cron` in `dev` and `start` tasks.
- Logs `{"job":"purge","removed":N}` on each run. Tested unit behavior and idempotency in
  `tests/bonuses_test.ts`.

### Bonus 15: Rate limit on login

- Implemented `LoginRateLimiter` in `src/rate_limit.ts`. After 5 failed login attempts for
  an email within 60 seconds, subsequent attempts return `429` with a `Retry-After` header
  (even with the correct password). A successful login resets the counter.
- **Limitations:** Because the map is kept in process memory and keyed by email, it does
  not share state across multiple server replicas (use Deno KV or Redis for multi-instance
  deployments) and does not stop a credential-stuffing attack distributed across many
  different email addresses (which also requires IP-based throttling).
- Tested in `tests/auth_test.ts`.

### Bonus 16: A cache with Deno KV

- `GET /api/tasks/:id` checks Deno KV under key `["task", userId, id]` (60-second TTL via
  `{ expireIn: 60_000 }`).
- Including `userId` in the key ensures strict tenant isolation so one user can never read
  another user's cached task.
- `PUT`, `DELETE`, `POST /restore`, and `POST /attachment` immediately call
  `kv.delete(["task", userId, id])` to prevent stale reads.
- Tested cache hit (counting DB reads), invalidation on update, and cross-user isolation
  in `tests/bonuses_test.ts`.

### Bonus 17: Docker

- Added `Dockerfile` (based on `denoland/deno:2.6.3`, running as non-root `USER deno`,
  copying `deno.json` and `deno.lock` before source so dependency downloads stay cached,
  and storing SQLite on the `/data` volume) and `.dockerignore` (excluding `ui`, `tests`,
  `scripts`, `*.db`, `.env`, `uploads`, `.git`, `node_modules`).
- **Image size:** `tasks-api:latest` — **424 MB** disk usage (**108 MB** compressed
  content size) from `docker images tasks-api`. Using `.dockerignore` keeps the build
  context at 89.35 kB, and switching to a distroless or `denoland/deno:alpine` base image
  would shrink the final image further.
- **Permission flags explained:**
  - `--allow-net`: bind HTTP/WebSocket server and connect to remote libSQL if configured.
  - `--allow-env`: read `PORT`, `DATABASE_URL`, `JWT_SECRET`, `APP_ENV`, etc.
  - `--allow-read` / `--allow-write`: read migrations and read/write `/data/tasks.db`,
    Deno KV, and `/app/uploads`.
  - `--allow-ffi` / `--allow-sys`: required by `@libsql/client`'s native SQLite bindings.
- **Verified persistence across container restarts:**
  ```bash
  docker build -t tasks-api .
  docker images tasks-api
  # IMAGE              ID             DISK USAGE   CONTENT SIZE
  # tasks-api:latest   07cae557efd3   424MB        108MB

  docker volume create tasksdata
  docker run -d --rm --name tasks -p 8000:8000 \
    -e JWT_SECRET=my-strong-prod-secret-123456 -v tasksdata:/data tasks-api

  # 1. Register user -> 201 Created
  curl -i -X POST http://localhost:8000/auth/register \
    -H 'content-type: application/json' \
    -d '{"email":"docker@example.com","password":"secret123"}'
  # HTTP/1.1 201 Created
  # {"id":1,"email":"docker@example.com","role":"user"}

  # 2. Stop and restart container with the same volume
  docker stop tasks
  docker run -d --rm --name tasks -p 8000:8000 \
    -e JWT_SECRET=my-strong-prod-secret-123456 -v tasksdata:/data tasks-api

  # 3. Register same email again -> 409 Conflict (data survived restart)
  curl -i -X POST http://localhost:8000/auth/register \
    -H 'content-type: application/json' \
    -d '{"email":"docker@example.com","password":"secret123"}'
  # HTTP/1.1 409 Conflict
  # {"error":"email already registered","issues":[]}
  ```

### Bonus 18: Continuous integration

- Added `.github/workflows/ci.yml` running `deno fmt --check`, `deno lint`,
  `deno task check`, and `deno task test` on every `push` and `pull_request` using
  `denoland/setup-deno@v2`.
- Verified both outcomes on GitHub Actions:
  - **Green run (`master`):**
    https://github.com/MehmetDurmaz70/Tasks-API/actions/runs/47268157590
  - **Red run (`test-ci-failure`, intentionally failing `tests/health_test.ts`):**
    https://github.com/MehmetDurmaz70/Tasks-API/actions/runs/47268254316

### Bonus 19: Deploy

- **Live Public URL:** https://tasks-api-tc7f.onrender.com (Swagger UI at
  https://tasks-api-tc7f.onrender.com/docs)
- **Database:** Hosted libSQL on **Turso** (`DATABASE_URL` + `DATABASE_AUTH_TOKEN` passed
  to `createClient({ url, authToken })` in `src/db.ts`, no secrets committed to Git).
- **What went wrong & how it was solved:** I first created an account to deploy on Deno
  Deploy (`console.deno.com`), but Deno Deploy displayed
  `"New signups are closed — Deno
  Deploy is winding down and will shut down in April 2027"`,
  preventing new organization creation. Because the API already had a working
  `Dockerfile`, GitHub repository, and Turso libSQL support, I deployed it to **Render**
  (Docker Web Service) connected directly to `https://github.com/MehmetDurmaz70/Tasks-API`
  with `DATABASE_URL`, `DATABASE_AUTH_TOKEN`, `JWT_SECRET`, `APP_ENV=production`, and
  `ADMIN_EMAIL` configured in the dashboard.
- **Live verification with `curl`:**
  ```bash
  curl -s https://tasks-api-tc7f.onrender.com/health
  # {"ok":true}

  curl -s https://tasks-api-tc7f.onrender.com/readyz
  # {"ready":true}

  curl -s -X POST https://tasks-api-tc7f.onrender.com/auth/register \
    -H 'content-type: application/json' \
    -d '{"email":"deploy-demo@example.com","password":"Password123"}'
  # {"id":1,"email":"deploy-demo@example.com","role":"user"}

  curl -s -X POST https://tasks-api-tc7f.onrender.com/auth/login \
    -H 'content-type: application/json' \
    -d '{"email":"deploy-demo@example.com","password":"Password123"}'
  # {"token":"eyJhbGciOiJIUzI1NiJ9..."}

  curl -s https://tasks-api-tc7f.onrender.com/api/tasks \
    -H "Authorization: Bearer $TOKEN"
  # {"items":[{"id":1,"userId":1,"title":"Welcome! Create your first task","status":"todo","priority":"low","notes":"Automatically created on registration.","dueDate":null,"attachment":null,"attachmentType":null,"deletedAt":null,"createdAt":1796360883}],"page":1,"limit":20,"total":1}
  ```

### Bonus 20: Git repository

- Repository URL: https://github.com/MehmetDurmaz70/Tasks-API
- Includes `.gitignore` excluding `.env`, `*.db`, `node_modules/`, and `uploads/`, and a
  clean incremental commit history following the assignment steps. Runs cleanly after
  `git clone` and `deno task test`.
