# System design

This document summarises the design properties. Detailed component views are in
[ARCHITECTURE.md](ARCHITECTURE.md), and the reasoning behind each choice is in
[ARCHITECTURE_DECISIONS.md](ARCHITECTURE_DECISIONS.md).

## Requirements → design
| Requirement | Design |
|---|---|
| Sell to many SMBs from one deployment | Shared-schema multi-tenancy with `tenant_id` plus Postgres RLS. Per-tenant plans, quotas, settings and a widget key. |
| Strict data isolation | RLS on every table, a private schema, membership re-validation and explicit service-context scoping. Proven by tests. |
| AI answers grounded in the business's documents | Hybrid RAG (vector, full-text, RRF), guardrail prompt and validated citations |
| Keep working when AI providers fail | Timeout, then retry with jitter, then circuit breaker, then fallback model, then an extractive answer |
| Follow up every lead | Transactional outbox, Postgres job queue and a durable workflow engine with waits |
| Protect against abuse and cost blow-ups | Redis sliding-window limits (IP, user, tenant, account), plan quotas in SQL and honeypots |
| Operable by a small team | Structured logs with correlation IDs, Prometheus metrics, health and readiness endpoints, an admin Operations page and an alert webhook |
| Portable hosting | Docker images (web and worker). Runs on any container host or serverless (inline runner plus cron). Provider-neutral AI. |

## API contract
- **Versioning:** everything lives under `/api/v1`. Breaking changes go to `/api/v2`, with v1
  kept for a deprecation period.
- **JSON in and out.** The error envelope is always
  `{ "error": { "code", "message", "requestId", "details?" } }`. Codes used:
  - `bad_request`, `validation_failed` (422, with field `details`)
  - `unauthorized`, `forbidden`, `not_found`, `conflict`
  - `payload_too_large`, `quota_exceeded` (402), `rate_limited` (429 with `Retry-After`)
  - `unavailable` (503), `internal_error`
- **Every response** carries `x-request-id`. Clients may send `x-request-id` and
  `x-correlation-id`, which are propagated into logs and jobs.
- **Pagination:** `?limit=&cursor=` returns `{ items, nextCursor }` (an opaque keyset cursor).
- **Idempotency:** the `Idempotency-Key` header on `POST /leads` and `POST /public/leads`.
  Replays return `idempotent-replayed: true`.
- **Auth:**
  - Dashboard: cookie session plus a same-origin check for writes.
  - Public: the `x-widget-key` header, with `x-widget-token` when the tenant restricts
    websites.
  - Cron and metrics: bearer tokens.
  - Webhooks: HMAC signatures.

### Endpoint index (v1)
- **Auth:** `POST /auth/login|register|logout|forgot-password|reset-password`,
  `GET /auth/callback` (page route)
- **Tenancy:** `POST /onboarding`, `POST /tenants/active`
- **Leads:**
  - `GET|POST /leads`
  - `GET /leads/pipeline`
  - `GET|PATCH|DELETE /leads/:id`
  - `POST /leads/:id/notes`
  - `POST /leads/:id/convert`
- **Customers:** `GET|POST /customers`, `GET|PATCH|DELETE /customers/:id`
- **Analytics:** `GET /analytics/overview?days=`
- **Knowledge:** `GET|POST(multipart) /documents`, `DELETE /documents/:id`,
  `POST /documents/:id/reprocess`
- **AI:** `POST /chat`, `GET /conversations`, `GET /conversations/:id`,
  `GET|PATCH /settings/ai`
- **Settings:** `GET|PATCH /settings/business`, `POST /settings/widget-key`
- **Team:**
  - `GET /members`
  - `PATCH|DELETE /members/:userId`
  - `GET|POST /invitations`
  - `DELETE /invitations/:id`
  - `POST /invitations/accept`
- **Automation:**
  - `GET|POST /workflows`
  - `PUT|DELETE /workflows/:id`
  - `GET /workflows/runs`
  - `GET /outbound`
- **Audit:** `GET /audit`
- **Public:**
  - `GET /public/widget/:key`
  - `POST /public/chat`
  - `POST /public/leads`
  - `POST /public/enquiries`
  - `GET /public/conversations/:id`
- **Platform admin:**
  - `GET /admin/tenants`, `PATCH /admin/tenants/:id`
  - `GET|POST /admin/plans`
  - `GET /admin/system`
  - `POST /admin/jobs/:id/retry`
  - `GET /admin/enquiries`
  - `GET /admin/audit`
- **Ops:**
  - `GET /health/live`, `GET /health/ready`
  - `GET /metrics`
  - `POST /internal/jobs/run`
  - `GET|POST /webhooks/whatsapp`

## Failure modes
| Failure | Behaviour |
|---|---|
| LLM provider down or slow | Retries, then fallback provider, then an extractive answer with sources (`outcome=degraded`). The widget offers lead capture. |
| Embedding provider down | Uploads queue up; ingestion retries with backoff, then marks the document failed (the user can retry). Chat retrieval falls back to full-text only. |
| Redis down | Rate limiting falls back to per-process memory (a metric is emitted). In production, readiness reports 503. |
| Postgres down | Readiness reports 503 and the load balancer stops routing. Requests fail fast (connect timeout 10s, statement timeout 15s). |
| Worker crash mid-job | The lease expires and the job is reclaimed and retried. Handlers are idempotent. |
| Email or WhatsApp provider error | Transient errors retry (up to 6 attempts with backoff). Permanent errors mark the message failed and log it on the lead timeline. |
| Duplicate job delivery | Idempotency keys on enqueue, step-index checks and outbound status checks. |
| Instance shutdown | Next.js drains requests. The worker stops claiming and drains in-flight jobs (30s). Unfinished jobs are reclaimed. |
