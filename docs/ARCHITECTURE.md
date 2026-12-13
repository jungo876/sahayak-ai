# Architecture

## Overview

```mermaid
flowchart LR
  subgraph Clients
    B[Business users<br/>dashboard]
    V[Website visitors<br/>embed.js widget / HTML forms]
    A[Platform admin]
  end
  subgraph Edge
    LB[Reverse proxy / LB<br/>TLS, body limits]
  end
  subgraph App["Next.js app (stateless, N replicas)"]
    P[proxy.ts<br/>session refresh, request id,<br/>page guards]
    RSC[Server components<br/>dashboard pages]
    API["/api/v1 route handlers<br/>route(): CSRF · auth · rate limit · errors · metrics"]
    SVC[Service layer<br/>leads · customers · tenants · documents · workflows · chat]
  end
  W["Worker (M replicas)<br/>ingestion · workflows · notifications · maintenance"]
  subgraph Data
    PG[(Postgres 17 + pgvector<br/>RLS on every table)]
    R[(Redis<br/>rate limits)]
    S[(Object storage<br/>Supabase Storage)]
    AUTH[Supabase Auth]
  end
  subgraph External
    LLM[LLM: Claude / OpenAI-compatible / Ollama]
    EMB[Embeddings API]
    MAIL[Email: Resend / SMTP]
    WA[WhatsApp Cloud API]
    AV[ClamAV optional]
  end

  B & V & A --> LB --> P --> RSC & API
  RSC --> SVC
  API --> SVC
  SVC --> PG
  API --> R
  API --> AUTH
  SVC --> S
  SVC -->|chat| LLM
  SVC -->|query embedding| EMB
  SVC -->|enqueue jobs in same tx| PG
  W -->|claim SKIP LOCKED| PG
  W --> S & EMB & MAIL & WA
  SVC --> AV
  WA -->|status webhook, HMAC| API
```

## Layering

| Layer | Location | Responsibility |
|---|---|---|
| Presentation | `src/app/**` (pages), `src/components/**` | Server components render using services directly; client components call `/api/v1` through `src/lib/api-client.ts`. |
| HTTP | `src/app/api/v1/**`, `src/server/http/*` | Thin handlers: parse with Zod, then call one service. `route()` adds request/correlation IDs, a CSRF origin check, auth (`none`, `user`, `tenant` with roles, `platform_admin`), rate limits, error mapping and metrics. |
| Services | `src/server/services/*`, `src/server/ai/*`, `src/server/automation/*` | Business rules, authorization checks, quotas, audit logging and job enqueueing. They take an `Actor` (user, tenant, role, plan limits). |
| Data | `src/server/db/client.ts` | `withUserTx` runs as role `authenticated` with JWT claims, so RLS applies. `withServiceTx` is the owner context, used only by the worker and anonymous endpoints, and must filter by `tenant_id`. |
| Infrastructure | `src/server/{cache,ratelimit,resilience,storage,notifications,observability,jobs}` | Redis, rate limiting, retry/backoff/circuit breaker, storage drivers, email/WhatsApp, logging/metrics/alerts, job queue. |
| Shared | `src/lib/*` | Types, Zod validation schemas (used on both client and server), formatting, the client API wrapper. No server imports. |

**Rule:** anything under `src/server` that touches Next.js request APIs (`next/headers`) is
marked `server-only`. The worker imports only modules free of Next.js dependencies, for
example `auth/admin.ts` rather than `auth/supabase.ts`.

## Request lifecycles

### Authenticated API call

```mermaid
sequenceDiagram
  participant C as Browser
  participant R as route() wrapper
  participant S as Supabase Auth
  participant L as Rate limiter (Redis)
  participant SV as Service
  participant DB as Postgres (RLS)
  C->>R: PATCH /api/v1/leads/:id (cookie, Origin)
  R->>R: request id, CSRF same-origin check
  R->>S: getClaims() (verify JWT)
  R->>DB: memberships for user (validate active tenant cookie)
  R->>L: api_user sliding window (atomic Lua)
  R->>SV: updateLead(actor, id, zod-validated patch)
  SV->>DB: BEGIN; SET role authenticated + claims
  SV->>DB: SELECT ... FOR UPDATE / UPDATE / INSERT activity / enqueue_job / audit
  SV->>DB: COMMIT
  R-->>C: 200 JSON + x-request-id (errors use {error:{code,message,requestId}})
```

### Chat (RAG) request

1. **Prepare** (short transaction). Consume the monthly AI quota atomically, load the AI
   settings, check that the caller owns the conversation, load recent history, then run hybrid
   retrieval: embed the query, then pgvector HNSW with an iterative scan and a tenant filter,
   plus full-text search, fused with RRF.
2. **Generate** (no database transaction held). The call runs through a timeout, then retries
   (exponential backoff with jitter, transient errors only), then a circuit breaker, then the
   fallback provider. If everything fails, the answer is extracted from the retrieved text
   (`outcome=degraded`).
3. **Persist** (short transaction). Validate citations against the supplied sources, then
   store both messages, the usage and the cost estimate.

### Document ingestion (asynchronous)

The upload request validates the file (extension, magic bytes, active-content heuristics,
optional ClamAV), checks for duplicates by sha256, stores it in object storage, and inserts the
document and the `document.ingest` job **in one transaction**. The worker then downloads the
file, extracts the text, chunks it (structure-aware, with overlap), embeds it in batches, and
atomically replaces the chunks, marking the document `ready` or `failed`.

### Lead to follow-up automation

Creating a lead runs in one transaction that inserts the lead and its activity and enqueues
`workflow.trigger` plus `notification.new_lead` (a transactional outbox). The trigger job
creates one `workflow_run` per matching workflow, unique per workflow and event. Each step runs
as a `workflow.step` job. A step's side effects (such as queueing an outbound email) and the
advance of `current_step` commit together, so a re-delivered job is a no-op. `wait` steps
re-enqueue themselves with a delay measured on the DB clock. `notification.send` delivers
through the provider using the provider's idempotency key where available, and records the
status in `outbound_messages` and the lead timeline.

## Synchronous vs asynchronous

| Operation | Mode | Why |
|---|---|---|
| CRUD, settings, auth | Sync | Fast, and the user needs the result. |
| Chat answer | Sync (bounded by timeouts) | Interactive. Retries and fallback stay within the request budget. |
| Document extraction and embedding | **Async** | Seconds to minutes. Retries are needed and request threads mustn't be held. |
| Emails and WhatsApp | **Async** | External latency and failures. Retries with idempotency keys. |
| Workflow steps and waits | **Async** | Delays of minutes to days, and must survive restarts. |
| Cleanup and retention | **Async** (hourly) | Maintenance. |

## Multi-tenancy model

- `app.tenants` is the customer business. `app.tenant_members(tenant_id, user_id, role)` holds
  memberships, and a user may belong to several businesses.
- The active business is chosen by an `active_tenant` cookie and **always re-validated**
  against memberships.
- Every tenant table has a `tenant_id` and RLS policies using
  `tenant_id in (select app.member_tenant_ids())`. These are security-definer helpers, so
  policies are evaluated once per query.
- Privileged changes go through security-definer functions that re-check authorization in SQL:
  plan and status changes (`admin_update_tenant`), tenant creation, job enqueueing (with an
  allow-list) and quotas (with plan-derived limits).
- The `app` schema is **not exposed** through Supabase's REST API. Only the server talks to
  Postgres.

See [DATABASE_DESIGN.md](DATABASE_DESIGN.md) and [SECURITY.md](SECURITY.md).

## Configuration and providers

All configuration is validated at startup by `src/server/config/env.ts` (Zod). Production and
staging refuse unsafe settings: no Redis, development-only providers, or weak secrets.
Providers are pluggable:

| Concern | Implementations |
|---|---|
| Chat LLM | `anthropic` (official SDK, default `claude-opus-5-5`, server-side refusal fallback), `openai_compatible` |
| Embeddings | `openai_compatible` (OpenAI, Ollama, Voyage, Jina...), `local_hash` (dev/test only) |
| Email | `resend`, `smtp`, `console` (dev) |
| WhatsApp | `meta` (Cloud API), `mock` (dev) |
| Storage | `supabase`, `local` (single-instance dev) |
| Rate-limit store | Redis (Lua), with an in-memory fallback on Redis errors |
