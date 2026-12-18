# API reference

All endpoints live under `/api/v1` and return JSON. The handler for `/api/v1/<path>` is
`src/app/api/v1/<path>/route.ts`, and each one is wrapped by `route()` in
`src/server/http/handler.ts`, which applies the authentication, CSRF and rate-limit rules below.

This file covers the conventions every endpoint shares, the full endpoint list, and request and
response details for the endpoints outside callers use (the website widget, lead forms on
customers' sites, webhooks, cron and monitoring). The dashboard's own endpoints validate their
bodies with the Zod schemas in `src/lib/validation.ts`, which are the authoritative field lists.

## Conventions

### Authentication

| Level | Meaning |
|---|---|
| `none` | No sign-in. Public endpoints and webhooks, protected by their own checks (widget key, signature or bearer secret). |
| `user` | A signed-in user (Supabase session cookie), with or without a business. |
| `tenant` | A signed-in user who is a member of the active business. The active business comes from the `active_tenant` cookie, set by `POST /tenants/active`, and membership is re-checked on every request. |
| `platform_admin` | A signed-in user listed in `app.platform_admins`. |
| Roles | Some `tenant` endpoints also require the `owner` or `admin` role (column **Roles** below). |

Sessions are cookies set by `POST /auth/login`, so API calls from the browser need no token.
There are no tenant API keys yet; they are on the roadmap.

### CSRF

State-changing requests with a session cookie must come from the app's own origin: the
`Origin` (or `Referer`) header must match `APP_URL`. Requests that fail get `403 forbidden`.
Endpoints with `auth: none` are exempt unless stated.

### Errors

Every error uses the same envelope, and the `requestId` matches the `x-request-id` response
header and the server logs:

```json
{ "error": { "code": "validation_failed", "message": "The request contains invalid fields",
             "requestId": "3f0c…", "details": [{ "path": "email", "message": "Enter a valid email address" }] } }
```

| Status | `code` | When |
|---|---|---|
| 400 | `bad_request` | Malformed input, such as bad JSON, a bad id or a wrong content type |
| 401 | `unauthorized` | Not signed in, or a wrong bearer secret |
| 402 | `quota_exceeded` | The plan's monthly quota is used up |
| 403 | `forbidden` | Wrong role, CSRF failure, origin not allowed, or blocked by Row Level Security |
| 404 | `not_found` | The record doesn't exist or belongs to another business |
| 409 | `conflict` | Duplicate record, or a rule such as "a business must keep at least one owner" |
| 411 | `length_required` | An upload without `Content-Length` |
| 413 | `payload_too_large` | The body is over the endpoint's limit |
| 422 | `validation_failed` | Field validation failed (`details` lists each field) |
| 429 | `rate_limited` | Too many requests; see `Retry-After` |
| 503 | `unavailable` / `retry` | Database timeout or a transient conflict; safe to retry |
| 500 | `internal_error` | An unexpected error. Details are logged, never returned. |

### Request ids

Send `x-request-id` (8 to 128 characters of `A-Z a-z 0-9 . _ : -`) to correlate your logs with
ours. Any other value is replaced with a fresh UUID. The id is always returned in the
`x-request-id` response header.

### Rate limits

Limits are per IP, per user or per business, enforced in Redis, with an in-memory fallback.
Exceeding one returns `429` with `Retry-After` in seconds. Defaults are listed below and can be
changed without a code change through `RATE_LIMIT_OVERRIDES`, a JSON object of policy names
(see [ENVIRONMENT.md](ENVIRONMENT.md)).

| Policy | Limit | Used by |
|---|---|---|
| `auth_login_ip` / `auth_login_account` | 20 / 5 per 15 min | Sign-in (per IP, and per email address) |
| `auth_register_ip` / `auth_reset_ip` | 5 per hour | Registration; password reset |
| `public_chat_ip` / `public_chat_tenant` | 20 per min / 600 per hour | Website chat |
| `public_lead_ip` / `public_lead_tenant` | 10 per min / 300 per hour | Public lead capture |
| `public_enquiry_ip` | 5 per hour | Marketing contact form |
| `public_widget_config_ip` | 120 per min | Widget config and conversation reload |
| `webhook_ip` | 600 per min | WhatsApp webhook |
| `api_user` | 300 per min | Most dashboard endpoints |
| `ai_chat_user` / `ai_user_daily` | 30 per min / `AI_USER_DAILY_MESSAGE_LIMIT` per day | Dashboard assistant |
| `upload_user` | 30 per hour | Document upload, CSV import and export |
| `invite_user` | 20 per hour | Invitations |
| `admin_user` | 120 per min | Platform admin |

The client IP is taken from proxy headers only when `TRUST_PROXY_HEADERS=true`; see
[SECURITY.md](SECURITY.md).

### Idempotency

`POST /leads` and `POST /public/leads` accept an `Idempotency-Key` header (8 to 128 characters of
`A-Z a-z 0-9 _ -`). Repeating a request with the same key within 24 hours returns the stored
response with the header `idempotent-replayed: true` instead of creating a second record.

### Pagination

List endpoints that can grow large (leads) use cursor pagination: pass `limit` (1 to 100,
default 25), read `nextCursor` from the response, and send it back as `cursor`.
`nextCursor: null` means the last page.

```json
{ "items": [ … ], "nextCursor": "MjAyNi0xMi0xNVQxMDo…" }
```

## Endpoint list

**Rate limits** names the policies from the table above.

### Health and monitoring

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/health/live` | none | Liveness: the process is up. |
| GET | `/health/ready` | none | Readiness: database and Redis respond. Use it for uptime monitors and load balancers. |
| GET | `/metrics` | Bearer `METRICS_TOKEN` | Prometheus metrics. Returns 404 when `METRICS_TOKEN` is unset. |
| POST | `/internal/jobs/run` | Bearer `CRON_SECRET` | Runs queued jobs for up to about 25 s. For serverless hosting without a worker. |

### Authentication and onboarding

| Method | Path | Auth | Rate limits | Notes |
|---|---|---|---|---|
| POST | `/auth/register` | none | `auth_register_ip` | Create an account |
| POST | `/auth/login` | none (CSRF checked) | `auth_login_ip`, `auth_login_account` | Sets the session cookie. Errors are generic, so they never reveal whether an email exists. |
| POST | `/auth/logout` | none | | Clears the session |
| POST | `/auth/forgot-password` | none | `auth_reset_ip` | Always succeeds, so it never reveals whether an email exists |
| POST | `/auth/reset-password` | user | `auth_reset_ip` | Sets a new password during the recovery session from the email link |
| POST | `/onboarding` | user | `api_user` | Create a business; the caller becomes its owner |
| POST | `/tenants/active` | user | | Switch the active business (must be a member) |
| POST | `/invitations/accept` | user | `invite_user` | Accept an invitation with its token |

### Business (tenant) data

| Method | Path | Auth | Roles | Rate limits |
|---|---|---|---|---|
| GET, POST | `/leads` | tenant | | `api_user` |
| GET, PATCH | `/leads/{id}` | tenant | | `api_user` |
| DELETE | `/leads/{id}` | tenant | owner, admin | `api_user` |
| POST | `/leads/{id}/notes` | tenant | | `api_user` |
| POST | `/leads/{id}/convert` | tenant | | `api_user` |
| GET | `/leads/pipeline` | tenant | | `api_user` |
| GET | `/leads/export` | tenant | owner, admin | `upload_user` |
| POST | `/leads/import` | tenant | owner, admin | `upload_user` |
| GET, POST | `/customers` | tenant | | `api_user` |
| GET, PATCH | `/customers/{id}` | tenant | | `api_user` |
| DELETE | `/customers/{id}` | tenant | owner, admin | `api_user` |
| GET, POST | `/appointments` | tenant | | `api_user` |
| PATCH | `/appointments/{id}` | tenant | | `api_user` |
| DELETE | `/appointments/{id}` | tenant | owner, admin | `api_user` |
| GET | `/analytics/overview` | tenant | | `api_user` |
| GET | `/inbox` | tenant | | `api_user` |
| GET | `/inbox/counts` | tenant | | `api_user` |
| GET, PATCH | `/inbox/{id}` | tenant | | `api_user` |
| POST | `/inbox/{id}/reply` | tenant | | `api_user` |
| POST | `/chat` | tenant | | `ai_chat_user`, `api_user` |
| GET | `/conversations` | tenant | | `api_user` |
| GET | `/conversations/{id}` | tenant | | `api_user` |
| GET, POST | `/documents` | tenant | owner, admin | `upload_user`, `api_user` |
| DELETE | `/documents/{id}` | tenant | owner, admin | `api_user` |
| POST | `/documents/{id}/reprocess` | tenant | owner, admin | `upload_user` |
| GET, POST | `/workflows` | tenant | owner, admin | `api_user` |
| PUT, DELETE | `/workflows/{id}` | tenant | owner, admin | `api_user` |
| GET | `/workflows/runs` | tenant | | `api_user` |
| GET | `/outbound` | tenant | | `api_user` |
| GET | `/members` | tenant | | `api_user` |
| PATCH | `/members/{userId}` | tenant | owner, admin | `api_user` |
| DELETE | `/members/{userId}` | tenant | | `api_user`. Any member can remove themselves (leave); removing someone else needs owner or admin, checked in the service. The last owner can't be removed. |
| GET, POST | `/invitations` | tenant | owner, admin | `invite_user`, `api_user` |
| DELETE | `/invitations/{id}` | tenant | owner, admin | `api_user` |
| GET, PATCH | `/settings/business` | tenant | owner, admin | `api_user` |
| GET, PATCH | `/settings/ai` | tenant | owner, admin | `api_user` |
| POST | `/settings/widget-key` | tenant | owner, admin | `api_user`. Rotates the widget key; existing embeds stop working. |
| GET, POST | `/channels/whatsapp` | tenant | owner, admin | `api_user` |
| PATCH, DELETE | `/channels/whatsapp/{id}` | tenant | owner, admin | `api_user` |
| GET | `/audit` | tenant | owner, admin | `api_user` |

### Platform admin

All require `platform_admin` and use the `admin_user` limit.

| Method | Path | Notes |
|---|---|---|
| GET | `/admin/system` | Operations dashboard: jobs, AI usage and cost, failures, instance metrics |
| POST | `/admin/jobs/{id}/retry` | Retry a failed job |
| GET | `/admin/tenants` | All businesses |
| PATCH | `/admin/tenants/{id}` | Change a business's plan or status |
| GET, POST | `/admin/plans` | List and edit subscription plans |
| GET | `/admin/enquiries` | Sales enquiries from the contact form |
| GET | `/admin/audit` | Platform-wide audit log |

### Public (website widget and lead forms)

These need no sign-in, send CORS headers (never with credentials) and answer `OPTIONS`
preflights. They identify the business by its widget key.

| Method | Path | Rate limits |
|---|---|---|
| GET | `/public/widget/{key}` | `public_widget_config_ip` |
| POST | `/public/chat` | `public_chat_ip`, `public_chat_tenant` |
| GET | `/public/conversations/{id}` | `public_widget_config_ip` |
| POST | `/public/leads` | `public_lead_ip`, `public_lead_tenant` |
| POST | `/public/enquiries` | `public_enquiry_ip` |

### Webhooks

| Method | Path | Notes |
|---|---|---|
| GET | `/webhooks/whatsapp` | Meta subscription check |
| POST | `/webhooks/whatsapp` | Meta delivery statuses and inbound messages (signed) |

## Public endpoint details

### Identifying the business: widget key and allowed websites

Public calls carry the business's widget key (`wk_` followed by 64 hex characters, shown in
**Settings → Website widget**) in the `X-Widget-Key` header or the `key` query parameter.

When the business has listed allowed websites in Settings, the request's `Origin` must be one of
them. The hosted widget iframe instead proves which site embeds it with a signed token in
`X-Widget-Token`. With an empty list, any website may call. Calls from sites that aren't allowed
get `403`.

### GET `/public/widget/{key}`

Widget branding. Cached for 60 seconds.

```json
{ "businessName": "Sharma Dental", "assistantName": "Asha", "welcomeMessage": "Hi! How can I help?",
  "color": "#4f46e5", "leadCaptureEnabled": true }
```

Returns `404` if the key is unknown, the business is inactive or the widget is disabled.

### POST `/public/chat`

Body (JSON, at most 32 KB):

| Field | Type | Required | Notes |
|---|---|---|---|
| `message` | string | yes | The visitor's message |
| `conversationId` | uuid | no | Continue an existing conversation |
| `visitorId` | string | no | 8 to 64 characters of `A-Z a-z 0-9 _ -`, generated and kept by the widget |

Response:

```json
{
  "conversationId": "…", "messageId": "…",
  "answer": "We are open 9am to 7pm, Monday to Saturday [1].",
  "sources": [{ "index": 1, "documentId": "…", "chunkId": "…", "title": "Clinic FAQ", "snippet": "…", "score": 0.81 }],
  "outcome": "ok",
  "offerLeadCapture": false
}
```

`outcome` is one of:

- `ok`: answered from the business's documents.
- `no_context`: nothing matched; the reply offers to take the visitor's details.
- `degraded`: every AI provider failed; an extractive answer from the documents.
- `refused`: the AI model declined to answer; the reply is a polite redirection.
- `human`: a team member has taken over this conversation. `answer` is empty and no AI call is
  made (no quota used); the message waits in the shared inbox, and the team's reply reaches the
  widget through `GET /public/conversations/{id}`.
- `error`: something failed.

When `offerLeadCapture` is true, the widget shows the contact form.

Returns `402 quota_exceeded` when the plan's monthly AI messages are used up, and `403` when the
widget is disabled.

### GET `/public/conversations/{id}?visitorId=…`

Reloads a visitor's own conversation after a page refresh. `visitorId` must match the one that
started it.

```json
{ "items": [{ "id": "…", "role": "user", "content": "…", "sources": [], "createdAt": "2026-12-18T10:00:00.000Z" }] }
```

### POST `/public/leads`

Body (JSON, at most 32 KB). At least one of `email` and `phone` is required.

| Field | Type | Notes |
|---|---|---|
| `name` | string, 1 to 120 | Required |
| `email` | email | Lowercased |
| `phone` | string | Normalised to E.164 (+91… for Indian mobiles) |
| `company` | string, up to 160 | |
| `message` | string, up to 2,000 | |
| `consentMarketing` | boolean | Default `false` |
| `utm` | object of strings | Campaign tags, such as `{ "utm_source": "google" }` |
| `conversationId` | uuid | Links the lead to a chat; the source becomes `chatbot` instead of `website_form` |
| `website` | string | **Honeypot.** Leave it empty and hidden. Filled in means a bot, which gets a fake success. |

Response: `201 { "ok": true }`. On purpose, it never says whether the lead already existed.
Supports `Idempotency-Key`.

Example for a form on a customer's own site:

```html
<form id="contact">
  <input name="name" required> <input name="phone"> <input name="email" type="email">
  <input name="website" style="display:none" tabindex="-1" autocomplete="off">
  <button>Send</button>
</form>
<script>
  document.getElementById("contact").addEventListener("submit", async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target));
    const res = await fetch("https://YOUR_APP/api/v1/public/leads", {
      method: "POST",
      headers: { "content-type": "application/json", "x-widget-key": "wk_…" },
      body: JSON.stringify(body),
    });
    e.target.innerText = res.ok ? "Thank you! We'll be in touch." : "Sorry, please try again.";
  });
</script>
```

### POST `/public/enquiries`

The contact form on the product's own marketing site. These enquiries go to the platform
admin, not to a business. Fields: `name`, `email` (required), `phone`, `company`, `message`
(5 to 5,000 characters, required), `planInterest` (`starter`, `growth`, `pro` or `enterprise`)
and the `website` honeypot.

## Webhooks, cron and monitoring

### WhatsApp (Meta Cloud API)

- **GET `/webhooks/whatsapp`**: Meta's subscription check. It echoes `hub.challenge` when
  `hub.mode=subscribe` and `hub.verify_token` equals `WHATSAPP_VERIFY_TOKEN` (compared in
  constant time). Otherwise it returns `403`.
- **POST `/webhooks/whatsapp`**: delivery statuses and inbound messages.
  - The body must be at most 512 KB. It is read as a stream and cut off at the limit, so it is
    never buffered in full.
  - The body must carry a valid `X-Hub-Signature-256`, an HMAC-SHA256 of the raw body with
    `WHATSAPP_APP_SECRET`. Without it the request gets `403`, and with no secret configured
    every call is refused.
  - Inbound messages are routed to the business that owns the receiving `phone_number_id`
    (`app.channel_accounts`). They are stored once even when Meta retries, and answered by a
    background `whatsapp.reply` job, so the webhook returns quickly.
  - Valid requests always get `200 { "ok": true }`, so Meta doesn't retry.

To test locally without Meta, run `npm run wa:simulate`, which sends correctly signed messages.

### Cron: POST `/internal/jobs/run`

For hosts without a long-running worker. It reclaims stuck jobs, queues the hourly cleanup and
processes jobs for up to about 25 seconds. It is safe to call concurrently.

```bash
curl -X POST -H "Authorization: Bearer $CRON_SECRET" https://YOUR_APP/api/v1/internal/jobs/run
```

### Metrics: GET `/metrics`

Prometheus format, with `Authorization: Bearer $METRICS_TOKEN`. Disabled (`404`) unless
`METRICS_TOKEN` is set. [OPERATIONS.md](OPERATIONS.md) lists the metrics and suggested alerts.

## Keeping this file current

When you add or change an endpoint:

1. Update its row in the endpoint list. Auth, roles and rate limits are in the `route({ … })`
   options at the top of the handler.
2. If outside callers use it, document the body and response here.
3. Add an HTTP test in `tests/api/api.test.ts` for its auth and error cases.
