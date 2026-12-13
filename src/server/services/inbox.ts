import { withUserTx, jsonb } from "../db/client";
import { conflict, notFound } from "../http/errors";
import { enqueueJob } from "../jobs/queue";
import { withinServiceWindow } from "../notifications/whatsapp";
import { audit } from "./audit";
import type { Actor } from "./context";
import type { ChatSource } from "@/lib/types";

/**
 * Shared Inbox: every customer conversation (website widget + WhatsApp) in one place.
 * Staff can read, reply (which takes the conversation over from the bot), hand back
 * to the bot, assign and close. All queries run under RLS for the caller's tenant.
 */
export interface InboxItem {
  id: string;
  channel: "widget" | "whatsapp" | "dashboard";
  title: string;
  contactName: string | null;
  contactPhone: string | null;
  leadId: string | null;
  leadName: string | null;
  mode: "bot" | "human";
  status: "open" | "closed";
  needsAttention: boolean;
  unreadCount: number;
  assignedTo: string | null;
  assigneeName: string | null;
  lastMessage: string | null;
  lastMessageRole: string | null;
  lastMessageAt: string;
  lastCustomerMessageAt: string | null;
}

export interface InboxMessage {
  id: string;
  role: "user" | "assistant" | "agent";
  content: string;
  sources: ChatSource[];
  outcome: string;
  authorName: string | null;
  deliveryStatus: string | null;
  createdAt: string;
}

export async function listInbox(
  actor: Actor,
  q: { status?: "open" | "closed"; channel?: "widget" | "whatsapp"; filter?: "attention" | "mine" | "unread" } = {},
): Promise<InboxItem[]> {
  const rows = await withUserTx(actor.user, (tx) => tx<
    {
      id: string; channel: InboxItem["channel"]; title: string; contact_name: string | null; contact_phone: string | null;
      lead_id: string | null; lead_name: string | null; mode: InboxItem["mode"]; status: InboxItem["status"];
      needs_attention: boolean; unread_count: number; assigned_to: string | null; assignee_name: string | null;
      last_message: string | null; last_role: string | null; last_message_at: Date; last_customer_message_at: Date | null;
    }[]
  >`
    select c.id, c.channel, c.title, c.contact_name, c.contact_phone, c.lead_id, l.name as lead_name, c.mode, c.status,
           c.needs_attention, c.unread_count, c.assigned_to, p.full_name as assignee_name,
           m.content as last_message, m.role as last_role, c.last_message_at, c.last_customer_message_at
    from app.conversations c
    left join app.leads l on l.id = c.lead_id
    left join app.profiles p on p.user_id = c.assigned_to
    left join lateral (
      select content, role from app.messages where conversation_id = c.id order by created_at desc, seq desc limit 1
    ) m on true
    where c.tenant_id = ${actor.tenantId} and c.channel <> 'dashboard'
      and c.status = ${q.status ?? "open"}
      ${q.channel ? tx`and c.channel = ${q.channel}` : tx``}
      ${q.filter === "attention" ? tx`and c.needs_attention` : tx``}
      ${q.filter === "unread" ? tx`and c.unread_count > 0` : tx``}
      ${q.filter === "mine" ? tx`and c.assigned_to = ${actor.user.userId}` : tx``}
    order by c.needs_attention desc, c.last_message_at desc
    limit 200`);
  return rows.map((r) => ({
    id: r.id,
    channel: r.channel,
    title: r.title,
    contactName: r.contact_name,
    contactPhone: r.contact_phone,
    leadId: r.lead_id,
    leadName: r.lead_name,
    mode: r.mode,
    status: r.status,
    needsAttention: r.needs_attention,
    unreadCount: r.unread_count,
    assignedTo: r.assigned_to,
    assigneeName: r.assignee_name,
    lastMessage: r.last_message ? r.last_message.slice(0, 160) : null,
    lastMessageRole: r.last_role,
    lastMessageAt: r.last_message_at.toISOString(),
    lastCustomerMessageAt: r.last_customer_message_at?.toISOString() ?? null,
  }));
}

export async function inboxCounts(actor: Actor): Promise<{ open: number; attention: number; unread: number }> {
  const [r] = await withUserTx(actor.user, (tx) => tx<{ open: number; attention: number; unread: number }[]>`
    select count(*)::int as open,
           count(*) filter (where needs_attention)::int as attention,
           count(*) filter (where unread_count > 0)::int as unread
    from app.conversations where tenant_id = ${actor.tenantId} and channel <> 'dashboard' and status = 'open'`);
  return r;
}

export async function getThread(actor: Actor, id: string, markRead = true) {
  return withUserTx(actor.user, async (tx) => {
    const [conv] = await tx<{ id: string; channel: string; mode: string; status: string; last_customer_message_at: Date | null }[]>`
      select id, channel, mode, status, last_customer_message_at from app.conversations
      where tenant_id = ${actor.tenantId} and id = ${id} and channel <> 'dashboard'`;
    if (!conv) throw notFound("Conversation");
    if (markRead) await tx`update app.conversations set unread_count = 0 where id = ${id}`;
    const msgs = await tx<
      { id: string; role: InboxMessage["role"]; content: string; sources: ChatSource[]; outcome: string; author: string | null; delivery_status: string | null; created_at: Date }[]
    >`
      select m.id, m.role, m.content, m.sources, m.outcome, p.full_name as author, m.delivery_status, m.created_at
      from app.messages m left join app.profiles p on p.user_id = m.author_user_id
      where m.tenant_id = ${actor.tenantId} and m.conversation_id = ${id}
      order by m.created_at asc, m.seq asc limit 500`;
    return {
      canSendFreeText: conv.channel !== "whatsapp" || withinServiceWindow(conv.last_customer_message_at),
      messages: msgs.map<InboxMessage>((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        sources: m.sources,
        outcome: m.outcome,
        authorName: m.author,
        deliveryStatus: m.delivery_status,
        createdAt: m.created_at.toISOString(),
      })),
    };
  });
}

/** Staff reply. Replying takes the conversation over from the bot (mode = human). */
export async function replyToConversation(actor: Actor, id: string, text: string): Promise<InboxMessage> {
  return withUserTx(actor.user, async (tx) => {
    const [conv] = await tx<{ id: string; channel: string; status: string; last_customer_message_at: Date | null }[]>`
      select id, channel, status, last_customer_message_at from app.conversations
      where tenant_id = ${actor.tenantId} and id = ${id} and channel <> 'dashboard' for update`;
    if (!conv) throw notFound("Conversation");
    if (conv.channel === "whatsapp" && !withinServiceWindow(conv.last_customer_message_at)) {
      throw conflict(
        "WhatsApp only allows free-text replies within 24 hours of the customer's last message. Use an approved template from Automations instead.",
      );
    }
    const [m] = await tx<{ id: string; created_at: Date }[]>`
      insert into app.messages (tenant_id, conversation_id, role, content, author_user_id, outcome, sources, delivery_status)
      values (${actor.tenantId}, ${id}, 'agent', ${text}, ${actor.user.userId}, 'human', ${jsonb([])},
              ${conv.channel === "whatsapp" ? "queued" : null})
      returning id, created_at`;
    await tx`
      update app.conversations set mode = 'human', status = 'open', needs_attention = false, unread_count = 0,
        assigned_to = coalesce(assigned_to, ${actor.user.userId}), message_count = message_count + 1, last_message_at = now()
      where id = ${id}`;
    if (conv.channel === "whatsapp") {
      await enqueueJob(tx, {
        tenantId: actor.tenantId,
        type: "whatsapp.send_text",
        payload: { messageId: m.id },
        idempotencyKey: `wasend:${m.id}`,
        priority: 10,
      });
    }
    return {
      id: m.id,
      role: "agent",
      content: text,
      sources: [],
      outcome: "human",
      authorName: null,
      deliveryStatus: conv.channel === "whatsapp" ? "queued" : null,
      createdAt: m.created_at.toISOString(),
    };
  });
}

export async function updateConversation(
  actor: Actor,
  id: string,
  patch: { mode?: "bot" | "human"; status?: "open" | "closed"; assignedTo?: string | null; needsAttention?: boolean },
): Promise<void> {
  await withUserTx(actor.user, async (tx) => {
    if (patch.assignedTo) {
      const ok = await tx`select 1 from app.tenant_members where tenant_id = ${actor.tenantId} and user_id = ${patch.assignedTo}`;
      if (!ok.length) throw notFound("Team member");
    }
    const rows = await tx`
      update app.conversations set
        mode = coalesce(${patch.mode ?? null}, mode),
        status = coalesce(${patch.status ?? null}, status),
        assigned_to = case when ${patch.assignedTo !== undefined} then ${patch.assignedTo ?? null}::uuid else assigned_to end,
        needs_attention = case when ${patch.status === "closed"} then false else coalesce(${patch.needsAttention ?? null}, needs_attention) end
      where tenant_id = ${actor.tenantId} and id = ${id} and channel <> 'dashboard'
      returning id`;
    if (!rows.length) throw notFound("Conversation");
    await audit(tx, {
      tenantId: actor.tenantId,
      actorUserId: actor.user.userId,
      actorType: "user",
      action: "conversation.update",
      entityType: "conversation",
      entityId: id,
      ipHash: actor.ipHash,
      metadata: patch,
    });
  });
}
