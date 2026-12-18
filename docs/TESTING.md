# Testing

| Suite | Command | Needs | Count | Covers |
|---|---|---|---|---|
| Unit | `npm test` | Nothing | 98 | Rate-limit algorithm and stores, retry, backoff and circuit breaker, chunking, prompt-injection sanitising and citations, RRF and tsquery safety, local embeddings, Zod validation (phones, URLs, passwords, workflows), malicious-file detection, templating, webhook HMAC, env validation, CSRF, client IP, body limits, provider response validation, open-redirect, widget tokens |
| Integration | `npm run test:integration` | Local Supabase + Redis | 70 | **RLS tenant isolation and IDOR** at the DB and service level; roles and escalation; quotas under concurrency; pagination and search; dedupe; idempotency; **job queue** (SKIP LOCKED concurrency, retries, dead-lettering, lease recovery); **workflow engine** end-to-end with **real SMTP delivery to Mailpit**; **RAG** (ingestion through real storage, hybrid retrieval, cross-tenant retrieval isolation, injection neutralisation, provider fallback, degraded mode, quotas, visitor ownership) **including a run against real local models (Ollama)**; **Redis rate limiting across two instances**; security hardening |
| API (HTTP) | `npm run test:api` | Running app + worker | 24 | Health and headers, 401/redirects, generic login errors, **account lockout across IPs**, logout, CSRF, idempotent create, 422/413/400, **IDOR over HTTP**, forged tenant cookie, public widget, CORS, honeypot, **429 + Retry-After**, website allow-list, admin and metrics/cron/webhook protection |
| E2E | `npm run test:e2e` | Running app + worker, Playwright | 9 | Marketing and contact form; protected redirects; **full owner journey** (sign up, onboarding, lead, note, status, pipeline, upload, processed, **AI answer citing the document**, widget lead capture, lead visible); workflow from template; admin guard; mobile layout |

## Running everything locally
```bash
npm run db:start && docker start aiba-redis      # once
npm run typecheck && npm run lint && npm test
npm run test:integration
npm run build && npm start &                     # terminal 2
npm run worker &                                 # terminal 3
npm run test:api && npm run test:e2e
```
- Integration tests create and clean up their own users and businesses. They never touch demo
  or real data. They run against whatever `DATABASE_URL` is in `.env.local`, so **never point
  that at production**.
- The Ollama suite runs only when `nomic-embed-text` and `gemma3:1b` are installed (override
  the model with `TEST_OLLAMA_MODEL`). Otherwise it is skipped.
- E2E and API tests send random `X-Forwarded-For` values, so per-IP limits don't collide. This
  requires `TRUST_PROXY_HEADERS=true`, which is local only.

## Latest results
- **2026-12-18:** Unit 98/98, Integration 70/70, API 24/24, E2E 9/9 (see
  [progress.md](progress.md) for exactly what ran on which code).
- 2026-11-30: Unit 86/86, Integration 68/68 (including real Ollama and the WhatsApp/inbox suite), API 24/24, E2E 9/9.
- Stop any running `npm run worker` before the integration suite: a live worker can pick up
  jobs that the tests run themselves.
- Build OK; lint 0; typecheck 0; `npm audit` reports 0 vulnerabilities.

## Bugs the tests caught during development
1. JSONB double-encoding (`JSON.stringify` combined with a `::jsonb` cast in postgres.js) broke
   job payloads, settings and limits.
2. Zod 4 treated optional fields as required.
3. `javascript:` URLs were accepted in the allowed-origins setting.
4. Job `run_at` used the app clock, so clock skew delayed new jobs.
5. A 30-day workflow wait overflowed `::int`.
6. Redis was "down" right after boot (offline queue disabled).
7. The pool was closed by a sibling test suite (teardown ordering).
8. Two buttons had ambiguous accessible names ("Send").
9. The worker image was missing its runtime dependency `tsx`.
10. Answers from small models without `[n]` markers showed no sources. Sources are now
    attributed by content overlap (`inferSources`).
11. Pipeline columns overflowed (found by screenshot review).
12. A WhatsApp message counted twice as unread (once on arrival, once on the AI reply).
13. (2026-12-18 audit) The WhatsApp webhook buffered unlimited bodies before checking their
    size; an endless body hung the request for about 44 s, then gave a 500
    (`tests/unit/webhook-and-proxy-hardening.test.ts`).
14. (2026-12-18 audit) A WhatsApp AI reply was lost when the first send failed transiently,
    because the retry thought it had already been answered (`tests/integration/inbox-whatsapp.test.ts`).

## Known flakiness
The E2E owner journey calls the **real configured LLM**. On the first run after a local model
has been unloaded (Ollama unloads idle models after 5 minutes), the cold load can exceed
timeouts. Playwright retries once. In 5 consecutive local runs, 4 passed first time and all
passed with the retry.

## Not covered yet
- Visual regression testing.
- WhatsApp against the real Meta API (no credentials). Inbound is tested with HMAC-signed
  simulated webhooks (`npm run wa:simulate`) and outbound with a capturing fake.
- Resend against the real API.
- Anthropic against the real API (no key provided). The SDK request is type-checked, but no
  live call has been made.
- Multi-instance load tests on cloud hardware.
- Chaos tests (killing the DB mid-transaction).
