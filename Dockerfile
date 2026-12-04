# Mehmet Durmaz, 2024502045
FROM denoland/deno:2.6.3

WORKDIR /app

# Copy dependency manifests first so Docker caches downloaded packages across code changes
COPY deno.json deno.lock* ./
COPY drizzle ./drizzle
COPY src ./src

RUN deno cache --unstable-kv --unstable-cron src/main.ts

RUN mkdir -p /data /app/uploads && chown -R deno:deno /data /app/uploads

USER deno

ENV DATABASE_URL=file:/data/tasks.db
ENV UPLOAD_DIR=/app/uploads
ENV PORT=8000
ENV APP_ENV=production

EXPOSE 8000

CMD ["run", "--allow-net", "--allow-env", "--allow-read", "--allow-write", "--allow-ffi", "--allow-sys", "--unstable-kv", "--unstable-cron", "src/main.ts"]
