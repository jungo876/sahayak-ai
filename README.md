# Sahayak AI — AI Business Automation Platform

![CI](https://github.com/jungo876/sahayak-ai/actions/workflows/ci.yml/badge.svg)
![tests](https://img.shields.io/badge/tests-192-3ecf8e)
![license](https://img.shields.io/badge/license-MIT-lightgrey)

**An AI front office for Indian small businesses.** It answers customers on the website and WhatsApp
from the business's own documents, hands the chat to a person when needed, and turns every
conversation into a tracked lead.

**[Watch the 86-second walkthrough](https://sahayak-ai-six.vercel.app)**, recorded from the real app
running locally with fictional data ([how it was recorded](demo/record.mjs)).

![Shared inbox: the AI answers a WhatsApp customer, and a team member can take over](public/product/inbox.png)

| Owner dashboard | Sales pipeline (drag and drop) |
|---|---|
| ![Dashboard](public/product/dashboard.png) | ![Pipeline](public/product/pipeline.png) |

*Screenshots use the fictional demo data from `npm run seed:demo`.*

## What it is

A multi-tenant SaaS for small and medium businesses in India: an **AI chatbot trained on the
business's own documents (RAG)** that answers on the **website and on WhatsApp**, a **shared team
inbox** with human takeover, **lead capture and CRM**, **appointments with reminders**,
**follow-up automation by email and WhatsApp**, analytics, and a **platform admin panel** for the
operator who sells it.

The product name is white-label (`NEXT_PUBLIC_APP_NAME`).

| | |
|---|---|
| **Stack** | Next.js 16 (App Router) · TypeScript · Tailwind CSS 4 · Supabase (Postgres 17 + pgvector, Auth, Storage) · Redis · postgres.js · Zod |
| **AI** | Anthropic Claude (official SDK) or any OpenAI-compatible API (OpenAI, Groq, OpenRouter, Gemini, **local Ollama — free**) |
| **Jobs** | Postgres queue (`FOR UPDATE SKIP LOCKED`) + separate worker process |
| **Tests** | 90 unit · 69 integration (real DB/Redis/SMTP/storage) · 24 HTTP API · 9 Playwright E2E |

> **Status:** the codebase is production-oriented and fully tested locally. It has **not** been
> deployed to a public environment or load-tested at production scale.
> [docs/PRODUCTION_READINESS.md](docs/PRODUCTION_READINESS.md) gives an honest assessment.

### Engineering highlights

- **Tenant isolation in the database:** every table has Postgres Row Level Security, so a bug in
  application code still can't leak one business's data to another.
- **Hybrid RAG:** pgvector similarity and Postgres full-text search, merged with reciprocal rank
  fusion. Answers carry validated citations, and retrieved documents are treated as data, not
  instructions, to defend against prompt injection.
- **A grounding check in code, not only in the prompt:** when no document matches, only small talk, a
  handoff or a fact from the owner's own instructions is sent. Anything else, such as a made-up price,
  is replaced with an offer to take the customer's details. When a document does match, the wording
  still depends on the model, and a small local one can stretch it, so replies link to their source.
- **A job queue without a broker:** a Postgres queue (`FOR UPDATE SKIP LOCKED`) with retries,
  backoff and exactly-once workflow steps, run by a separate worker process.
- **Provider-agnostic AI:** Claude, any OpenAI-compatible API, or free local Ollama, with fallback
  between providers and an extractive answer when all of them are down.
- **Tested against real services:** integration tests run on a real Postgres, Redis, SMTP and
  storage, not mocks.

## Features

- **Public website:** landing page, pricing in ₹ (from the database), contact form, privacy and terms
  templates, SEO metadata, sitemap and robots.txt.
- **Authentication:** Supabase Auth with email and password, signed in server-side so it can be
  rate-limited. Includes password reset, email confirmation support and brute-force lockout.
- **Multi-tenancy:** businesses (tenants) with owner, admin and member roles. Invitations are
  emailed, and you can switch between businesses. Every table has database-level Row Level
  Security.
- **CRM:**
  - Leads with cursor pagination, search, filters, assignment, tags and deal values.
  - Activity timeline, Kanban pipeline with drag-and-drop, and customers with GST details.
  - Analytics: trends, sources, pipeline value and conversion.
- **AI assistant (RAG):**
  - Upload PDF, DOCX, TXT, MD or CSV. Files are validated, scanned and processed in the
    background.
  - Hybrid retrieval (pgvector plus full-text, fused with reciprocal rank fusion).
  - Cited answers, prompt-injection defences and configurable instructions.
  - Provider fallback, plus an extractive fallback when every provider is down.
  - Quotas and usage/cost tracking.
- **WhatsApp AI bot (two-way):** customers message the business's WhatsApp number. The AI
  replies from the knowledge base within Meta's 24-hour service window. Each sender becomes a
  lead (matched by phone), and duplicate webhook deliveries are ignored. When the AI can't
  answer, or the plan's AI quota is used up, the chat is flagged and the team is emailed.
- **Shared inbox:** WhatsApp and website conversations in one place, with filters (needs reply,
  unread, mine), assignment, close/reopen, and **take over / hand back to AI**. Team replies go
  out on WhatsApp or appear live in the website widget.
- **Appointments:** book from a lead, reschedule, cancel, mark done. Reminders go out 24 hours
  before by email and an approved WhatsApp template.
- **CSV import of leads:** column aliases (Name, Mobile, Email...), validation, duplicate
  detection, plan limits, up to 5,000 rows.
- **Hindi widget:** the website chat interface can be shown in Hindi; the AI replies in the
  customer's language.
- **Website widget:** one-line embed (`embed.js`) that runs in a sandboxed iframe. Includes lead
  capture, a website allow-list (signed embed tokens) and a bring-your-own HTML form endpoint.
- **Automation:**
  - Workflows triggered by new leads or status changes.
  - Steps: wait, email, WhatsApp template, change status and add note.
  - Exactly-once step execution, retries with backoff, a delivery log, and sequences that stop
    automatically when a lead is won or lost.
- **Platform admin:**
  - An operations dashboard covering jobs, AI usage and cost, failures (with retry) and
    instance metrics.
  - Manage businesses, plan, status and subscription plans.
  - View sales enquiries and the audit log.
- **Operations:**
  - Health, readiness and Prometheus metrics endpoints.
  - Structured JSON logs with request and correlation IDs, and an alert webhook.
  - Distributed rate limiting, idempotency keys and graceful shutdown.
  - Docker, Docker Compose, and GitHub Actions CI.

## Quick start (local, free)

Prerequisites:

- Node 22+
- Docker Desktop
- *Optional:* [Ollama](https://ollama.com) for free local AI:
  `ollama pull gemma3:1b && ollama pull nomic-embed-text`

```bash
npm install
npm run db:start                # local Supabase (Postgres+pgvector, Auth, Storage, Mailpit); applies migrations
docker run -d --name aiba-redis -p 6379:6379 redis:7-alpine
cp .env.example .env.local      # then paste the anon + service keys printed by db:start
npm run seed:demo               # demo business, users and leads (fictional data)
npm run dev                     # http://localhost:3000
npm run worker                  # in a second terminal: processes documents, workflows, emails
```

Demo logins (password `DemoPassw0rd!`):

| User | Role |
|---|---|
| `owner@demo.local` | Business owner |
| `staff@demo.local` | Team member |
| `admin@demo.local` | Platform admin (`/admin`) |

Emails sent locally appear in Mailpit at http://127.0.0.1:54324.

## Commands

| Command | Purpose |
|---|---|
| `npm run dev` / `build` / `start` | Next.js app |
| `npm run worker` | Background worker (dev, reads `.env.local`) |
| `npm run typecheck` · `lint` · `test` | Static checks and unit tests |
| `npm run test:integration` | Integration tests (needs local Supabase + Redis) |
| `npm run test:api` · `test:e2e` | HTTP and browser tests (need a running app + worker) |
| `npm run db:reset` · `db:migrate` | Reset the local DB, or apply migrations to `DATABASE_URL` |
| `npm run seed:demo` · `admin:grant -- you@x.com` | Demo data and platform-admin grant |
| `npm run load:test` | autocannon load test |

## Documentation

| Topic | File |
|---|---|
| Architecture, diagrams, module map | [ARCHITECTURE.md](docs/ARCHITECTURE.md), [SYSTEM_DESIGN.md](docs/SYSTEM_DESIGN.md) |
| Decisions (ADRs) and assumptions | [ARCHITECTURE_DECISIONS.md](docs/ARCHITECTURE_DECISIONS.md), [ASSUMPTIONS.md](docs/ASSUMPTIONS.md) |
| Database, RLS, indexes | [DATABASE_DESIGN.md](docs/DATABASE_DESIGN.md) |
| Security and threat model | [SECURITY.md](docs/SECURITY.md) |
| Configuration (every env var) | [ENVIRONMENT.md](docs/ENVIRONMENT.md), [.env.example](.env.example) |
| Deployment, backups, DR | [DEPLOYMENT.md](docs/DEPLOYMENT.md), [DISASTER_RECOVERY.md](docs/DISASTER_RECOVERY.md) |
| Performance and scaling | [PERFORMANCE.md](docs/PERFORMANCE.md), [SCALING_STRATEGY.md](docs/SCALING_STRATEGY.md) |
| Operations runbook | [OPERATIONS.md](docs/OPERATIONS.md) |
| Testing | [TESTING.md](docs/TESTING.md) |
| Onboarding a business | [CLIENT_ONBOARDING.md](docs/CLIENT_ONBOARDING.md) |
| Status and plans | [ROADMAP.md](docs/ROADMAP.md), [PRODUCTION_READINESS.md](docs/PRODUCTION_READINESS.md) |

## License

[MIT](LICENSE)
