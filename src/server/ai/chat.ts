import { env } from "../config/env";
import { withServiceTx, withUserTx, type Db, type DbUser, jsonb } from "../db/client";
import { badRequest, notFound, serviceUnavailable, validationError } from "../http/errors";
import { logger, errorInfo } from "../observability/logger";
import { checkRateLimit } from "../ratelimit/limiter";
import { tooManyRequests } from "../http/errors";
import { consumeQuota } from "../services/context";
import {
  buildSystemPrompt,
  extractiveFallback,
  inferSources,
  isSafeWithoutSources,
  noInformationReply,
  processCitations,
  suggestsHandoff,
} from "./prompt";
import { estimateCostUsd, generate, isChatConfigured } from "./registry";
import { retrieve, toChatSources } from "./retrieval";
import { AiNotConfiguredError, type ChatTurn } from "./types";
import type { ChatOutcome, ChatReply, ChatSource, PlanLimits } from "@/lib/types";

/**
 * Chat orchestration for both the dashboard assistant (authenticated, RLS) and the
 * public website widget (anonymous, service context scoped by tenant).
 *
 * Request flow (three short DB phases; no transaction is held open during the LLM call):
 *   1. prepare  - quota, conversation ownership check, history, hybrid retrieval
 *   2. generate - LLM with retries, circuit breaker and provider fallback
 *   3. persist  - store both messages, usage and cost
 * If every provider fails we return an extractive answer built from retrieved text
 * (outcome "degraded") instead of an error, so the widget keeps working.
 */

export interface AiSettingsRow {
  assistant_name: string;
  system_instructions: string;
  fallback_behavior: "handoff" | "general";
  temperature: string;
  max_answer_tokens: number;
  retrieval_top_k: number;
  min_similarity: string;
  lead_capture_enabled: boolean;
  business_name: string;
}

export interface ChatParams {
  tenantId: string;
  limits: PlanLimits;
  channel: "widget" | "dashboard" | "whatsapp";
  message: string;
  conversationId?: string;
  /** Widget visitor id, or the customer's WhatsApp id (phone) for the whatsapp channel. */
  visitorId?: string;
  /** The user's message is already stored (WhatsApp inbound): answer it, don't insert again. */
  existingUserMessageId?: string;
  /** Present for dashboard (authenticated) chats. */
  user?: DbUser;
}

function runner(user: DbUser | undefined) {
  return <T>(fn: (tx: Db) => Promise<T>) => (user ? withUserTx(user, fn) : withServiceTx(fn));
}

export async function loadAiSettings(db: Db, tenantId: string): Promise<AiSettingsRow> {
  const rows = await db<AiSettingsRow[]>`
    select s.assistant_name, s.system_instructions, s.fallback_behavior, s.temperature::text,
           s.max_answer_tokens, s.retrieval_top_k, s.min_similarity::text, s.lead_capture_enabled,
           t.name as business_name
    from app.ai_settings s join app.tenants t on t.id = s.tenant_id
    where s.tenant_id = ${tenantId}`;
  if (!rows[0]) throw notFound("AI settings");
  return rows[0];
}

export async function chat(params: ChatParams): Promise<ChatReply> {
  const e = env();
  const message = params.message.trim();
  if (!message) throw badRequest("Message is empty");
  if (message.length > e.AI_MAX_INPUT_CHARS) {
    throw validationError([{ path: "message", message: `Message must be at most ${e.AI_MAX_INPUT_CHARS} characters` }]);
  }
  if ((params.channel === "widget" || params.channel === "whatsapp") && !params.visitorId) {
    throw badRequest("visitorId is required");
  }

  // Human takeover: while staff own a customer conversation, store the customer's
  // message for the inbox and let a person answer (no AI call, no AI quota).
  if (params.conversationId && params.channel === "widget" && !params.existingUserMessageId) {
    const human = await withServiceTx(async (tx) => {
      const [c] = await tx<{ id: string; mode: string }[]>`
        select id, mode from app.conversations
        where tenant_id = ${params.tenantId} and id = ${params.conversationId!} and channel = 'widget'
          and visitor_id = ${params.visitorId!} and status = 'open'`;
      if (!c || c.mode !== "human") return null;
      const [m] = await tx<{ id: string }[]>`
        insert into app.messages (tenant_id, conversation_id, role, content, outcome)
        values (${params.tenantId}, ${c.id}, 'user', ${message}, 'human') returning id`;
      await tx`update app.conversations set message_count = message_count + 1, last_message_at = now(),
                 last_customer_message_at = now(), unread_count = unread_count + 1
               where id = ${c.id}`;
      return { conversationId: c.id, messageId: m.id };
    });
    if (human) {
      return { ...human, answer: "", sources: [], outcome: "human", offerLeadCapture: false };
    }
  }

  // Per-user daily cap for authenticated users (protects tenants from one runaway user).
  if (params.user) {
    const d = await checkRateLimit("ai_user_daily", params.user.userId);
    if (!d.allowed) throw tooManyRequests(Math.ceil(d.retryAfterMs / 1000));
  }

  const run = runner(params.user);

  // ---- Phase 1: prepare -----------------------------------------------------
  const prep = await run(async (tx) => {
    await consumeQuota(
      tx,
      params.tenantId,
      "ai_messages",
      1,
      params.limits.ai_messages_per_month,
      "The monthly AI message limit for this business has been reached.",
    );
    const settings = await loadAiSettings(tx, params.tenantId);

    let conversationId = params.conversationId ?? null;
    let history: ChatTurn[] = [];
    if (conversationId) {
      const conv = await tx<{ id: string; visitor_id: string | null; user_id: string | null }[]>`
        select id, visitor_id, user_id from app.conversations
        where tenant_id = ${params.tenantId} and id = ${conversationId} and channel = ${params.channel}`;
      const c = conv[0];
      // Widget visitors may only continue their own conversation (prevents reading
      // someone else's chat by guessing an id).
      const owned =
        c && (params.channel === "dashboard" ? c.user_id === params.user?.userId : c.visitor_id === params.visitorId);
      if (!owned) {
        conversationId = null;
      } else {
        const rows = await tx<{ role: "user" | "assistant" | "agent"; content: string }[]>`
          select role, content from (
            select role, content, created_at, seq from app.messages
            where tenant_id = ${params.tenantId} and conversation_id = ${conversationId}
              and (${params.existingUserMessageId ?? null}::uuid is null or id <> ${params.existingUserMessageId ?? null}::uuid)
            order by created_at desc, seq desc limit ${e.AI_HISTORY_MESSAGES}
          ) m order by created_at asc, seq asc`;
        // Staff replies count as the business's side of the conversation.
        history = rows.map((r) => ({ role: r.role === "user" ? "user" : "assistant", content: r.content.slice(0, 2000) }));
      }
    }

    // Use recent user turns to make follow-up questions ("and on Sunday?") retrievable.
    const lastUser = [...history].reverse().find((h) => h.role === "user")?.content ?? "";
    const retrievalQuery = message.length < 60 && lastUser ? `${lastUser.slice(0, 200)} ${message}` : message;
    const retrieval = await retrieve(tx, params.tenantId, retrievalQuery, {
      topK: settings.retrieval_top_k,
      minSimilarity: Number(settings.min_similarity),
    });
    return { settings, conversationId, history, retrieval };
  });

  const sources: ChatSource[] = toChatSources(prep.retrieval.chunks);

  // ---- Phase 2: generate ----------------------------------------------------
  let answer: string;
  let outcome: ChatOutcome;
  let provider: string | null = null;
  let model: string | null = null;
  let promptTokens = 0;
  let completionTokens = 0;
  let latencyMs = 0;
  let cited: ChatSource[] = [];
  let errorCode: string | null = null;

  if (!isChatConfigured()) {
    answer = extractiveFallback(sources);
    outcome = "degraded";
    errorCode = "not_configured";
  } else {
    try {
      const system = buildSystemPrompt(
        {
          businessName: prep.settings.business_name,
          assistantName: prep.settings.assistant_name,
          systemInstructions: prep.settings.system_instructions,
          fallbackBehavior: prep.settings.fallback_behavior,
        },
        prep.retrieval.chunks.map((c, i) => ({ index: i + 1, title: c.title, content: c.content, page: c.page })),
      );
      const result = await generate({
        system,
        messages: [...prep.history, { role: "user", content: message }],
        maxTokens: prep.settings.max_answer_tokens,
        temperature: Number(prep.settings.temperature),
      });
      provider = result.provider;
      model = result.model;
      promptTokens = result.promptTokens;
      completionTokens = result.completionTokens;
      latencyMs = result.latencyMs;

      if (result.finishReason === "refusal") {
        answer = "Sorry, I can't help with that request. Is there something else about our products or services I can help with?";
        outcome = "refused";
      } else if (!result.text) {
        answer = extractiveFallback(sources);
        outcome = "degraded";
        errorCode = "empty_response";
      } else {
        const processed = processCitations(result.text, sources);
        answer = processed.text.slice(0, 6000);
        cited = processed.cited;
        // Some models answer correctly but omit [n] markers: attribute sources whose text
        // clearly overlaps the answer (shared numbers / distinctive words), never at random.
        if (cited.length === 0 && sources.length && !suggestsHandoff(answer)) {
          cited = inferSources(answer, sources, prep.retrieval.chunks.map((c) => c.content));
        }
        outcome = sources.length === 0 ? "no_context" : "ok";
        // Nothing was retrieved, so a factual answer can only be made up.
        // ("general" mode explicitly allows labelled general information.)
        if (
          outcome === "no_context" &&
          prep.settings.fallback_behavior === "handoff" &&
          !isSafeWithoutSources({
            answer,
            message,
            assistantName: prep.settings.assistant_name,
            instructions: prep.settings.system_instructions,
            history: prep.history.map((h) => h.content),
          })
        ) {
          logger.warn({ model, channel: params.channel }, "ungrounded_answer_replaced");
          answer = noInformationReply(message);
        }
      }
    } catch (err) {
      if (err instanceof AiNotConfiguredError) throw serviceUnavailable("The AI assistant is not configured");
      logger.error({ err: errorInfo(err) }, "chat_generation_failed_using_extractive_fallback");
      answer = extractiveFallback(sources);
      outcome = "degraded";
      errorCode = (err as Error).name ?? "error";
    }
  }
  if (outcome === "degraded") cited = sources.slice(0, 2);

  const offerLeadCapture =
    prep.settings.lead_capture_enabled &&
    (outcome === "no_context" || outcome === "degraded" || suggestsHandoff(answer));

  // ---- Phase 3: persist -----------------------------------------------------
  const persisted = await run(async (tx) => {
    let conversationId = prep.conversationId;
    const customerFacing = params.channel !== "dashboard";
    if (!conversationId) {
      const [c] = await tx<{ id: string }[]>`
        insert into app.conversations (tenant_id, channel, visitor_id, user_id, title)
        values (${params.tenantId}, ${params.channel}, ${params.visitorId ?? null}, ${params.user?.userId ?? null},
                ${message.slice(0, 120)})
        returning id`;
      conversationId = c.id;
    }
    if (!params.existingUserMessageId) {
      await tx`
        insert into app.messages (tenant_id, conversation_id, role, content)
        values (${params.tenantId}, ${conversationId}, 'user', ${message})`;
    }
    const [m] = await tx<{ id: string }[]>`
      insert into app.messages (tenant_id, conversation_id, role, content, sources, provider, model,
                                prompt_tokens, completion_tokens, latency_ms, outcome)
      values (${params.tenantId}, ${conversationId}, 'assistant', ${answer}, ${jsonb(cited)},
              ${provider}, ${model}, ${promptTokens}, ${completionTokens}, ${latencyMs}, ${outcome})
      returning id`;
    await tx`
      update app.conversations set
        message_count = message_count + ${params.existingUserMessageId ? 1 : 2},
        last_message_at = now(),
        last_customer_message_at = case when ${customerFacing} then now() else last_customer_message_at end,
        needs_attention = needs_attention or ${customerFacing && offerLeadCapture},
        status = case when ${params.channel === "widget"} then 'open' else status end,
        unread_count = unread_count + ${params.channel === "widget" ? 1 : 0}
      where tenant_id = ${params.tenantId} and id = ${conversationId}`;
    if (provider) {
      await tx`
        insert into app.ai_usage (tenant_id, user_id, kind, provider, model, prompt_tokens, completion_tokens,
                                  cost_usd, latency_ms, success, error_code)
        values (${params.tenantId}, ${params.user?.userId ?? null}, 'chat', ${provider}, ${model ?? "unknown"},
                ${promptTokens}, ${completionTokens}, ${estimateCostUsd(promptTokens, completionTokens)},
                ${latencyMs}, ${outcome !== "degraded"}, ${errorCode})`;
    } else if (errorCode) {
      await tx`
        insert into app.ai_usage (tenant_id, user_id, kind, provider, model, success, error_code)
        values (${params.tenantId}, ${params.user?.userId ?? null}, 'chat', 'none', 'none', false, ${errorCode})`;
    }
    return { conversationId, messageId: m.id };
  });

  return {
    conversationId: persisted.conversationId,
    messageId: persisted.messageId,
    answer,
    sources: cited,
    outcome,
    offerLeadCapture,
  };
}

export async function listConversations(user: DbUser, tenantId: string, limit = 50) {
  return withUserTx(user, (tx) => tx<
    { id: string; channel: string; title: string; message_count: number; lead_id: string | null; last_message_at: Date; created_at: Date }[]
  >`
    select id, channel, title, message_count, lead_id, last_message_at, created_at
    from app.conversations where tenant_id = ${tenantId}
    order by last_message_at desc limit ${limit}`);
}

export async function getConversationMessages(user: DbUser, tenantId: string, conversationId: string) {
  return withUserTx(user, async (tx) => {
    const conv = await tx`select id from app.conversations where tenant_id = ${tenantId} and id = ${conversationId}`;
    if (!conv.length) throw notFound("Conversation");
    return tx<
      { id: string; role: string; content: string; sources: ChatSource[]; outcome: string; model: string | null; created_at: Date }[]
    >`
      select id, role, content, sources, outcome, model, created_at from app.messages
      where tenant_id = ${tenantId} and conversation_id = ${conversationId}
      order by created_at asc, seq asc limit 500`;
  });
}

/** Widget: fetch the visitor's own conversation history. */
export async function getVisitorMessages(tenantId: string, conversationId: string, visitorId: string) {
  return withServiceTx(async (tx) => {
    const conv = await tx`
      select id from app.conversations
      where tenant_id = ${tenantId} and id = ${conversationId} and channel = 'widget' and visitor_id = ${visitorId}`;
    if (!conv.length) return [];
    return tx<{ id: string; role: string; content: string; sources: ChatSource[]; created_at: Date }[]>`
      select id, role, content, sources, created_at from app.messages
      where tenant_id = ${tenantId} and conversation_id = ${conversationId}
      order by created_at asc, seq asc limit 200`;
  });
}
