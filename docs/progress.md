# Progress

The newest entry is first. Each entry records what changed, how it was verified and what is left.
The prioritised backlog is in [DEVELOPMENT_ROADMAP.md](DEVELOPMENT_ROADMAP.md).

## Current state (2026-12-18)

- **Branch:** `main`. Commits from this session are local until the owner pushes them.
- **Tests, run on 2026-12-18 against the local stack** (Supabase, Redis, Ollama):

  | Suite | Command | Result |
  |---|---|---|
  | Unit | `npm test` | 98 passed |
  | Integration | `npm run test:integration` | 70 passed |
  | HTTP API | `npm run test:api` | 24 passed |
  | Browser E2E | `npm run test:e2e` | 9 passed |

  All four suites ran on the final code of this session, together with typecheck, lint, the
  production build and `npm audit --omit=dev --audit-level=high` (0 vulnerabilities).
- **Not verified anywhere yet:** live Anthropic, Resend and Meta WhatsApp calls; any cloud
  deployment; a restore drill. These are roadmap P0 items 1 and 2.

## 2026-12-18: audit, fixes and documentation

An audit of the whole codebase: architecture, all 81 HTTP handlers, the WhatsApp flow,
authentication, uploads, redirects, raw SQL and the job queue. The code was already in good
shape: tenant isolation, authorisation, CSRF, redirects and uploads were sound and tested. Three
real defects were found and fixed, each with a test that fails on the old code.

### Fixed

| Commit | Problem | Impact |
|---|---|---|
| `3389886` | The WhatsApp webhook read its whole body before checking the 512 KB limit (`req.text()`). | The endpoint needs no login until the signature is checked. An endless chunked body buffered for about 44 seconds, then crashed the request with a 500. It is now streamed with a hard cap and rejected with 413. |
| `3389886` | The webhook's verify token was compared with `===`. | Timing side channel (low risk). Now constant time. |
| `3389886` | The page proxy echoed any client `x-request-id`. | Text injection into logs and headers on page requests. It now uses the same rule as the API routes. |
| `c2ce7f7` | A WhatsApp AI reply was stored before being sent. If the send failed transiently, the retry saw the stored reply and gave up. | **The customer never got an answer**, and the team wasn't alerted. On retry, the stored reply is now resent without a second AI call. |

### Added

- [API_DOCUMENTATION.md](API_DOCUMENTATION.md): conventions (auth, CSRF, errors, rate limits,
  idempotency, pagination), every endpoint with its auth, roles and limits taken from the code,
  and full details for the public, webhook, cron and metrics endpoints.
- [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md), generated from the live database by
  `npm run docs:schema` (`scripts/schema-doc.ts`): 25 tables, 295 columns, 53 indexes and 15
  functions. It found 4 tables missing from the older DATABASE_DESIGN.md.
- [ARCHITECTURE.md](ARCHITECTURE.md): the inbound WhatsApp and shared inbox flow, and the
  grounding step of the chat pipeline.
- [DEVELOPMENT_ROADMAP.md](DEVELOPMENT_ROADMAP.md), which replaces ROADMAP.md: prioritised P0
  to P2 with value, effort and blockers, plus known issues.
- [CLAUDE.md](../CLAUDE.md), with rules and the definition of done for AI assistants, and
  [PROMPT_LIBRARY.md](PROMPT_LIBRARY.md), reusable prompts for future work.

### Found, not fixed (in the roadmap)

- WhatsApp replies go out from the business's first connected number, not the one the customer
  wrote to (roadmap item 6, small).
- Streaming chat conflicts with the grounding check. A safe design is in roadmap item 7; it
  needs the owner's decision.
- A CI check that keeps the schema doc current is written but not enabled, because it couldn't
  be run in GitHub Actions from this session (roadmap item 12).

### Left uncommitted

Nothing. All work from this session is in commits.

## 2026-11-30: v0.1 and v0.2

The initial build: multi-tenant core, CRM, RAG assistant, automation, admin panel and widget
(v0.1), then the two-way WhatsApp bot, shared inbox, appointments, CSV import and Hindi widget
(v0.2). See the Done section of [DEVELOPMENT_ROADMAP.md](DEVELOPMENT_ROADMAP.md),
[TESTING.md](TESTING.md) for the bugs its tests caught, and
[PRODUCTION_READINESS.md](PRODUCTION_READINESS.md) for the audit at the time.

## How to add an entry

At the end of a working session, add a dated section at the top with what changed (with commit
hashes), how it was verified (commands and results, exactly as run), what was found but not
fixed, and anything left uncommitted. Update "Current state" if the test counts changed.
