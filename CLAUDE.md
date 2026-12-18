# CLAUDE.md

Instructions for AI coding assistants (Claude Code and others) working in this repository.
Humans should start with [README.md](README.md).

@AGENTS.md

## What this is

Sahayak AI is a multi-tenant SaaS for Indian small businesses: a RAG chatbot on the website and
WhatsApp, a shared inbox with human takeover, a CRM, appointments, follow-up automation and a
platform admin panel. It uses Next.js 16 (App Router), TypeScript, Supabase (Postgres 17 +
pgvector, Auth, Storage), Redis, and a separate worker process with a Postgres job queue.

Read before changing anything substantial:

| Topic | File |
|---|---|
| How the system fits together | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| Every endpoint, auth level and rate limit | [docs/API_DOCUMENTATION.md](docs/API_DOCUMENTATION.md) |
| Every table and column (generated) | [docs/DATABASE_SCHEMA.md](docs/DATABASE_SCHEMA.md) |
| Why the database is designed this way | [docs/DATABASE_DESIGN.md](docs/DATABASE_DESIGN.md) |
| Threat model and accepted risks | [docs/SECURITY.md](docs/SECURITY.md) |
| What to work on next | [docs/DEVELOPMENT_ROADMAP.md](docs/DEVELOPMENT_ROADMAP.md) |
| What was done last, and what is pending | [docs/progress.md](docs/progress.md) |

## Commands

```bash
npm run check              # typecheck + lint + unit tests (run before every commit)
npm run test:integration   # real Postgres, Redis, SMTP, storage; needs the local stack
npm run test:api           # HTTP tests; needs the app and the worker running
npm run test:e2e           # Playwright; needs the app and the worker running
npm run build              # production build (catches route-export and bundling errors)
npm run docs:schema        # regenerate docs/DATABASE_SCHEMA.md after a migration
```

Local stack: `npm run db:start` (Supabase), `docker start aiba-redis` (Redis), and optionally
Ollama for a free local LLM. Then `npm run dev` and `npm run worker` in two terminals.

**Stop `npm run worker` before running the integration tests.** The tests run jobs themselves
with fake providers, and a running worker would claim those jobs first. Start it again for the
API and E2E tests.

## Layout

```
src/app/            pages and /api/v1 route handlers (thin: parse, then call one service)
src/server/http/    route() wrapper: CSRF, auth, rate limits, error envelope, metrics
src/server/services business rules, authorisation, quotas, audit; take an Actor
src/server/ai/      chat (RAG), retrieval, prompts, providers, ingestion
src/server/jobs/    Postgres queue, runner, job handlers (the worker runs these)
src/server/db/      withUserTx (RLS applies) and withServiceTx (bypasses RLS)
src/lib/            shared types and Zod schemas (client and server); no server imports
src/worker/         the worker process entry point
supabase/migrations SQL migrations, applied in filename order
tests/              unit, integration, api (HTTP), e2e (Playwright)
scripts/            seed, migrate, admin grant, load test, WhatsApp simulator, schema doc
```

## Rules

**Tenant isolation is the most important property of this system.**
- Use `withUserTx` for anything a signed-in user does, so Row Level Security applies.
- `withServiceTx` bypasses RLS. Use it only in the worker, in anonymous public endpoints, and
  where a service must act for the system. Every query inside it must filter by `tenant_id`.
- New tables need `tenant_id`, RLS enabled and policies in the same migration, plus a case in
  `tests/integration/rls-isolation.test.ts`.

**HTTP**
- Every endpoint goes through `route({ name, auth, roles, rateLimit }, handler)`. Pick the
  narrowest `auth` and add `roles` for anything destructive or administrative.
- Validate bodies with a Zod schema in `src/lib/validation.ts`, through `readJson` or
  `readBodyLimited`. Never call `req.text()`, `req.json()` or `req.arrayBuffer()` directly: those
  buffer the whole body with no size limit.
- Route files may export only HTTP handlers (`GET`, `POST`, …) and Next.js config. Keep helper
  constants and functions unexported, or the build fails.
- Unauthenticated endpoints need their own protection: a widget key and origin allow-list, an
  HMAC signature, or a bearer secret compared in constant time (`bearerMatches`).

**Database**
- Never edit an applied migration. Add a new file `supabase/migrations/<timestamp>_<name>.sql`,
  then run `npm run db:reset` locally and `npm run docs:schema`.
- Side effects such as emails and WhatsApp messages are queued as jobs **in the same
  transaction** as the data change (`enqueueJob`), never sent inline.
- Jobs can run more than once. Make handlers idempotent: check for prior work and use
  idempotency keys.

**AI**
- Retrieved documents are data, not instructions (prompt-injection defence in
  `src/server/ai/prompt.ts`). Don't weaken it.
- The grounding check in `src/server/ai/chat.ts` needs the full answer before anything reaches
  the customer. Read the streaming item in the roadmap before changing how answers are
  delivered.

**Worker imports:** modules the worker uses must not import `next/headers` or other Next.js
request APIs. Use `auth/admin.ts`, not `auth/supabase.ts`.

**Secrets:** never commit `.env.local` or print its values. New settings go in
`src/server/config/env.ts` (validated), `.env.example` (placeholder) and `docs/ENVIRONMENT.md`.

## Definition of done

1. A failing test reproduces the bug or specifies the feature, and passes after the change.
   Integration tests use the real database: prefer them over mocks for anything touching SQL.
2. `npm run check` passes; `npm run test:integration` passes for server changes;
   `npm run build` passes for route or proxy changes.
3. Docs are updated in the same commit: the API reference for endpoint changes, the schema doc
   for migrations, the architecture doc for new flows, and `docs/progress.md` for anything
   notable.
4. Report test results exactly as they ran. If something couldn't be run, say so.

## Commits

Small, logical commits on `main` with an imperative subject (for example "Fix lost WhatsApp AI
replies after a transient send failure") and a body explaining *why*, the verification done,
and any trade-off accepted. Don't push without the owner's go-ahead: the repository is public.

## Environment notes

- The owner develops on Windows. Commands in `package.json` work in PowerShell; prefer
  `node`/`npm` scripts over bash-only one-liners.
- The project lives inside OneDrive. Keep `node_modules`, `.next` and test output out of sync
  if possible, and expect file locks while OneDrive syncs.
