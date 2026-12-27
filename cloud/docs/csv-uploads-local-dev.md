# CSV uploads: local development

How to run hosted CSV uploads (decision 0023) on one
machine: the browser uploads to a local S3, the ingest worker loads the file
into a local ClickHouse, and the executor reads it back for chat.

| Piece | Local | Production |
| --- | --- | --- |
| Upload store | `clickhouse/clickhouse-server:25.8` on `localhost:18123` | ClickHouse Cloud Scale service |
| Bucket | RustFS (S3-compatible) on `localhost:19000`, bucket `hq-uploads-local` | S3, KMS, role-based |
| Ingest worker | `pnpm ingest:dev` | ECS service, `HYPEQUERY_EXECUTOR_ROLE=ingest` |

MinIO's images are no longer on Docker Hub, so the stack uses RustFS, which
speaks the same S3 API, including presigned POST and bucket CORS. The console
is on `http://localhost:19001` (`hqlocaladmin` / `hqlocaladmin-secret`).

## Two addresses for one bucket

ClickHouse runs in docker and reads the bucket as `http://s3:9000`. The worker
and the browser use `http://localhost:19000`. The worker builds the `s3(…)`
URL from `UPLOAD_S3_CLICKHOUSE_ENDPOINT` and its own S3 calls from
`UPLOAD_S3_ENDPOINT`.

## Steps

1. **Start the stack.** It starts ClickHouse and S3, creates the
   `hq_upload_reader` settings profile and quota
   (`infra/upload-store/sql/01-reader-profile.sql`), creates the bucket with a
   CORS rule for `http://localhost:3000`, and seeds the `upload_store` row
   `local` (host `http://localhost:18123`, 10 GB).

   ```sh
   pnpm upload-store:up
   ```

   The seed writes to `DATABASE_URL` from `apps/web/.env`, or to
   `UPLOAD_STORE_DATABASE_URL` when set. It refuses anything but a local
   Postgres unless `UPLOAD_STORE_SEED_ALLOW_REMOTE=1` (for a Neon
   development branch you own). The URL is never printed. Run step 2 first on
   a fresh database. `pnpm upload-store:down` stops the stack and keeps its
   volumes.

2. **Apply the migrations** (0093 adds `upload_store` and `csv_upload`) to the
   same database the web app uses:

   ```sh
   DATABASE_URL=… pnpm --filter @hypequery-app/web db:migrate
   ```

   `db:migrate` doesn't read `.env`; pass the URL. Never point it at a shared
   or production database from a laptop.

3. **Configure the web app.** Add to `apps/web/.env`
   (`apps/web/src/lib/uploads/config.ts`):

   ```sh
   UPLOAD_S3_BUCKET=hq-uploads-local
   UPLOAD_S3_REGION=us-east-1
   UPLOAD_S3_ENDPOINT=http://localhost:19000
   UPLOAD_S3_ACCESS_KEY_ID=hqlocaladmin
   UPLOAD_S3_SECRET_ACCESS_KEY=hqlocaladmin-secret
   ```

   The web app must run on `http://localhost:3000` (the bucket's CORS
   origin). For another origin, run step 1 with
   `UPLOAD_LOCAL_APP_ORIGIN=http://localhost:3002`.

4. **Configure the executor.** The executor that serves chat reaches the
   upload reader at `http://localhost:18123`, a private address. Add to
   `apps/executor/.env` (development only; production refuses it):

   ```sh
   HYPEQUERY_EXECUTOR_ALLOW_PRIVATE_CLICKHOUSE=true
   ```

5. **Configure the ingest worker.**

   ```sh
   cp apps/executor/.env.ingest.example apps/executor/.env.ingest
   ```

   Set `INGEST_DATABASE_URL` to the web app's database. Locally the worker may
   share the web tier's URL; with `NODE_ENV=production` it must be its own
   role (`infra/upload-store/sql/03-ingest-postgres-role.sql`) and differ from
   `DATABASE_URL` and `EXECUTOR_DATABASE_URL`. `.env.ingest` is gitignored.

6. **Run everything**, each in its own terminal:

   ```sh
   pnpm dev                                    # web on :3000
   pnpm --filter @hypequery-app/executor dev # executor on :8080
   pnpm ingest:dev                             # ingest worker
   ```

7. **Upload.** Open `http://localhost:3000/onboarding/clickhouse`, choose
   the upload option and drop a CSV. The row goes `awaiting_upload` →
   `queued` → `loading` → `loaded`; the worker logs `ingest_job_loaded`. The
   web app then saves the reader as the project's connection, and the table
   is queryable in chat.

## Checking by hand

```sh
# Tables the worker created
curl -s -u hq_ingest:local-ingest-admin localhost:18123 \
  --data-binary "SELECT database, name, total_rows FROM system.tables WHERE database LIKE 'up\_%'"

# Jobs
psql "$DATABASE_URL" -c "SELECT id, status, table_name, row_count, error_code FROM csv_upload ORDER BY created_at DESC LIMIT 10"
```

## Ingest worker settings

| Variable | Meaning |
| --- | --- |
| `HYPEQUERY_EXECUTOR_ROLE` | `ingest` runs the worker instead of the HTTP service (default `execute`). |
| `INGEST_DATABASE_URL` | The worker's Postgres role: SELECT, UPDATE on `csv_upload` and `upload_store`. |
| `UPLOAD_STORE_ADMIN_CREDENTIALS` | JSON keyed by `upload_store.id`: `{"<id>": {"url", "username", "password"}}`. Never logged. |
| `UPLOAD_S3_BUCKET`, `UPLOAD_S3_REGION` | The upload bucket. |
| `UPLOAD_S3_ROLE_ARN` | Production: the role ClickHouse assumes, `s3(…, extra_credentials(role_arn = …))`. |
| `UPLOAD_S3_ENDPOINT`, `UPLOAD_S3_CLICKHOUSE_ENDPOINT`, `UPLOAD_S3_ACCESS_KEY_ID`, `UPLOAD_S3_SECRET_ACCESS_KEY` | Local only; refused in production. |
| `INGEST_CONCURRENCY` (2), `INGEST_POLL_INTERVAL_MS` (2000), `INGEST_LEASE_MS` (120000), `INGEST_MAX_ATTEMPTS` (5), `INGEST_CAPACITY_INTERVAL_MS` (300000), `INGEST_HEARTBEAT_INTERVAL_MS` (60000), `INGEST_SHUTDOWN_GRACE_MS` (90000), `INGEST_WORKER_ID` | Tuning. |

## Integration tests

With the stack up and `apps/executor/.env.ingest` in place:

```sh
cd apps/executor
UPLOAD_STORE_INTEGRATION=1 node --env-file=.env.ingest node_modules/vitest/vitest.mjs run src/ingest/ingest.integration.test.ts
# plus a generated ~100 MB file:
UPLOAD_STORE_INTEGRATION=1 UPLOAD_STORE_INTEGRATION_LARGE=1 node --env-file=.env.ingest node_modules/vitest/vitest.mjs run src/ingest/ingest.integration.test.ts
```

They insert `csv_upload` rows directly, so `INGEST_DATABASE_URL` must be an
owner of a local database, and they delete what they create.
