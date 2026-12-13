# Operations runbook

## Observability surfaces
| Surface | Where | Contents |
|---|---|---|
| Structured logs | stdout (JSON, pino) | `level`, `service` (web or worker), `env`, `requestId`, `correlationId`, `tenantId`, `userId`, `jobId`, `route`, `status`, `durationMs`. Secrets are redacted; no prompt or document text. |
| Metrics | `GET /api/v1/metrics` (web), `:9464/metrics` (worker), both bearer-protected with `METRICS_TOKEN` | `http_requests_total{route,status}`, `http_request_duration_seconds`, `rate_limit_exceeded_total{policy}`, `rate_limit_store_errors_total`, `ai_requests_total{provider,kind,outcome}`, `ai_tokens_total`, `ai_request_duration_seconds`, `circuit_breaker_open{breaker}`, `jobs_processed_total{type,outcome}`, `job_duration_seconds`, `db_errors_total`, plus Node defaults |
| Ops dashboard | `/admin` (platform admins) | Queue by status and type, failed and dead jobs with **Retry**, AI calls, tokens, cost and p95 per model (24h), provider circuit state, DB size, Redis status, instance counters |
| Tenant dashboards | `/dashboard/settings?tab=ai`, `/dashboard/automations` | AI usage and outcomes per business, workflow runs, message delivery log |
| Audit log | `/admin/audit`, `/dashboard/activity` | Who did what, when, with `request_id` |
| Health | `/api/v1/health/live`, `/api/v1/health/ready`, worker `/healthz` | Liveness and readiness (database, and Redis in production) |
| Alerts | `ALERT_WEBHOOK_URL` | Unhandled 5xx errors and dead jobs, throttled per error for 5 minutes |

**Suggested Prometheus alerts:**
- `rate(http_requests_total{status=~"5.."}[5m]) / rate(http_requests_total[5m]) > 0.01`
- `histogram_quantile(0.95, sum by (le, route) (rate(http_request_duration_seconds_bucket[5m]))) > 1`
- `max(circuit_breaker_open) == 1` for 2 minutes
- `increase(jobs_processed_total{outcome="dead"}[15m]) > 0`
- `increase(rate_limit_store_errors_total[5m]) > 0`

## Debugging a production error
1. Get the **request ID**. Users see it in the API error body (`error.requestId`) and in the
   dashboard's error screen. It's also in the `x-request-id` response header.
2. Search the logs: `requestId="<id>"`. The `request` line has the route, status and duration;
   an `unhandled_error` line has the error name, message and code.
3. For background work, search by `correlationId` or `jobId`. Jobs log `job_succeeded` or
   `job_failed`, with `attempt` and `outcome`.
4. Check the audit log for the same `request_id` to see what changed.
5. For database errors, the `code` field is the Postgres SQLSTATE:
   - `42501`: RLS or permission denied. This usually means a code path used `withUserTx` for
     data outside the tenant.
   - `57014`: statement timeout.
   - `23505`: unique violation.

## Common incidents
| Symptom | Likely cause | Action |
|---|---|---|
| Documents stuck in "Queued" | Worker not running, or embedding provider down | Check worker health and logs for `document.ingest`. Look at `/admin` failed jobs. Fix the provider, then **Retry** or ask the tenant to click Reprocess. |
| Answers say "having trouble generating a full answer" | LLM provider down (degraded mode) | Check `circuit_breaker_open` and the provider status page. Configure `LLM_FALLBACK_*`. |
| Many 429s for one business | Abuse or a runaway integration | Check `rate_limit_exceeded_total{policy}` and the business's audit log. Rotate its widget key or set allowed websites. |
| `quota_exceeded` (402) | Plan limit reached | Upgrade the plan in `/admin/tenants`. Counters reset monthly (IST). |
| Emails "skipped" | `EMAIL_PROVIDER=console` | Configure Resend or SMTP. |
| Emails "failed" | Bad address (permanent) or provider outage (retried 6 times) | See the error on the Automations page and the lead timeline. |
| Readiness returns 503 | DB unreachable, or Redis down in production | Check pooler limits, credentials and Redis. |
| `too many connections` | Pool too large × replicas | Lower `DATABASE_POOL_MAX` or use the pooler. |

## Routine tasks
- **Grant platform admin:** `npm run admin:grant -- person@company.com`
- **Suspend a business:** `/admin/tenants`, set the status to suspended. Users are locked out
  and the widget stops.
- **Change a plan or price:** `/admin/plans` (takes effect immediately; the pricing page
  refreshes within 5 minutes).
- **Retry a dead job:** `/admin`, then **Retry**, or:
  `update app.jobs set status='queued', attempts=0, run_at=now() where id=...`
- **Purge or retention:** automatic each hour. Run it now with
  `select app.enqueue_job(null,'maintenance.cleanup','{}'::jsonb)` as the service role.
- **Rotate a widget key:** the business can do it from Settings → Website widget.
