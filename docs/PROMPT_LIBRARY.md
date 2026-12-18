# Prompt library

Reusable prompts for working on this codebase with an AI coding assistant (Claude Code, Cursor,
Copilot Chat, Codex or any chat model with the files pasted in). They point the assistant at the
project's own rules in [CLAUDE.md](../CLAUDE.md) and docs, so results stay consistent with how
the system is built.

**How to use them:** copy a prompt, replace the `<angle brackets>`, and paste it into a fresh
session opened at the repository root. If your tool doesn't read CLAUDE.md automatically, start
with prompt 0.

Every prompt asks for the same discipline: understand first, write a failing test, make the
change, verify with real commands, update the docs and report honestly. Keep that part even when
you shorten the rest.

---

## 0. Start a session (load context)

```text
You are working on Sahayak AI, a multi-tenant Next.js 16 + Supabase SaaS in this repository.
Before doing anything, read: CLAUDE.md, AGENTS.md, docs/ARCHITECTURE.md, docs/progress.md
(newest entry first) and docs/DEVELOPMENT_ROADMAP.md.
Then summarise in 10 lines or fewer: what the system does, the current state, and the top 3
pending items. Don't change any files yet.
```

## 1. Implement the next roadmap item

```text
Implement roadmap item <number> from docs/DEVELOPMENT_ROADMAP.md.
1. Read the files it names, plus CLAUDE.md. Tell me your plan in 5 to 10 bullets, including the
   tests you'll add, and wait for my OK if it needs a migration or changes an API.
2. Write the tests first and show me they fail.
3. Implement it following the rules in CLAUDE.md (route() wrapper, Zod validation, withUserTx vs
   withServiceTx, jobs queued in the same transaction).
4. Run: npm run check, npm run test:integration, and npm run build if routes or the proxy
   changed. Paste the summary lines.
5. Update the docs: API reference, schema doc (npm run docs:schema), architecture, the roadmap
   (move the item to Done) and docs/progress.md.
6. Commit with a message explaining why, and how it was verified.
```

## 2. Fix a bug (test first)

```text
Bug: <what happens, where, and how to reproduce it; include error messages and the request id>.
1. Find the root cause. Show me the exact code path, with file and line, and explain why it
   fails. Don't guess: read the code.
2. Write a test that reproduces it (an integration test if SQL or jobs are involved) and show
   that it fails.
3. Fix the cause, not the symptom. Keep the change minimal.
4. Show that the test passes, and run npm run check and npm run test:integration.
5. Look for the same bug pattern elsewhere (search for it) and list any other occurrences.
6. Add an entry to docs/progress.md and commit.
```

## 3. Add an API endpoint

```text
Add <METHOD> /api/v1/<path> that <does what>, for <who: public / signed-in user / tenant member
/ owner or admin / platform admin>.
Follow CLAUDE.md:
- Handler in src/app/api/v1/<path>/route.ts using route({ name, auth, roles, rateLimit }).
- Body schema in src/lib/validation.ts; read it with readJson (never req.json()).
- Logic in a service in src/server/services, using withUserTx so RLS applies.
- Audit-log state changes. Queue any email or WhatsApp message as a job in the same transaction.
Tests: a service integration test (including another tenant's user getting 404 or 403) and an
HTTP test in tests/api/api.test.ts for auth, validation (422) and the happy path.
Then add the endpoint to docs/API_DOCUMENTATION.md.
```

## 4. Change the database (migration)

```text
I need to <change: add a column, table or index> because <reason>.
1. Read docs/DATABASE_DESIGN.md and docs/DATABASE_SCHEMA.md for conventions.
2. Write a NEW migration in supabase/migrations/<YYYYMMDDHHMMSS>_<name>.sql. Never edit an
   existing one. New tables need tenant_id, RLS enabled and policies in the same file.
3. Run npm run db:reset, then npm run docs:schema, and show me the diff of DATABASE_SCHEMA.md.
4. Update the TypeScript types and services, add tests (RLS isolation for new tables in
   tests/integration/rls-isolation.test.ts), and run the integration suite.
5. Note in docs/progress.md whether the migration needs anything special in production, such
   as a backfill, a lock-heavy step or ordering with a deploy.
```

## 5. Security review of a change

```text
Do a security review of <the last N commits / the diff on this branch / files X, Y>.
Check against docs/SECURITY.md and this list:
- Tenant isolation: any withServiceTx query without a tenant_id filter? New tables without RLS?
- Authorisation: the right auth level and roles on each route()? Checks in the service too?
- Input: Zod on every input? Any req.text() or req.json() without a size limit?
- Unauthenticated endpoints: signature or secret checked before doing work? Constant-time
  comparisons?
- Injection: raw SQL (tx.unsafe), HTML (dangerouslySetInnerHTML), redirects without
  sameOriginPath, prompt injection through documents or messages.
- Secrets: anything logged, returned in errors or committed?
For each finding, give the file and line, a concrete exploit scenario, the severity and a fix.
Say clearly when you found nothing in an area; don't invent findings.
```

## 6. Investigate a production problem

```text
Symptom: <what users see, since when, which business, the request id if known>.
Use docs/OPERATIONS.md (runbook) and docs/ARCHITECTURE.md.
1. Ask me for the logs or metrics you need (JSON logs carry requestId and correlationId; jobs
   are in app.jobs). Give me the exact queries or commands to run.
2. Form hypotheses ranked by likelihood, with the evidence that would confirm or rule out each.
3. Once the cause is confirmed, propose the smallest safe mitigation first, then the real fix
   (use prompt 2).
Don't run anything against production yourself.
```

## 7. Add a workflow step type or job

```text
Add a new <workflow step type / background job> that <does what>.
Read src/server/automation and src/server/jobs first, and the "Lead to follow-up automation"
section of docs/ARCHITECTURE.md.
Requirements: idempotent under retries (a job can run twice), side effects committed together
with the step advance, retryable vs permanent errors (PermanentJobError) handled correctly, and
an integration test that runs it through runJobsOnce, including a retry after a transient
failure.
```

## 8. Improve performance

```text
<Page or endpoint> is slow: <numbers, such as p95 latency, and when it happens>.
1. Measure first: reproduce locally with npm run load:test or EXPLAIN ANALYZE on the queries,
   and show me the baseline.
2. Find the bottleneck (a query plan, N+1 queries, a missing index, an external call) with
   evidence.
3. Make one change at a time and re-measure. Keep only changes that measurably help.
4. Record before and after numbers in docs/PERFORMANCE.md.
```

## 9. Update the docs after a change

```text
Check the documentation against the code for <area or the last N commits>:
docs/API_DOCUMENTATION.md (auth, roles and rate limits in each route()), docs/DATABASE_SCHEMA.md
(run npm run docs:schema), docs/ARCHITECTURE.md, docs/ENVIRONMENT.md (against
src/server/config/env.ts), README.md (commands and test counts) and docs/DEVELOPMENT_ROADMAP.md.
List every mismatch you find, fix it, and verify each claim against the code rather than
memory.
```

## 10. End a session (hand-over)

```text
We're stopping for now. Make sure nothing is lost:
1. Run npm run check (and the integration tests if server code changed) and paste the results.
2. Commit finished work in logical commits. For unfinished work, either commit it on a branch
   with a WIP note or describe it exactly in docs/progress.md: what's done, what's left, the
   next step and the files involved.
3. Add today's entry to the top of docs/progress.md (see "How to add an entry").
4. Tell me in 5 lines what changed, what's verified, and what I should do next.
```

## Writing your own prompts

Good prompts for this codebase:
- **Name the files or docs** to read first. The assistant then follows the existing patterns
  instead of inventing new ones.
- **Ask for a test that fails first.** It is the best defence against confident but wrong
  fixes.
- **Ask for the commands' real output.** "Tests pass" without output isn't evidence.
- **Ask it to stop and check with you** before migrations, API changes, deleting code or
  anything touching production.
- **Keep one task per session.** Start a fresh session (prompt 0) for the next task.
