# Production readiness checklist and audit

**Legend:**
- ✅ done and tested
- 🟡 implemented but not verified against a real external service or at scale
- ⬜ not done

## Final audit (2026-11-30)
| # | Area | Status | Evidence / notes |
|---|---|---|---|
| 1 | Codebase review | ✅ | Self-review throughout, plus an independent security review by a sub-agent |
| 2 | Security vulnerabilities | ✅ | 0 Critical/High; 4 Medium and 5 Low fixed or accepted (SECURITY.md); `npm audit`: 0 |
| 3 | Architectural weaknesses | 🟡 | Known items: per-process circuit breakers; no streaming chat; billing not integrated; single WhatsApp number |
| 4 | Indexes and query performance | ✅ / 🟡 | Index strategy in DATABASE_DESIGN.md; laptop benchmarks in PERFORMANCE.md; not yet run on cloud data volumes |
| 5 | Tenant isolation | ✅ | DB, service and HTTP tests (rls-isolation, services, ai-rag, api) |
| 6 | Rate limiting | ✅ | Unit, Redis multi-instance and HTTP 429/Retry-After tests; proxy-header spoofing fixed |
| 7 | Authentication and authorisation | ✅ | Lockout, generic errors, CSRF, role and escalation tests, admin guards |
| 8 | External service failures | ✅ / 🟡 | LLM failure, fallback and degraded mode tested; SMTP real (Mailpit); Redis failure falls back to memory (unit); Resend, Meta and Anthropic not called live |
| 9 | Logging and monitoring | ✅ | JSON logs with correlation IDs, Prometheus metrics, ops dashboard, alert webhook |
| 10 | Backup and recovery | 🟡 | Procedures documented (DISASTER_RECOVERY.md); **no restore drill performed yet** |
| 11 | Critical and high issues fixed | ✅ | None outstanding |

## Go-live checklist
**Infrastructure**
- ⬜ Production Supabase project (ap-south-1) on the Pro plan with PITR; migrations applied.
- ⬜ Redis with TLS. TLS reverse proxy and CDN. Body limit of 12 MB. `TRUST_PROXY_HEADERS` set
  correctly.
- ✅ Docker images (web and worker) build and pass health checks locally.
- ⬜ Image registry and deploy pipeline (a CD job needs your credentials).
- ⬜ Staging environment, then a load test at the target scale.

**Configuration and secrets**
- ⬜ All secrets generated and stored in a secret manager (`openssl rand -hex 32`).
- ⬜ `APP_URL` on https (enables HSTS). Supabase Auth redirect URLs. Email confirmation on.
- ⬜ Real LLM and embedding keys, with spend limits set in the provider consoles.
- ⬜ Email domain verified (SPF, DKIM, DMARC). `EMAIL_FROM` set.
- ⬜ WhatsApp: verified Business, number, approved templates, webhook subscribed.

**Operations**
- ⬜ Prometheus scraping and alerts (OPERATIONS.md); `ALERT_WEBHOOK_URL`.
- ⬜ Nightly off-site `pg_dump` and a storage sync job; first restore drill.
- ⬜ Uptime monitor on `/api/v1/health/ready`.
- ⬜ Grant the platform admin to your own account; remove demo data and accounts.

**Legal and commercial**
- ⬜ Privacy policy and terms reviewed by counsel (DPDP Act), grievance officer named.
- ⬜ Billing (Razorpay) integrated, or a manual invoicing process defined.
- ⬜ Product name trademark check.

## Honest assessment
The software is **feature-complete for a pilot**. Security-critical paths (isolation, auth,
rate limits, uploads, prompt injection) are designed and tested, and it runs end-to-end in
Docker.

It is **not yet proven in production**:
- No real cloud deployment, real-scale load test or restore drill has been performed.
- The Anthropic, Resend and WhatsApp integrations are implemented against their documented
  APIs but haven't been exercised with live credentials.

**Recommendation:** deploy to staging, complete the unchecked items above, then onboard 3–5
pilot customers before general availability.
