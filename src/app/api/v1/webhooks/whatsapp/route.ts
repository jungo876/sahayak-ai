import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { route } from "@/server/http/handler";
import { forbidden } from "@/server/http/errors";
import { readBodyLimited } from "@/server/http/request";
import { env } from "@/server/config/env";
import { withServiceTx } from "@/server/db/client";
import { verifyMetaSignature } from "@/server/notifications/whatsapp";
import { logger } from "@/server/observability/logger";
import { afterWrite } from "@/server/http/api";
import { handleInboundMessage, parseInboundMessages } from "@/server/services/whatsapp-inbound";

/**
 * Meta WhatsApp Cloud API webhook.
 * GET  - subscription verification (hub.verify_token must equal WHATSAPP_VERIFY_TOKEN)
 * POST - delivery status updates (sent/delivered/read/failed) for our outbound messages.
 *        Requests must carry a valid X-Hub-Signature-256 (HMAC with WHATSAPP_APP_SECRET).
 *
 * POST - also inbound customer messages: routed to the business that owns the receiving
 *        number (app.channel_accounts), stored in the shared Inbox, linked to a lead and
 *        answered by the AI assistant while the conversation is in bot mode.
 */
/** Meta's webhook batches are small; anything larger is not a genuine delivery. */
const WEBHOOK_MAX_BYTES = 512 * 1024;

function safeEqual(given: string | null, expected: string): boolean {
  if (given === null) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export const GET = route({ name: "webhooks.whatsapp.verify", auth: "none", csrf: false }, async (ctx) => {
  const url = new URL(ctx.req.url);
  const token = env().WHATSAPP_VERIFY_TOKEN;
  if (token && url.searchParams.get("hub.mode") === "subscribe" && safeEqual(url.searchParams.get("hub.verify_token"), token)) {
    return new Response(url.searchParams.get("hub.challenge") ?? "", { status: 200 });
  }
  throw forbidden("Verification failed");
});

const STATUS_MAP: Record<string, string> = { sent: "sent", delivered: "sent", read: "sent", failed: "failed" };

export const POST = route(
  { name: "webhooks.whatsapp", auth: "none", csrf: false, rateLimit: (ctx) => [["webhook_ip", ctx.ip]] },
  async (ctx) => {
    const secret = env().WHATSAPP_APP_SECRET;
    if (!secret) throw forbidden("Webhook not configured");
    // Streamed with a hard cap: this endpoint is unauthenticated until the signature is
    // checked, so the body must never be buffered without a limit (see SECURITY.md, M4).
    const raw = new TextDecoder().decode(await readBodyLimited(ctx.req, WEBHOOK_MAX_BYTES));
    if (!verifyMetaSignature(raw, ctx.req.headers.get("x-hub-signature-256"), secret)) throw forbidden("Invalid signature");

    type Payload = {
      entry?: Array<{ changes?: Array<{ value?: { statuses?: Array<{ id?: string; status?: string; errors?: Array<{ title?: string }> }>; messages?: unknown[] } }> }>;
    };
    let payload: Payload;
    try {
      payload = JSON.parse(raw) as Payload;
    } catch {
      return NextResponse.json({ ok: true });
    }
    let statuses = 0;
    let inbound = 0;
    for (const entry of payload.entry ?? []) {
      for (const change of entry.changes ?? []) {
        for (const s of change.value?.statuses ?? []) {
          if (!s.id || !s.status) continue;
          const mapped = STATUS_MAP[s.status];
          if (!mapped) continue;
          statuses++;
          const providerId = s.id;
          const errorText = mapped === "failed" ? (s.errors?.[0]?.title ?? "failed").slice(0, 500) : null;
          await withServiceTx((tx) => tx`
            update app.outbound_messages
               set status = ${mapped}, error = ${errorText}
             where provider_message_id = ${providerId} and channel = 'whatsapp'`);
        }
        inbound += change.value?.messages?.length ?? 0;
      }
    }
    // Inbound customer messages (deduplicated by message id; Meta retries webhooks).
    let routed = 0;
    for (const msg of parseInboundMessages(payload)) {
      const r = await handleInboundMessage(msg);
      if (r?.messageId) routed++;
    }
    if (routed) afterWrite();
    logger.info({ statuses, inbound, routed }, "whatsapp_webhook_processed");
    // Always 200 quickly so Meta does not retry storms.
    return NextResponse.json({ ok: true });
  },
);
