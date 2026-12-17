import { withServiceTx, jsonb } from "../db/client";
import { chat } from "../ai/chat";
import { suggestsHandoff } from "../ai/prompt";
import { AppError } from "../http/errors";
import { logger, errorInfo } from "../observability/logger";
import { queueEmail, dashboardLink } from "../notifications/outbound";
import { whatsAppProvider, withinServiceWindow } from "../notifications/whatsapp";
import { UpstreamError } from "../resilience";
import { PermanentJobError, type Job } from "./queue";
import type { PlanLimits } from "@/lib/types";

/** WhatsApp text can't render our [n] markers nicely: drop them, keep the answer. */
export function toWhatsAppText(answer: string): string {
  return answer.replace(/\s*\[\d{1,2}\]/g, "").replace(/[ \t]{2,}/g, " ").trim().slice(0, 4000);
}

const BUSY_TEXT = "Thanks for your message! A member of our team will reply to you shortly.";

interface ConvRow {
  id: string;
  tenant_id: string;
  mode: string;
  status: string;
  visitor_id: string;
  contact_phone: string | null;
  contact_name: string | null;
  last_customer_message_at: Date | null;
  phone_number_id: string | null;
  limits: PlanLimits;
  notify: string[] | null;
  tenant_name: string;
}

async function loadConversation(tenantId: string, conversationId: string): Promise<ConvRow | null> {
  const [c] = await withServiceTx((tx) => tx<ConvRow[]>`
    select c.id, c.tenant_id, c.mode, c.status, c.visitor_id, c.contact_phone, c.contact_name, c.last_customer_message_at,
           (select a.external_id from app.channel_accounts a
             where a.tenant_id = c.tenant_id and a.channel = 'whatsapp' and a.is_active order by a.created_at limit 1) as phone_number_id,
           p.limits, (t.settings -> 'notifyEmails')::jsonb as notify, t.name as tenant_name
    from app.conversations c
    join app.tenants t on t.id = c.tenant_id
    join app.plans p on p.id = t.plan_id
    where c.tenant_id = ${tenantId} and c.id = ${conversationId} and c.channel = 'whatsapp'`);
  return c ?? null;
}

async function send(conv: ConvRow, body: string) {
  const p = whatsAppProvider();
  if (!p) return { status: "skipped" as const, providerMessageId: null, error: "WhatsApp is not configured" };
  try {
    const res = await p.sendText({ to: conv.visitor_id, body, fromPhoneNumberId: conv.phone_number_id ?? undefined });
    return {
      status: res.delivered ? ("sent" as const) : ("skipped" as const),
      providerMessageId: res.providerMessageId,
      error: res.delivered ? null : `${p.name} provider (development): not delivered`,
    };
  } catch (err) {
    if (err instanceof UpstreamError && !err.retryable) {
      return { status: "failed" as const, providerMessageId: null, error: err.message };
    }
    throw err; // transient: let the job retry
  }
}

/** Ask the AI for a reply and store it (or, over quota, store a polite hand-over message). */
async function generateReply(
  conv: ConvRow,
  messageId: string,
  message: string,
): Promise<{ text: string; assistantMessageId: string; needsHuman: boolean }> {
  try {
    const reply = await chat({
      tenantId: conv.tenant_id,
      limits: conv.limits ?? {},
      channel: "whatsapp",
      message,
      conversationId: conv.id,
      visitorId: conv.visitor_id,
      existingUserMessageId: messageId,
    });
    return { text: toWhatsAppText(reply.answer) || BUSY_TEXT, assistantMessageId: reply.messageId, needsHuman: reply.offerLeadCapture };
  } catch (err) {
    if (!(err instanceof AppError && err.status === 402)) throw err;
    // AI quota reached: acknowledge politely and hand over to the team.
    const [m] = await withServiceTx((tx) => tx<{ id: string }[]>`
      insert into app.messages (tenant_id, conversation_id, role, content, outcome, sources)
      values (${conv.tenant_id}, ${conv.id}, 'assistant', ${BUSY_TEXT}, 'error', ${jsonb([])}) returning id`);
    return { text: BUSY_TEXT, assistantMessageId: m.id, needsHuman: true };
  }
}

/** AI answer to an inbound WhatsApp message (bot mode). */
export async function whatsappReply(job: Job): Promise<void> {
  const tenantId = job.tenant_id;
  const { conversationId, messageId } = job.payload as { conversationId?: string; messageId?: string };
  if (!tenantId || !conversationId || !messageId) throw new PermanentJobError("Invalid whatsapp.reply payload");
  const conv = await loadConversation(tenantId, conversationId);
  if (!conv || conv.mode !== "bot" || conv.status !== "open") return; // staff took over meanwhile
  if (!withinServiceWindow(conv.last_customer_message_at)) return;

  const [userMsg] = await withServiceTx((tx) => tx<{ content: string }[]>`
    select content from app.messages where tenant_id = ${tenantId} and id = ${messageId} and role = 'user'`);
  if (!userMsg) return;
  // Replies after this message. A job can be re-delivered after the reply was stored:
  //  - staff answered, or our reply has a delivery outcome (sent / skipped / failed): done;
  //  - our reply was stored but its send threw a transient error: send that same reply
  //    again, without a second AI call (no double quota, no duplicate message).
  const later = await withServiceTx((tx) => tx<{ id: string; role: string; content: string; outcome: string; delivery_status: string | null }[]>`
    select id, role, content, outcome, delivery_status from app.messages
    where tenant_id = ${tenantId} and conversation_id = ${conversationId}
      and role in ('assistant', 'agent') and seq > (select seq from app.messages where id = ${messageId})
    order by seq`);
  if (later.some((m) => m.role === "agent" || m.delivery_status !== null)) return;
  const pending = later.find((m) => m.role === "assistant");

  const { text, assistantMessageId, needsHuman } = pending
    ? {
        text: toWhatsAppText(pending.content) || BUSY_TEXT,
        assistantMessageId: pending.id,
        // Same rule as a fresh reply (offerLeadCapture), from what was stored.
        needsHuman: ["no_context", "degraded", "error"].includes(pending.outcome) || suggestsHandoff(pending.content),
      }
    : await generateReply(conv, messageId, userMsg.content);

  const result = await send(conv, text);
  await withServiceTx(async (tx) => {
    if (assistantMessageId) {
      await tx`update app.messages set delivery_status = ${result.status}, external_id = coalesce(external_id, ${result.providerMessageId})
               where tenant_id = ${tenantId} and id = ${assistantMessageId}`;
    }
    if (needsHuman) {
      await tx`update app.conversations set needs_attention = true where id = ${conversationId}`;
      for (const to of (conv.notify ?? []).slice(0, 5)) {
        await queueEmail(tx, {
          tenantId,
          to,
          subject: `WhatsApp customer needs a reply: ${conv.contact_name ?? conv.contact_phone ?? "customer"}`,
          body: `The assistant couldn't fully answer a WhatsApp customer of ${conv.tenant_name}.\n\nTheir message:\n${userMsg.content}\n\nReply from the Inbox: ${dashboardLink(`/dashboard/inbox?c=${conversationId}`)}`,
          idempotencyKey: `wa-attention:${messageId}:${to}`,
        });
      }
    }
  });
  if (result.status === "failed") logger.warn({ conversationId, error: result.error }, "whatsapp_reply_failed");
}

/** Deliver a staff reply written in the Inbox. */
export async function whatsappSendText(job: Job): Promise<void> {
  const tenantId = job.tenant_id;
  const { messageId } = job.payload as { messageId?: string };
  if (!tenantId || !messageId) throw new PermanentJobError("Invalid whatsapp.send_text payload");
  const [m] = await withServiceTx((tx) => tx<{ conversation_id: string; content: string; delivery_status: string | null }[]>`
    select conversation_id, content, delivery_status from app.messages
    where tenant_id = ${tenantId} and id = ${messageId} and role = 'agent'`);
  if (!m || m.delivery_status === "sent") return;
  const conv = await loadConversation(tenantId, m.conversation_id);
  if (!conv) return;
  let result: Awaited<ReturnType<typeof send>>;
  if (!withinServiceWindow(conv.last_customer_message_at)) {
    result = { status: "failed", providerMessageId: null, error: "Outside WhatsApp's 24-hour reply window" };
  } else {
    try {
      result = await send(conv, m.content.slice(0, 4000));
    } catch (err) {
      logger.warn({ err: errorInfo(err) }, "whatsapp_send_text_retrying");
      throw err;
    }
  }
  await withServiceTx((tx) => tx`
    update app.messages set delivery_status = ${result.status}, external_id = coalesce(external_id, ${result.providerMessageId})
    where tenant_id = ${tenantId} and id = ${messageId}`);
}
