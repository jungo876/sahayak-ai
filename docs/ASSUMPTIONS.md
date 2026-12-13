# Assumptions

These were made during the overnight build, without the owner available. Each is
configurable or easy to change.

1. **Product name:** "Sahayak AI" ("helper" in Hindi), white-label via `NEXT_PUBLIC_APP_NAME`.
   *Check trademark availability before marketing it.*
2. **Market:** Indian SMBs. Defaults to INR pricing, the Asia/Kolkata timezone for quotas and
   charts, `en-IN` formatting, Indian mobile number normalisation (+91), GSTIN on customers,
   and DPDP-aware privacy defaults.
3. **Pricing** (editable in `/admin/plans`), all with a 14-day trial:

   | Plan | Price per month | Leads | AI replies | Documents | Members | Workflows | WhatsApp |
   |---|---|---|---|---|---|---|---|
   | Starter | ₹1,999 | 500 | 1,000 | 20 | 2 | 3 | No |
   | Growth | ₹4,999 | 3,000 | 6,000 | 100 | 5 | 15 | Yes |
   | Pro | ₹9,999 | 15,000 | 25,000 | 500 | 20 | 50 | Yes |
   | Enterprise | Custom | Unlimited | Unlimited | Unlimited | Unlimited | Unlimited | Yes |
4. **Billing:** online payments (Razorpay) are **not** integrated. Platform admins change
   plans manually, and the UI says so.
5. **Roles:** owner and admin manage settings, documents, workflows and the team. Members work
   with leads, customers and the assistant. Platform admins (the operator) can see tenants,
   plans and audit logs, but **not** tenants' leads or chats (privacy by default).
6. **WhatsApp:** a single platform-level WhatsApp Business number (`WHATSAPP_PHONE_NUMBER_ID`)
   sends approved templates for every tenant. Per-tenant numbers (Meta Embedded Signup) are on
   the roadmap. Inbound WhatsApp messages are acknowledged but not routed to tenants yet.
7. **Follow-up consent:** transactional follow-ups to people who enquired are allowed.
   `consent_marketing` is captured for future marketing campaigns. *Confirm with counsel for
   your use cases, including TRAI and WhatsApp policy.*
8. **AI defaults:**
   - Local development uses Ollama (`gemma3:1b` and `nomic-embed-text`, both free).
   - For production, the recommendation is Claude via `LLM_PROVIDER=anthropic` (default model
     `claude-opus-5-5`, low effort for chat Q&A) or any OpenAI-compatible provider.
   - Embedding defaults are 768-dimensional for Ollama and 1536 for OpenAI.
9. **Answers:** grounded in documents by default ("handoff" mode). Tenants can switch to
   "general" mode, which gives labelled general guidance.
10. **Supported uploads:** PDF (text-based), DOCX, TXT, MD and CSV, up to 10 MB. Scanned PDFs
    (OCR) and images are not supported.
11. **Retention:** chats are kept for 180 days, completed jobs for 7 days, and failed jobs for
    30 days.
12. **Dashboard test chats** are visible to the whole team (shared test history).
13. **Email confirmation** is off locally (Supabase CLI default) and should be **on** in
    production. The code handles both.
14. **Legal pages** (privacy, terms) are templates marked for legal review.
15. **Demo data** (`npm run seed:demo`) is fictional and only for local or demo environments.
    The script refuses to run in production.
