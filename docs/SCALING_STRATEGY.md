# Scaling strategy

None of the scales below have been load-tested. They are capacity estimates based on the
design, and they need to be confirmed on staging (see PERFORMANCE.md).

## Building blocks
- **Stateless web tier.** Sessions live in cookies and state in Postgres and Redis, so you
  scale by adding replicas behind a load balancer.
- **Worker tier.** Workers claim jobs with `SKIP LOCKED`, so any number of replicas can run.
  Size them by queue depth (`jobs_ready_idx`) and job latency (`job_duration_seconds`).
- **Postgres** is the system of record and the main scaling constraint. Use connection
  pooling: Supavisor, or PgBouncer when self-hosting.
- **Redis** handles rate limiting only (ephemeral). A small instance is enough.
- **Object storage** holds documents. Static assets can sit behind a CDN.

## 100 concurrent users
- **Setup:** 2 web replicas (for availability), 1 worker, and a Supabase Small or Medium
  instance.
- **Pool:** `DATABASE_POOL_MAX=10` per process gives about 30 connections.
- **Expected bottleneck:** none on the platform side. Chat throughput is bounded by the LLM
  provider's rate limits.

## 1,000 concurrent users
- **Web and workers:** 4–6 web replicas (2 vCPU each) and 2–3 workers.
- **Database:** use the transaction-mode pooler and lower `DATABASE_POOL_MAX` per process. A
  4 vCPU, 8 GB database.
- **Session checks:** use asymmetric JWT signing keys, so they don't hit the Auth server.
- **Caching:**
  - Put marketing pages and `/_next/static` behind a CDN.
  - Add a short-TTL membership cache and move the widget-config cache to Redis.
- **AI:** fan out across a primary and a fallback provider, and request higher provider rate
  limits. Per-tenant hourly caps protect the shared budget.

## 10,000 registered businesses
- **Data volume:** assume about 2,000 leads, 50 documents and 2,000 chunks per business. That
  is about 20M leads and 20M vectors. 20M × 1536 floats × 4 bytes ≈ **120 GB of vectors**, too
  much for one HNSW index in RAM on a mid-size instance. Options:
  1. **Use smaller embeddings.** For example, `text-embedding-3-small` at 512 dimensions or
     Matryoshka truncation, which roughly cuts storage by 3×.
  2. **Use halfvec (pgvector).** It halves memory with minimal recall loss.
  3. **Partition `document_chunks`** by hash of `tenant_id` (16–64 partitions), so each
     partition's HNSW index is smaller. Queries always include `tenant_id`.
  4. **Move vectors to a dedicated vector database** (Qdrant or Pinecone, with tenant
     namespaces). Keep Postgres as the source of truth and dual-write from the ingestion job.
- **Partitioning other large tables:** partition `activities`, `messages`, `ai_usage` and
  `audit_logs` by month (range on `created_at`). Retention then becomes dropping old
  partitions.
- **Read replicas:** route analytics and admin dashboards to a replica. Writes, and anything
  that reads its own writes, stay on the primary.
- **Job queue:** at roughly 1,000 jobs per second, move high-volume job types (notifications)
  to a dedicated broker (SQS, Redis Streams), keeping the transactional outbox table as the
  enqueue point.

## Large document ingestion
- Ingestion is already asynchronous and parallelised by worker count.
- Per-plan document and storage quotas limit the blast radius.
- **For bulk imports:**
  - Use a dedicated worker pool via the `types` filter in `claimJobs`.
  - Use lower priority (`priority` column) so bulk jobs don't delay chat-adjacent work.
  - Respect the embedding provider's rate limits (circuit breaker and backoff are in place).
- Very large PDFs (more than 5,000 chunks) are rejected. You could raise the limit with
  streaming extraction.

## High chatbot volume
- Chat requests are I/O-bound (waiting on the LLM). Node handles many concurrent waits per
  process, and no DB connection is held during generation.
- **Cost and abuse controls:** per-IP, per-tenant, per-user and monthly quotas.
- **Caching:**
  - Prompt caching is available with Anthropic (stable system prompt prefix).
  - A semantic answer cache for frequent FAQs, keyed by tenant and normalised question, would
    cut cost further. Not implemented.
- **Streaming responses** (SSE) would improve perceived latency. Planned.

## What to watch
| Signal | Source | Action threshold (suggested) |
|---|---|---|
| p95 latency per route | `http_request_duration_seconds` | > 1 s for CRUD routes |
| 5xx rate | `http_requests_total{status=~"5.."}` | > 1% for 5 min |
| DB connections | `pg_stat_activity` | > 80% of the pool limit |
| Queue depth / oldest queued job | `app.jobs`, admin Operations page | Oldest > 5 min |
| Dead jobs | Operations page, `jobs_processed_total{outcome="dead"}` | Any |
| Circuit breaker open | `circuit_breaker_open` | Any for > 1 min |
| Rate-limit store errors | `rate_limit_store_errors_total` | Any (Redis issue) |
| AI cost per tenant | `ai_usage` | Over plan budget |
