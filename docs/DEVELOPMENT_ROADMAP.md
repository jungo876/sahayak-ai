# Development roadmap

What to build next, in order, and why. Each item has its value, rough effort and what blocks
it, so whoever picks it up (you, a contributor or an AI assistant) can start without asking.
Day-to-day status is in [progress.md](progress.md); production gaps are in
[PRODUCTION_READINESS.md](PRODUCTION_READINESS.md).

**Effort:** S is up to a day, M is 2 to 5 days, L is 1 to 3 weeks (one developer).
**Blocked on you:** needs an account, credentials, a payment or a legal decision that only the
owner can provide.

## How items are prioritised

1. **Revenue and trust first.** Nothing below P0 matters until a business can pay, and until a
   customer's WhatsApp message reliably gets an answer.
2. **Prove what is unproven.** The code is tested locally, but no live provider (Anthropic,
   Resend, Meta) has been called and nothing has run in the cloud. Real traffic will find what
   local tests can't.
3. **Small fixes with a big blast radius beat big features.** Example: replying from the wrong
   WhatsApp number confuses every customer of a multi-number business.
4. **Don't build what businesses already have.** Accounting stays in Tally, Zoho or Vyapar; we
   integrate rather than replace.

## P0: before the first paying customer

| # | Item | Why | Effort | Blocked on you |
|---|---|---|---|---|
| 1 | **Staging environment and live-provider check** | Nothing has run outside a laptop. Deploy web and worker, with Supabase in `ap-south-1`, Redis with TLS and `/internal/jobs/run` on a cron. Then send one real email (Resend), one real WhatsApp message (Meta test number) and one Claude answer. | M | Yes: Supabase, hosting, Resend, Meta and Anthropic accounts |
| 2 | **Backups and a restore drill** | A pilot business's leads are its livelihood. Nightly `pg_dump` off-site, a storage sync, then actually restore into a scratch project and time it ([DISASTER_RECOVERY.md](DISASTER_RECOVERY.md)). | S | After #1 |
| 3 | **Billing: manual first, Razorpay next** | For 3 to 5 pilots, a manual GST invoice each month is enough and avoids weeks of work. Build Razorpay subscriptions (mandates, webhooks, `past_due` to dunning, GST invoice with HSN/SAC 998314, CGST+SGST or IGST) once pilots convert. | S manual / L Razorpay | Yes: Razorpay account, GSTIN |
| 4 | **Legal pages and DPDP** | The privacy and terms pages are templates. They need counsel review, a named grievance officer and a DPA template for business customers. | Not engineering | Yes |
| 5 | **Load test on staging** | `npm run load:test` against staging at 100 to 1,000 users ([PERFORMANCE.md](PERFORMANCE.md)). Laptop numbers don't transfer. | S | After #1 |

## P1: product quality for pilots

| # | Item | Why | Effort | Blocked on you |
|---|---|---|---|---|
| 6 | **Reply from the number the customer wrote to** | `loadConversation` in `src/server/jobs/whatsapp-jobs.ts` picks the business's *first* active WhatsApp number. Store the receiving `phone_number_id` (or `channel_account_id`) on the conversation (a new migration), set it in `handleInboundMessage`, and send from it. Add an integration test with two numbers. | S | No |
| 7 | **Faster perceived chat replies (streaming)** | Today the whole answer arrives at once. **Constraint:** the grounding check (ARCHITECTURE.md, chat step 3) replaces invented answers only when *nothing was retrieved*, and retrieval finishes before generation starts. So: **stream when sources were retrieved; buffer when none were**, because that is the only case the check can rewrite. Send a final SSE event with the validated text and citations to replace the streamed draft. Keep the JSON endpoint for WhatsApp and old widgets. A cheaper interim step is a typing indicator. | M | No (decision: accept that a streamed draft can differ slightly from the final validated text) |
| 8 | **Meta Embedded Signup** | Businesses currently paste IDs from Meta's console. Embedded Signup connects a number in a few clicks. | M | Yes: Meta app review |
| 9 | **WhatsApp media in the inbox** | Images, PDFs and voice notes show only as a label today. Download them through the Graph API into storage, show them in the inbox, and optionally pass images to the model. | M | No |
| 10 | **GST quotation PDF from a lead** | A quote with line items and GST that staff can send on WhatsApp or email. Deliberately not invoicing or accounting. | M | No |
| 11 | **Google Calendar sync and self-booking** | Appointments exist; customers booking a free slot through the AI is a strong demo. | M | Yes: Google OAuth app |

## P2: engineering health

| # | Item | Why | Effort |
|---|---|---|---|
| 12 | **CI check that the schema doc is current** | `docs/DATABASE_SCHEMA.md` is generated. Add the step below to the `integration` job in `.github/workflows/ci.yml`, after "Export Supabase keys", so a migration without a regenerated doc fails CI. It wasn't added on 2026-12-18 because it couldn't be run in GitHub Actions from that session; push it on a branch and confirm it passes first. | S |
| 13 | **Shared circuit-breaker state** | Breakers are per process, so each replica rediscovers a provider outage. Keep the state in Redis. | S |
| 14 | **CSP without `'unsafe-inline'` scripts** | ADR-011 accepted inline scripts. Next.js supports nonces through the proxy; adopt them and tighten `script-src`. | M |
| 15 | **Tenant API keys and outgoing webhooks** | Lets businesses connect Zapier, Make or n8n. Hash keys like invitation tokens and sign webhooks with HMAC. | M |
| 16 | **Semantic answer cache** | Frequent questions ("timings?", "fees?") hit the LLM every time. Cache per tenant by query embedding, and invalidate when documents change. | M |
| 17 | **Dashboard in Hindi and regional languages** | The widget already supports Hindi. | M |

The step for item 12:

```yaml
      - name: Schema reference is up to date
        run: |
          node --import tsx scripts/schema-doc.ts
          git diff --exit-code -- docs/DATABASE_SCHEMA.md || { echo "Run npm run docs:schema and commit docs/DATABASE_SCHEMA.md"; exit 1; }
```

## Later

- OCR for scanned PDFs and images; website crawling as a knowledge source.
- A dedicated vector store or partitioning beyond about 10M chunks ([SCALING_STRATEGY.md](SCALING_STRATEGY.md)).
- A white-label reseller tier for agencies managing many businesses.
- SSO (Google Workspace) and enforced 2FA for admins.
- SOC 2 / ISO 27001 readiness.

## Known issues and accepted risks

| Issue | Status |
|---|---|
| WhatsApp replies are sent from the business's first connected number | Open, item 6 |
| WhatsApp replies are at-least-once: if the database update after a successful send fails, a retry sends the reply again | Accepted. A duplicate is better than silence. |
| Circuit breakers are per process | Open, item 13 |
| CSP allows inline scripts | Accepted (ADR-011), item 14 |
| A non-browser client can forge `Referer` to get a widget token | Accepted. Bounded by rate limits and quotas ([SECURITY.md](SECURITY.md)). |
| Members can read colleagues' dashboard test chats | Accepted by design (SECURITY.md, L4) |

## Done

**v0.2.1 (2026-12-18, audit session).** Details are in [progress.md](progress.md).
- The WhatsApp webhook streams its body with a 512 KB cap and checks the verify token in
  constant time. The page proxy sanitises `x-request-id`.
- Fixed: WhatsApp AI replies were lost when the first send failed transiently.
- Added an API reference, a generated schema reference (`npm run docs:schema`), the WhatsApp
  flow in ARCHITECTURE.md, CLAUDE.md and a prompt library.

**v0.2 (2026-11-30).**
- Two-way WhatsApp AI bot: inbound webhook, per-business number mapping, AI replies inside the
  24-hour window, lead matching by phone and duplicate-delivery protection.
- Shared inbox with human takeover for WhatsApp and website chats, assignment and alerts.
- Appointments with email and WhatsApp-template reminders.
- CSV import of leads, a Hindi website widget and a landing-page product tour with real screens.

**v0.1 (2026-11-30).**
- Multi-tenant core with RLS, auth flows, roles, invitations and the business switcher.
- CRM: leads, pipeline, customers, timeline and analytics.
- RAG assistant: ingestion pipeline, hybrid retrieval, citations, fallbacks, quotas, website
  widget and lead capture.
- Automation engine: email, WhatsApp templates, waits, status changes and notes, with a delivery
  log.
- Platform admin: operations dashboard, tenants, plans, enquiries and audit.
- Rate limiting, idempotency, observability, Docker, CI and full test suites.
