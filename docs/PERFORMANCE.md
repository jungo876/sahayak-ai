# Performance

## Measured results (local, honest scope)

**Environment:** a Windows 11 laptop with 12 logical CPUs and 8 GB RAM. All services ran in
Docker on the same machine: Postgres, GoTrue, Storage, Redis, Mailpit, Ollama and a single
`next start` process. Tool: `npm run load:test` (autocannon), 25 connections, 10s per
scenario, 2026-11-30.

| Scenario | req/s | p50 | p90 | p99 | Notes |
|---|---|---|---|---|---|
| `GET /api/v1/health/live` | 430 | 49 ms | 69 ms | 361 ms | Framework overhead |
| `GET /api/v1/health/ready` | 439 | 55 ms | 68 ms | 96 ms | DB `select 1` plus Redis ping |
| `GET /` landing (dynamic SSR, before) | 51 | 469 ms | 515 ms | 696 ms | Rendered on every request |
| `GET /` landing (**ISR, after**) | **215** | **112 ms** | 162 ms | 275 ms | Prerendered, revalidated every 5 min |
| `GET /api/v1/public/widget/:key` | 427 | 56 ms | 67 ms | 94 ms | Cached tenant lookup plus a Redis rate limit; 1,274 requests correctly got 429 |
| `GET /api/v1/leads?limit=25` (authenticated) | 115 | 204 ms | 265 ms | 340 ms | See below; 854 requests correctly got 429 at 300/min per user |

**Not measured:** cloud hardware, multiple instances, 100 or 1,000 concurrent users, or LLM
throughput. Those numbers must come from a staging load test. Laptop results under Docker
Desktop understate a Linux server considerably.

## Bottlenecks found and actions taken

1. **Marketing SSR (fixed).** It was rendered per request. ISR made it 4.2× faster, and it
   can be cached by a CDN.
2. **Session verification on authenticated requests (the largest cost).** The local Supabase
   CLI issues legacy HS256 tokens, for which `getClaims()` calls the Auth server on every
   request. New Supabase cloud projects use **asymmetric signing keys**, so verification
   becomes local through JWKS with no network round trip. *Expected:* a large drop in
   authenticated p50. *Verify on staging.*
3. **Two transactions per authenticated request** (membership lookup, then the query). This
   is acceptable; a short-TTL membership cache could save about 1 ms or more per request.
   Not done yet.
4. **Chat latency is dominated by the LLM.** With `gemma3:1b` on a local GPU, a warm answer
   takes about 0.5 s. A cold model load took about 90 s, which the timeout, retry and
   extractive fallback handled. Hosted models are typically 1–4 s. The design never holds a
   DB connection during the LLM call.
5. **Ingestion** is CPU and embedding-API bound, and runs only in the worker. Embeddings are
   batched 32 per request. Scale the workers horizontally.

## Query design for scale
- Keyset pagination everywhere lists grow without bound (leads, customers); no OFFSET.
- Partial indexes exclude soft-deleted rows, so hot indexes stay small.
- Trigram GIN for infix search. With very large tenants (over 1M leads), switch to a dedicated
  search index.
- Analytics run 6 indexed aggregate queries over 30 days per page view. For tenants with
  hundreds of thousands of leads, add a nightly rollup table (`daily_lead_stats`) and read
  from it.
- Vector search: HNSW with `ef_search=100` and iterative scan. Expected under 50 ms for
  around 1M chunks on a 4 vCPU database. *Not measured here.*
- The job claim uses a partial index on queued rows, so its cost doesn't grow with history.
  Old jobs are purged hourly.

## Checking slow queries in production
```sql
-- Supabase: enable pg_stat_statements (on by default)
select calls, round(mean_exec_time::numeric, 1) as mean_ms, round(total_exec_time::numeric) as total_ms, query
from pg_stat_statements order by total_exec_time desc limit 20;

-- Explain a hot query with real parameters
explain (analyze, buffers) select ... ;
```
Watch the `http_request_duration_seconds` histogram by `route` (Prometheus) to find which
endpoints regress.

## Load testing on staging
```bash
BASE_URL=https://staging.yourbrand.in LOAD_CONNECTIONS=100 LOAD_SECONDS=60 \
LOAD_EMAIL=loadtest-owner@yourbrand.in LOAD_PASSWORD=... npm run load:test
```
- Set `RATE_LIMIT_OVERRIDES` on staging if you want to measure raw capacity rather than limits.
- Use a dedicated load-test tenant, and never run this against production.
