# Architecture Decision Records

Each record gives the context, the decision, the alternatives considered and the consequences.

## ADR-001: Next.js 16 monolith with a separate worker process
**Context.** One small team needs to ship a marketing site, a dashboard, an API and an admin
panel, and maintain them.

**Decision.** One Next.js App Router application (pages and `/api/v1` route handlers), plus a
Node worker process built from the same codebase.

**Alternatives.**
- Separate frontend and backend services (more moving parts).
- Serverless functions only (long jobs don't fit).

**Consequences.**
- Shared types and validation.
- Horizontal scaling by adding stateless web replicas and worker replicas.
- A clear seam if the API ever needs to be split out: the service layer has no Next.js
  dependencies.

## ADR-002: Supabase for Postgres, Auth and Storage, with direct Postgres access
**Context.** We need managed Postgres with pgvector, a trusted authentication provider (password
hashing, email flows), and object storage. There is a free tier for getting started, and a
self-host option.

**Decision.** Use Supabase Auth via `@supabase/ssr` for sessions and Supabase Storage for
files. Access data **directly through postgres.js**, not through PostgREST. Tables live in a
private `app` schema.

**Alternatives.**
- supabase-js and PostgREST: harder to do transactions and complex SQL.
- Prisma or Drizzle: extra abstraction, and RLS context handling is awkward.
- Self-built auth: higher risk.

**Consequences.**
- Full SQL power and real transactions.
- RLS is still enforced: `withUserTx` sets `role authenticated` plus the JWT claims.
- Portable to any Postgres that has the Supabase auth schema.

## ADR-003: Row Level Security as defence in depth, plus explicit service-context scoping
**Decision.**
- Every user request runs in a transaction as `authenticated`. Policies restrict rows to the
  caller's tenants.
- Commercial and privileged operations go through security-definer functions that check
  `auth.uid()`.
- The worker and anonymous endpoints use the owner context and must filter by `tenant_id`.
  This is covered by tests and review.

**Consequences.** A missing `WHERE tenant_id` in user-facing code cannot leak data
(`tests/integration/rls-isolation.test.ts` proves this). Service-context code needs careful
review.

## ADR-004: Postgres-backed job queue (no extra broker)
**Decision.** Use an `app.jobs` table. Jobs are enqueued in the same transaction as the data
change (a transactional outbox) and claimed with `FOR UPDATE SKIP LOCKED`. Leases give crash
recovery, failures retry with exponential backoff and jitter, and exhausted jobs go to `dead`.
A cron HTTP trigger covers serverless deployments.

**Alternatives.**
- BullMQ/Redis: no transactional enqueue; Redis would become critical state.
- SQS or Cloud Tasks: vendor lock-in.

**Consequences.**
- Exactly-once enqueue relative to the data change, and at-least-once execution. Handlers are
  idempotent.
- Good for thousands of jobs per minute. Beyond that, see SCALING_STRATEGY.md for partitioning
  or moving to a broker.

## ADR-005: Provider-neutral AI layer with fallbacks
**Decision.**
- Define `LlmProvider` and `EmbeddingProvider` interfaces.
- Anthropic uses the official SDK. OpenAI-compatible providers use `fetch` with Zod-validated
  responses.
- Each call is wrapped: timeout, then retry, then circuit breaker, then fallback provider, then
  an extractive answer.

**Consequences.**
- Businesses keep a working widget during provider outages.
- Local development and CI run free (Ollama, or local-hash embeddings).

## ADR-006: Sliding-window-counter rate limiting in Redis
**Decision.** Two fixed-window counters per key, weighted, applied atomically in a Lua script.
Keys carry a hash tag (cluster-safe) and a TTL. On Redis failure, fall back to an in-memory
store and emit a metric. Policies are configurable through `RATE_LIMIT_OVERRIDES`.

**Alternatives.**
- Token bucket: equivalent, but harder to explain to customers.
- Sliding log: O(n) memory.

**Consequences.**
- O(1) per key and smooth across window edges.
- Verified atomic across two "instances" (`tests/integration/ratelimit-redis.test.ts`).

## ADR-007: Fixed-width 1536-dimension vectors with zero padding
**Decision.**
- Store `vector(1536)`. Pad smaller models (for example nomic, at 768) with zeros; cosine
  similarity is unchanged.
- Record `embedding_model` per chunk and only compare against the current model.
- Use an HNSW index with `iterative_scan` (pgvector 0.8 or later) so tenant filtering keeps
  recall.

**Consequences.** Switching embedding models needs no migration, only re-processing the
documents (there is a "Reprocess" button).

## ADR-008: Hybrid retrieval and validated citations for grounding
**Decision.**
- Fuse vector and full-text results with RRF (k=60). Drop weak vector hits below a
  per-tenant `min_similarity`.
- Wrap sources in delimited `<source>` blocks with sanitised content, and put the guardrails
  first.
- Strip citations that don't refer to a supplied source.

**Consequences.**
- Handles exact terms such as prices and product codes better than vectors alone.
- Reduces hallucination and fake citations.

## ADR-009: Idempotency keys for creates
**Decision.** An optional `Idempotency-Key` header on lead creation and public lead capture.
The first response is stored for 24 hours, and the key is released on failure.

**Consequences.** Safe client retries and double-click protection.

## ADR-010: Cache Components disabled
**Context.** Next.js 16 enables `cacheComponents` by default, which requires every
cookie-reading component to sit behind Suspense, with build-time validation.

**Decision.** Disable it. Dashboard pages are per-tenant and session-bound. Marketing pages use
ISR (`revalidate = 300`) instead.

**Consequences.** Simpler code. The landing page still serves at about 215 req/s on a laptop,
and CDN-friendly.

## ADR-011: CSP without nonces
**Decision.** A static CSP: `script-src 'self' 'unsafe-inline'` (Next.js hydration needs inline
scripts), no third-party origins, and `frame-ancestors 'none'` except for `/widget`. Nonce-based
CSP would force every page to render dynamically.

**Consequences.**
- React escapes all output and there is no `dangerouslySetInnerHTML`, so XSS risk stays low.
- Revisit if third-party scripts are ever added.

## ADR-012: Embeddable widget in an iframe on the platform origin
**Decision.** `embed.js` creates a button and a sandboxed iframe at `/widget/<key>`. A
per-tenant website allow-list is enforced with HMAC embed tokens bound to the embedding origin.

**Consequences.**
- The host page and widget are isolated, and there is no CORS for chat.
- Non-browser clients can still forge a Referer. Rate limits and quotas bound that abuse.

## ADR-013: Job scheduling uses the database clock
**Context.** Tests showed that app-server clock skew could delay newly enqueued jobs.

**Decision.** `run_at` defaults to the DB's `now()`, and delays are expressed as
`now() + interval`.

## ADR-014: Zod 4 with `.nullish()` for optional fields
**Context.** Zod 4 treats a union with `z.undefined()` plus `transform`/`pipe` as a required key.

**Decision.** Build optional fields from `z.string().nullish()`. This is covered by unit tests.
