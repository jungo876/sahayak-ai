# Environment configuration

All variables are validated by `src/server/config/env.ts`. Invalid configuration stops the
process at startup with a list of the problems. `.env.example` is the annotated template.

**Rules**
- Only `NEXT_PUBLIC_*` variables reach the browser, and they are inlined at **build** time.
  Never put secrets in them.
- In `APP_ENV=staging|production`, startup refuses:
  - no `REDIS_URL` (while rate limiting is enabled);
  - a short or default `IP_HASH_SALT` or `CRON_SECRET`;
  - dev-only providers: `EMBEDDING_PROVIDER=local_hash`, `WHATSAPP_PROVIDER=mock`,
    `STORAGE_DRIVER=local`.
- Selecting a provider without its credentials is an error. For example, `LLM_PROVIDER=anthropic`
  needs `ANTHROPIC_API_KEY`.

## Core
| Variable | Default | Description |
|---|---|---|
| `APP_ENV` | development | development, test, staging or production |
| `APP_URL` | http://localhost:3000 | Public base URL (links in emails, widget, CSRF origin). Use https in production; this also enables HSTS. |
| `NEXT_PUBLIC_APP_URL` | — | Same value, for the browser and SEO (build time) |
| `NEXT_PUBLIC_APP_NAME` | Sahayak AI | White-label product name |
| `NEXT_PUBLIC_SUPPORT_EMAIL` | — | Shown on the contact page |
| `LOG_LEVEL` | info | fatal, error, warn, info, debug, trace or silent |

## Database
| Variable | Default | Description |
|---|---|---|
| `DATABASE_URL` | — (required) | Postgres connection string |
| `DATABASE_POOL_MAX` | 10 | Connections per process. Total = (web + worker replicas) × this, which must stay below the DB or pooler limit. |
| `DATABASE_STATEMENT_TIMEOUT_MS` | 15000 | Statement timeout per connection |
| `DATABASE_PREPARED_STATEMENTS` | true | Set **false** for transaction-mode poolers (Supavisor :6543, PgBouncer) |
| `DATABASE_SSL` | disable | `require` for any remote database |

## Supabase
| Variable | Description |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Anon or publishable key (public) |
| `SUPABASE_SERVICE_ROLE_KEY` | **Secret.** Server-only: storage and auth admin APIs. |

## Rate limiting and client IP
| Variable | Default | Description |
|---|---|---|
| `REDIS_URL` | — | Required in staging/production. `rediss://` for TLS. |
| `RATE_LIMIT_ENABLED` | true | Global switch |
| `RATE_LIMIT_OVERRIDES` | — | JSON, for example `{"public_chat_ip":{"limit":10,"windowSec":60}}`. Policies are in `src/server/ratelimit/limiter.ts`. |
| `TRUST_PROXY_HEADERS` | false | Trust proxy headers for the client IP. Enable **only** behind your own proxy. |
| `TRUSTED_PROXY_HOPS` | 1 | Number of proxies appending to `X-Forwarded-For`. The IP is taken from the right. |
| `CLIENT_IP_HEADER` | — | Header set by your edge, for example `cf-connecting-ip`. Takes precedence over `X-Forwarded-For`. |

Default limits:

| Policy | Limit |
|---|---|
| Login | 20 per 15 min per IP, and 5 per 15 min per account |
| Register | 5 per hour per IP |
| Public lead | 10 per min per IP, 300 per hour per tenant |
| Public chat | 20 per min per IP, 600 per hour per tenant |
| API | 300 per min per user |
| Dashboard AI chat | 30 per min, and `AI_USER_DAILY_MESSAGE_LIMIT` per day per user |
| Uploads | 30 per hour per user |

## AI
| Variable | Default | Description |
|---|---|---|
| `LLM_PROVIDER` | none | `anthropic`, `openai_compatible` or `none` (extractive answers only) |
| `LLM_MODEL` | provider default | For example `claude-opus-5-5`, `gpt-4o-mini`, `llama-3.3-70b-versatile`, or `gemma3:1b` for Ollama |
| `LLM_BASE_URL` / `LLM_API_KEY` | — | OpenAI-compatible endpoint and key (Ollama: `http://127.0.0.1:11434/v1`, no key) |
| `ANTHROPIC_API_KEY` | — | Required for the anthropic provider |
| `LLM_FALLBACK_PROVIDER` / `_MODEL` / `_BASE_URL` / `_API_KEY` | none | Secondary provider, used when the primary fails or its circuit is open |
| `LLM_TIMEOUT_MS` / `LLM_MAX_RETRIES` | 30000 / 2 | Per-attempt timeout and retries (transient errors only) |
| `LLM_PRICE_INPUT_PER_MTOK` / `LLM_PRICE_OUTPUT_PER_MTOK` | 0 | USD per 1M tokens, for cost estimates in dashboards |
| `EMBEDDING_PROVIDER` | none | `openai_compatible`, `local_hash` (dev/test only) or `none` |
| `EMBEDDING_MODEL` / `EMBEDDING_BASE_URL` / `EMBEDDING_API_KEY` | — | For example `text-embedding-3-small`, or `nomic-embed-text` for Ollama |
| `EMBEDDING_DIMENSIONS` | 1536 | Native dimension, at most 1536 (zero-padded in the DB) |
| `EMBEDDING_QUERY_PREFIX` / `EMBEDDING_DOCUMENT_PREFIX` | "" | Task prefixes. nomic: `"search_query: "` and `"search_document: "` |
| `EMBEDDING_BATCH_SIZE` / `EMBEDDING_TIMEOUT_MS` | 32 / 30000 | |
| `AI_USER_DAILY_MESSAGE_LIMIT` | 200 | Per dashboard user per day |
| `AI_MAX_INPUT_CHARS` | 2000 | Maximum message length |
| `AI_HISTORY_MESSAGES` | 6 | Prior messages sent as context |
| `CONVERSATION_RETENTION_DAYS` | 180 | Chats older than this are purged |

## Storage and uploads
| Variable | Default | Description |
|---|---|---|
| `STORAGE_DRIVER` | supabase | `supabase` or `local` (single-instance dev only) |
| `STORAGE_BUCKET` | documents | Private bucket |
| `UPLOAD_MAX_BYTES` | 10485760 | Maximum upload size (set the proxy limit slightly higher) |
| `CLAMAV_HOST` / `CLAMAV_PORT` / `CLAMAV_REQUIRED` | — / 3310 / false | Malware scanning. `CLAMAV_REQUIRED=true` rejects uploads when the scanner is down. |

## Email and WhatsApp
| Variable | Default | Description |
|---|---|---|
| `EMAIL_PROVIDER` | console | `resend`, `smtp` or `console` (logs only, nothing delivered) |
| `EMAIL_FROM` | — | `Brand <no-reply@yourdomain.in>` on a verified domain |
| `RESEND_API_KEY` | — | |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASSWORD` / `SMTP_SECURE` | — / 587 | |
| `WHATSAPP_PROVIDER` | none | `meta`, `mock` (dev) or `none` |
| `WHATSAPP_ACCESS_TOKEN` / `WHATSAPP_PHONE_NUMBER_ID` / `WHATSAPP_APP_SECRET` / `WHATSAPP_VERIFY_TOKEN` / `WHATSAPP_API_VERSION` | — / v21.0 | The webhook URL is `/api/v1/webhooks/whatsapp` |

## Jobs, observability and platform
| Variable | Default | Description |
|---|---|---|
| `JOB_RUNNER` | worker | `worker` (separate process) or `inline` (serverless and small single-instance setups) |
| `WORKER_CONCURRENCY` / `WORKER_POLL_INTERVAL_MS` / `JOB_LEASE_SECONDS` | 4 / 1500 / 600 | |
| `CRON_SECRET` | — | Bearer token for `POST /api/v1/internal/jobs/run` (at least 24 characters in production) |
| `METRICS_TOKEN` | — | Bearer token for `GET /api/v1/metrics`. If unset, the endpoint is disabled. |
| `ALERT_WEBHOOK_URL` | — | Slack, Discord or Google Chat incoming webhook for errors (throttled) |
| `IP_HASH_SALT` | dev value | Random secret of at least 16 characters, for hashing IPs |
| `WIDGET_TOKEN_SECRET` | derived | HMAC secret for widget embed tokens |
| `PLATFORM_ADMIN_EMAILS` | — | Used by `npm run admin:grant` |
| `ENQUIRY_NOTIFY_EMAIL` | — | Receives marketing-site enquiries |
| `WORKER_HEALTH_PORT` | 9464 | Worker `/healthz` and `/metrics` |
| `SERVICE_NAME` | web | Log field (`worker` in the worker image) |

## Example: production on Supabase, Claude and OpenAI embeddings
```dotenv
APP_ENV=production
APP_URL=https://app.yourbrand.in
NEXT_PUBLIC_APP_URL=https://app.yourbrand.in
DATABASE_URL=postgresql://postgres.<ref>:<pw>@aws-0-ap-south-1.pooler.supabase.com:5432/postgres
DATABASE_SSL=require
REDIS_URL=rediss://default:<pw>@<host>:6379
TRUST_PROXY_HEADERS=true
CLIENT_IP_HEADER=cf-connecting-ip
LLM_PROVIDER=anthropic
LLM_MODEL=claude-opus-5-5
ANTHROPIC_API_KEY=sk-ant-...
LLM_FALLBACK_PROVIDER=openai_compatible
LLM_FALLBACK_BASE_URL=https://api.openai.com/v1
LLM_FALLBACK_MODEL=gpt-4o-mini
LLM_FALLBACK_API_KEY=sk-...
EMBEDDING_PROVIDER=openai_compatible
EMBEDDING_BASE_URL=https://api.openai.com/v1
EMBEDDING_MODEL=text-embedding-3-small
EMBEDDING_API_KEY=sk-...
EMBEDDING_DIMENSIONS=1536
EMAIL_PROVIDER=resend
EMAIL_FROM="YourBrand <no-reply@yourbrand.in>"
RESEND_API_KEY=re_...
```
