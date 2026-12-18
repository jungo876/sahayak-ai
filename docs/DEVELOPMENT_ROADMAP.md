# Roadmap

## Done (v0.1, overnight build, 2026-11-30)
- Multi-tenant core with RLS, auth flows, roles, invitations and the business switcher.
- CRM: leads, pipeline, customers, timeline and analytics.
- RAG assistant: ingestion pipeline, hybrid retrieval, citations, fallbacks, quotas, website
  widget and lead capture.
- Automation engine: email, WhatsApp templates, waits, status changes and notes. Delivery log.
- Platform admin: operations dashboard, tenants, plans, enquiries and audit.
- Rate limiting, idempotency, observability, Docker, CI, and full test suites.

## Done (v0.2, 2026-11-30)
- Two-way WhatsApp AI bot: inbound webhook, per-business number mapping, AI replies inside the
  24-hour window, lead matching by phone, duplicate-delivery protection.
- Shared inbox with human takeover for WhatsApp and website chats, assignment and alerts.
- Appointments with email and WhatsApp-template reminders.
- CSV import of leads. Hindi website widget. Landing-page product tour with real screens.

## Next (before the first paying customer)
1. **Razorpay subscriptions with GST invoices:** plans, mandates and webhooks. Map
   `past_due` to dunning. Issue a GST-compliant tax invoice (GSTIN, HSN/SAC 998314, CGST+SGST
   or IGST by place of supply) for every payment.
2. **Staging environment** on Supabase (ap-south-1), with real providers and a load test at
   100–1,000 users.
3. **Streaming chat responses** (SSE) for faster perceived replies.
4. **Real-provider verification:** Anthropic, Resend and the Meta WhatsApp Cloud API with a
   test number.
5. **Meta Embedded Signup** so a business connects its own WhatsApp number without copying
   IDs.
6. **Legal review** of the privacy and terms pages, a DPA template and a grievance officer.

## Soon
- **GST quotation from a lead:** a PDF quote with line items and GST that the team can send
  on WhatsApp or email. Deliberately not a full invoicing/accounting tool, since businesses
  already use Tally, Zoho or Vyapar for that.
- Google Calendar sync for appointments; customers booking a slot themselves through the AI.
- WhatsApp media (images, PDFs) in the inbox; today non-text messages show as a label.
- OCR for scanned PDFs and images. Website crawling as a knowledge source.
- A semantic answer cache for frequent questions (cost reduction).
- Hindi and regional languages for the dashboard (the widget already supports Hindi).
- Tenant API keys and outgoing webhooks (Zapier, Make, n8n).

## Later
- A dedicated vector store or partitioning beyond about 10M chunks (see SCALING_STRATEGY.md).
- A white-label reseller tier (agencies managing many businesses).
- SSO (Google Workspace) and 2FA enforcement for admins.
- SOC 2 / ISO 27001 readiness.
