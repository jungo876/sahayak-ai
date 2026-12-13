# Deployment guide

> Nothing has been deployed publicly yet. This guide describes how to do it. Don't deploy to
> production until you have worked through [PRODUCTION_READINESS.md](PRODUCTION_READINESS.md).

## Topology

```
[Cloudflare / LB + TLS] -> web (Next.js standalone) x N  --\
                                                             >-> Supabase (Postgres+pgvector, Auth, Storage)
                           worker x M  ----------------------/        Redis (rate limits)
```

`web` is stateless. `worker` can run as many replicas as needed (jobs are claimed with
`SKIP LOCKED`). Both need the same environment variables.

## 1. Provision the backing services

| Service | Recommended | Notes |
|---|---|---|
| Postgres, Auth, Storage | **Supabase** project in the **Mumbai (ap-south-1)** region | Free tier to start, Pro for production (daily backups, PITR add-on). Self-hosted Supabase also works. |
| Redis | Upstash, Redis Cloud, ElastiCache, or the `redis` container in compose | Required in staging and production. Use TLS (`rediss://`). |
| Email | Resend, or SMTP (Amazon SES, Zoho, Brevo, Google Workspace) | Verify your sending domain (SPF, DKIM, DMARC). |
| LLM | Anthropic (Claude) or any OpenAI-compatible provider | Set spend limits in the provider console. |
| Embeddings | OpenAI `text-embedding-3-small` (`EMBEDDING_DIMENSIONS=1536`), or Voyage | Changing the model later requires re-processing documents. |
| WhatsApp | Meta WhatsApp Cloud API | Needs a verified Business, a phone number and approved templates. |

**Supabase settings:**
1. Under Auth, then URL configuration: set the Site URL to your `APP_URL`, and add
   `https://YOUR_DOMAIN/auth/callback` as a redirect URL.
2. Under Auth: enable email confirmations, set the password minimum to 10 with letters and
   digits, enable leaked-password protection, and configure custom SMTP.
3. Under Database: copy the **session pooler** connection string for container deployments,
   or the **transaction pooler** string for serverless with `DATABASE_PREPARED_STATEMENTS=false`.
   Set `DATABASE_SSL=require`.
4. Apply migrations by running `supabase link --project-ref <ref>` then `supabase db push`, or
   `DATABASE_URL=... npm run db:migrate`.
5. Don't add the `app` schema to "Exposed schemas" in the API settings.

## 2. Configure the environment
Copy `.env.example` to `.env.production` and fill it in. [ENVIRONMENT.md](ENVIRONMENT.md)
documents every variable. Startup **fails fast** if production settings are unsafe:
- Redis is missing.
- A dev-only provider is selected (`local_hash`, the WhatsApp `mock`, or local storage).
- `IP_HASH_SALT` or `CRON_SECRET` is too short.

Generate secrets with `openssl rand -hex 32`.

## 3a. Deploy with Docker Compose (VM, e.g. AWS Lightsail, DigitalOcean, Hetzner, E2E Networks)
```bash
docker compose --env-file .env.production build
docker compose --env-file .env.production --profile tools run --rm migrate
docker compose --env-file .env.production up -d
docker compose --env-file .env.production up -d --scale web=2 --scale worker=2   # scale out
```
- Put Caddy, nginx or Cloudflare in front for TLS. Set the body size limit to 12 MB.
- Set `TRUST_PROXY_HEADERS=true` with `TRUSTED_PROXY_HOPS=1` for one proxy, or
  `CLIENT_IP_HEADER=cf-connecting-ip` behind Cloudflare.
- Health checks: web `GET /api/v1/health/ready` (returns 503 when not ready); worker
  `GET :9464/healthz`.
- Optional malware scanning: add `--profile security` and set `CLAMAV_HOST=clamav`.

## 3b. Kubernetes or another container platform (ECS, Cloud Run, Fly.io, Render, Railway)
- Use two deployments from the same Dockerfile: `--target web` (port 3000) and
  `--target worker`.
- Probes: liveness `/api/v1/health/live`, readiness `/api/v1/health/ready`; worker liveness
  `:9464/healthz`.
- Graceful shutdown: allow at least 30s termination grace for web and 40s for the worker.
- Run migrations as a pre-deploy job: `node --import tsx scripts/migrate.ts` (worker image).

## 3c. Serverless (Vercel or similar) without a long-running worker
- Deploy the Next.js app normally.
- Set `JOB_RUNNER=inline` (processes jobs after writes). Also schedule a cron every minute:
  `POST /api/v1/internal/jobs/run` with `Authorization: Bearer $CRON_SECRET`.
- Use the transaction pooler with `DATABASE_PREPARED_STATEMENTS=false` and a small
  `DATABASE_POOL_MAX`, around 3.
- Large PDF ingestion may hit function time limits. A worker container is preferred.

## 4. Post-deploy steps
1. Sign up with your own email, then run `npm run admin:grant -- you@company.com` (from the
   worker container: `node --conditions=react-server --import tsx scripts/grant-platform-admin.ts you@company.com`).
2. Open `/admin` and check the plans and prices.
3. Smoke test: `curl https://YOUR_DOMAIN/api/v1/health/ready`, sign up a test business, upload
   a document, ask the assistant a question, and submit the widget form.
4. Configure Prometheus to scrape `/api/v1/metrics` with `Authorization: Bearer $METRICS_TOKEN`,
   and set `ALERT_WEBHOOK_URL`.

## Environments
| | development | staging | production |
|---|---|---|---|
| `APP_ENV` | development | staging | production |
| Database | local Supabase CLI | separate Supabase project | separate Supabase project |
| Providers | Ollama, Mailpit, WhatsApp mock | real providers, sandbox numbers | real providers |
| Data | `seed:demo` | anonymised or demo data | real |

## Rollback
- **App:** images are immutable. Redeploy the previous tag
  (`docker compose up -d` with `image: ...:<previous>`), or roll back in Kubernetes.
- **Database:** migrations are forward-only and written expand-then-contract, so the previous
  app version keeps working on the new schema. To revert a schema change, ship a new
  migration. Restore from backup only for data corruption (see
  [DISASTER_RECOVERY.md](DISASTER_RECOVERY.md)).
- **Feature risk:** disable workflows or the widget per tenant from the dashboard, or set
  `LLM_PROVIDER=none` to force extractive answers during an AI incident.

## CI/CD
`.github/workflows/ci.yml` runs:
- typecheck, lint and unit tests, plus the build;
- an npm audit (fails on high-severity advisories);
- integration, API and E2E tests against an ephemeral Supabase and Redis;
- Docker builds.

Add a deploy job after CI is green (for example, push images to GHCR and roll out). It is
deliberately **not** included, since deployment needs your approval and credentials.
