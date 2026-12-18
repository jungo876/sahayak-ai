# Database design

PostgreSQL 17 (Supabase) with `pgvector` 0.8 and `pg_trgm`. All application tables live in the
private schema `app`. Migrations are in `supabase/migrations/` and apply in filename order:

| Migration | Contents |
|---|---|
| `20261130000001_core_schema.sql` | Tables, constraints, indexes, triggers |
| `20261130000002_rls_and_functions.sql` | RLS policies, grants, security-definer functions, reference plans, storage bucket |
| `20261130000003_security_hardening.sql` | Soft-delete guard, `enqueue_job` allow-list, plan-derived quotas, revoked sequence grants |
| `20261130000004_inbox_whatsapp_appointments.sql` | `channel_accounts` (WhatsApp numbers), inbox columns on `conversations` and `messages` (including the `agent` role for staff replies), `appointments`, the `whatsapp` lead source, `ai_settings.widget_language` |
| `20261213000005_message_ordering.sql` | `messages.seq` for a stable message order; `created_at` records the real insert time (`clock_timestamp()`) |

Every table, column, index and function is listed in the generated
[DATABASE_SCHEMA.md](DATABASE_SCHEMA.md) (`npm run docs:schema`). This file explains the design.

## Entity relationships

```mermaid
erDiagram
  plans ||--o{ tenants : "plan_id"
  tenants ||--o{ tenant_members : has
  auth_users ||--o{ tenant_members : "user_id"
  auth_users ||--|| profiles : mirrors
  tenants ||--o{ tenant_invitations : has
  tenants ||--o{ leads : owns
  tenants ||--o{ customers : owns
  leads ||--o| customers : "converted to"
  leads ||--o{ activities : timeline
  customers ||--o{ activities : timeline
  tenants ||--o{ documents : owns
  documents ||--o{ document_chunks : "chunked into"
  tenants ||--|| ai_settings : configures
  tenants ||--o{ conversations : owns
  conversations ||--o{ messages : contains
  conversations }o--o| leads : "captured as"
  tenants ||--o{ workflows : owns
  workflows ||--o{ workflow_runs : runs
  workflow_runs }o--|| leads : "for"
  workflow_runs ||--o{ outbound_messages : sends
  tenants ||--o{ jobs : queues
  tenants ||--o{ ai_usage : meters
  tenants ||--o{ usage_counters : quotas
  tenants ||--o{ audit_logs : audits
```

## Key tables

| Table | Notes |
|---|---|
| `plans` | Commercial plans. `limits` is JSONB (`leads_per_month`, `ai_messages_per_month`, `documents`, `storage_mb`, `members`, `workflows`, `whatsapp_enabled`); `null` means unlimited. |
| `tenants` | `widget_key` is a public, unique identifier with 256 bits of randomness. `settings` is JSONB (profile, `notifyEmails`, `allowedOrigins`). `status` is one of trial, active, past_due, suspended, cancelled. Soft deleted. |
| `tenant_members` | PK `(tenant_id, user_id)`. Role is owner, admin or member. A trigger protects the last owner. |
| `leads` | CRM leads. `status` and `source` use CHECK constraints rather than enums, for easy evolution. Soft deleted. `last_activity_at` is bumped by a trigger on `activities`. |
| `document_chunks` | `embedding vector(1536)` (zero-padded, ADR-007), `embedding_model`, and a generated `fts tsvector` column. |
| `jobs` | The queue. Status is queued, running, succeeded, failed, dead or cancelled. Has `run_at`, `attempts`, `locked_at` (lease) and a unique `idempotency_key`. |
| `workflow_runs` | Unique `(workflow_id, trigger_event_id)`. `steps` is a snapshot taken at start. Tracks `current_step`. |
| `usage_counters` | PK `(tenant_id, period 'YYYY-MM' in IST, metric)`. The hot path for quotas. |
| `ai_usage` | Per-call tokens, cost, latency and success. Never stores prompt text. |
| `audit_logs` | Append-only. `ip_hash`, `request_id` and `metadata` (no secrets or bodies). |
| `idempotency_keys` | `(scope, key)` mapped to a request hash and the stored response, with a 24-hour TTL. |

## Indexing decisions

| Index | Serves | Why |
|---|---|---|
| `leads (tenant_id, created_at desc, id desc) WHERE deleted_at IS NULL` | Lead list and keyset pagination | Row-value comparison `(created_at,id) < (...)` walks the index; no OFFSET scans. A partial index keeps soft-deleted rows out. |
| `leads (tenant_id, status, last_activity_at desc)` partial | Pipeline board, status filters | `row_number() over (partition by status order by last_activity_at)` |
| `leads (tenant_id, lower(email))`, `(tenant_id, phone)` partial | Duplicate detection on public submissions | Equality lookups within 24 hours |
| GIN trigram on `name ‖ email ‖ phone ‖ company` | `ILIKE '%term%'` search | B-trees can't serve infix search. The same expression is used in queries so the planner picks it. |
| `activities (tenant_id, lead_id, created_at desc)` | Lead timeline | |
| `document_chunks USING hnsw (embedding vector_cosine_ops) m=16 ef_construction=64` | Vector search | With `SET LOCAL hnsw.iterative_scan = relaxed_order` and `ef_search=100`, so filtering by `tenant_id` and `embedding_model` doesn't starve results. |
| `document_chunks USING gin (fts)` | Full-text half of hybrid retrieval | |
| `jobs (priority, run_at) WHERE status='queued'` | Claim query | A tiny partial index; `ORDER BY priority, run_at LIMIT n FOR UPDATE SKIP LOCKED`. |
| `jobs (locked_at) WHERE status='running'` | Lease reclaim | |
| `ai_usage (tenant_id, created_at desc)`, `audit_logs (tenant_id, created_at desc)` | Dashboards, retention | |
| `usage_counters` PK | Quota upsert | A single-row `INSERT .. ON CONFLICT DO UPDATE .. WHERE value + n <= limit` is atomic and race-free (tested with 12 concurrent requests against a limit of 5). |

## Transactions and concurrency
- Every request runs in **one transaction**. The data change, activity, outbox job and audit
  row commit atomically.
- Lead updates take `SELECT .. FOR UPDATE` to compute status transitions without races.
- Workflow steps lock the run row (`FOR UPDATE`), then check `current_step = stepIndex` so
  duplicate deliveries are no-ops.
- Chat never holds a transaction during the LLM call, so a slow provider can't exhaust the
  pool.
- **Message order never relies on timestamps alone.** `now()` is the transaction's start time,
  so a customer message and the AI reply written in one transaction used to share a
  `created_at`, and their order was left to chance (the inbox could show the reply above the
  question). Messages now carry an identity column `seq`, `created_at` defaults to
  `clock_timestamp()`, and every message query orders by `(created_at, seq)`. Migration
  `20261213000005_message_ordering.sql`; the bug only appeared on a fresh database, which is
  why it failed in CI and passed locally.
- Connections use postgres.js pooling (`DATABASE_POOL_MAX`), `statement_timeout` (default
  15s), `idle_timeout` and `max_lifetime`. For transaction-mode poolers (Supavisor :6543 or
  PgBouncer), set `DATABASE_PREPARED_STATEMENTS=false`. `SET LOCAL` and `set_config(..., true)`
  are transaction-scoped and work with such poolers.

## Soft deletion and retention
- Soft deleted: `tenants`, `leads`, `customers`, `documents`, `workflows`. Restoring is
  possible in SQL.
- When a document is deleted, its chunks and storage object are removed immediately, so the
  content stops being retrievable. The row stays for the audit trail.
- The hourly maintenance job:
  - deletes conversations older than `CONVERSATION_RETENTION_DAYS`;
  - deletes succeeded jobs after 7 days, and dead or failed jobs after 30;
  - deletes expired idempotency keys, and invitations 30 days after they expire.

## Migration strategy
1. Every change is a new timestamped file. Never edit an applied migration.
2. Prefer **expand, then contract**. Add the nullable column, backfill and deploy code that
   uses it, then enforce or drop the old column in a later migration. This keeps rolling
   deployments safe.
3. Build large indexes with `CREATE INDEX CONCURRENTLY` in a dedicated migration (outside a
   transaction) for big tables.
4. To apply:
   - local: `npm run db:reset`;
   - Supabase project: `supabase db push`;
   - any Postgres: `npm run db:migrate` (records versions in
     `supabase_migrations.schema_migrations`, compatible with the CLI).
5. CI applies all migrations from scratch on every run (`supabase start`).
