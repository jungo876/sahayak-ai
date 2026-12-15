"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { CheckCircle2, X } from "lucide-react";
import { ChatWindow, type ChatMessage } from "@/components/chat/chat-window";
import type { ChatReply, ChatSource } from "@/lib/types";

function conversationIdIsEmpty(convKey: string): boolean {
  const c = storageGet(convKey);
  return !(c && /^[0-9a-f-]{36}$/.test(c));
}

function randomId(): string {
  return crypto.randomUUID().replace(/-/g, "");
}

function storageGet(k: string): string | null {
  try {
    return window.localStorage.getItem(k);
  } catch {
    return null; // third-party storage can be blocked inside iframes
  }
}
function storageSet(k: string, v: string) {
  try {
    window.localStorage.setItem(k, v);
  } catch {
    /* ignore */
  }
}

async function post<T>(path: string, widgetKey: string, widgetToken: string, body: unknown): Promise<T> {
  const res = await fetch(`/api/v1/public${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-widget-key": widgetKey, "x-widget-token": widgetToken },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
  if (!res.ok) throw new Error(data?.error?.message ?? (res.status === 429 ? "You're sending messages too quickly. Please wait a moment." : "Something went wrong"));
  return data as T;
}

const STRINGS = {
  en: {
    replies: "usually replies instantly",
    contactMe: "Contact me",
    leaveDetails: "Leave your details and we'll get back to you",
    name: "Your name",
    phone: "Phone",
    email: "Email",
    need: "What do you need help with? (optional)",
    consent: "I agree to be contacted about offers and updates.",
    send: "Send my details",
    sending: "Sending…",
    thanks: (b: string) => `Thanks! The ${b} team will contact you soon.`,
    disclaimer: "AI answers can be imperfect — please confirm important details with the business.",
    placeholder: "Type your question…",
    team: "Team",
    sentToTeam: "Sent. A team member will reply here shortly.",
    typing: "Assistant is typing",
    message: "Message",
    sendMsg: "Send",
  },
  hi: {
    replies: "आमतौर पर तुरंत जवाब देता है",
    contactMe: "मुझसे संपर्क करें",
    leaveDetails: "अपना विवरण दें, हम आपसे संपर्क करेंगे",
    name: "आपका नाम",
    phone: "फ़ोन",
    email: "ईमेल",
    need: "आपको किस चीज़ में मदद चाहिए? (वैकल्पिक)",
    consent: "मैं ऑफ़र और अपडेट के लिए संपर्क किए जाने से सहमत हूँ।",
    send: "विवरण भेजें",
    sending: "भेजा जा रहा है…",
    thanks: (b: string) => `धन्यवाद! ${b} की टीम जल्द ही आपसे संपर्क करेगी।`,
    disclaimer: "AI के उत्तर कभी-कभी अधूरे हो सकते हैं — ज़रूरी जानकारी व्यवसाय से पुष्टि करें।",
    placeholder: "अपना सवाल लिखें…",
    team: "टीम",
    sentToTeam: "भेज दिया गया। टीम का सदस्य जल्द ही यहाँ जवाब देगा।",
    typing: "सहायक लिख रहा है",
    message: "संदेश",
    sendMsg: "भेजें",
  },
} as const;

export function WidgetChat({
  widgetKey,
  widgetToken,
  businessName,
  assistantName,
  welcome,
  color,
  leadCaptureEnabled,
  language = "en",
}: {
  widgetKey: string;
  widgetToken: string;
  businessName: string;
  assistantName: string;
  welcome: string;
  color: string;
  leadCaptureEnabled: boolean;
  language?: "en" | "hi";
}) {
  const t = STRINGS[language] ?? STRINGS.en;
  const convKey = `sahayak:conv:${widgetKey}`;
  // Client-only component (see widget-loader.tsx), so reading storage at init is safe.
  const [visitorId] = useState<string>(() => {
    let v = storageGet("sahayak:visitor");
    if (!v || !/^[A-Za-z0-9_-]{8,64}$/.test(v)) {
      v = randomId();
      storageSet("sahayak:visitor", v);
    }
    return v;
  });
  const [conversationId, setConversationId] = useState<string | null>(() => {
    const c = storageGet(convKey);
    return c && /^[0-9a-f-]{36}$/.test(c) ? c : null;
  });
  const [history, setHistory] = useState<ChatMessage[]>([]);
  const [ready, setReady] = useState(() => conversationIdIsEmpty(convKey));
  const [showLead, setShowLead] = useState(false);
  const [leadDone, setLeadDone] = useState(false);
  const [leadError, setLeadError] = useState<string | null>(null);
  const [leadBusy, setLeadBusy] = useState(false);

  // Restore the visitor's previous conversation (setState happens in async callbacks).
  const [restoreFrom] = useState(conversationId);
  useEffect(() => {
    if (!restoreFrom) return;
    let cancelled = false;
    fetch(`/api/v1/public/conversations/${restoreFrom}?visitorId=${visitorId}&key=${encodeURIComponent(widgetKey)}`, {
      headers: { "x-widget-key": widgetKey, "x-widget-token": widgetToken },
    })
      .then((r) => (r.ok ? r.json() : { items: [] }))
      .then((d: { items: Array<{ id: string; role: "user" | "assistant" | "agent"; content: string; sources: ChatSource[] }> }) => {
        if (!cancelled) setHistory(d.items.map((m) => ({ id: m.id, role: m.role, content: m.content, sources: m.sources })));
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [restoreFrom, visitorId, widgetKey, widgetToken]);

  const poll = useCallback(async (): Promise<ChatMessage[] | null> => {
    if (!conversationId) return null;
    const r = await fetch(`/api/v1/public/conversations/${conversationId}?visitorId=${visitorId}&key=${encodeURIComponent(widgetKey)}`, {
      headers: { "x-widget-key": widgetKey, "x-widget-token": widgetToken },
    });
    if (!r.ok) return null;
    const d = (await r.json()) as { items: Array<{ id: string; role: "user" | "assistant" | "agent"; content: string; sources: ChatSource[] }> };
    return d.items.map((m) => ({ id: m.id, role: m.role, content: m.content, sources: m.sources }));
  }, [conversationId, visitorId, widgetKey, widgetToken]);

  const send = useCallback(
    async (message: string): Promise<ChatReply> => {
      const reply = await post<ChatReply>("/chat", widgetKey, widgetToken, { message, conversationId: conversationId ?? undefined, visitorId });
      setConversationId(reply.conversationId);
      storageSet(convKey, reply.conversationId);
      return reply;
    },
    [widgetKey, widgetToken, conversationId, visitorId, convKey],
  );

  async function submitLead(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    setLeadBusy(true);
    setLeadError(null);
    try {
      await post("/leads", widgetKey, widgetToken, {
        name: String(fd.get("name") ?? ""),
        phone: String(fd.get("phone") ?? ""),
        email: String(fd.get("email") ?? ""),
        message: String(fd.get("message") ?? ""),
        consentMarketing: fd.get("consent") === "on",
        website: String(fd.get("website") ?? ""),
        conversationId: conversationId ?? undefined,
      });
      setLeadDone(true);
    } catch (err) {
      setLeadError((err as Error).message);
    } finally {
      setLeadBusy(false);
    }
  }

  const leadPanel = leadCaptureEnabled && (showLead || leadDone) && (
    <div className="border-t border-slate-200 bg-slate-50 p-3">
      {leadDone ? (
        <p className="flex items-center gap-2 text-sm text-emerald-700" role="status">
          <CheckCircle2 className="h-4 w-4" aria-hidden /> {t.thanks(businessName)}
        </p>
      ) : (
        <form onSubmit={submitLead} className="space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-sm font-medium text-slate-800">{t.leaveDetails}</p>
            <button type="button" onClick={() => setShowLead(false)} aria-label="Close form" className="text-slate-400"><X className="h-4 w-4" /></button>
          </div>
          {leadError && <p className="text-xs text-red-600" role="alert">{leadError}</p>}
          <input name="name" required maxLength={120} placeholder={t.name} aria-label={t.name} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <div className="flex gap-2">
            <input name="phone" type="tel" maxLength={20} placeholder={t.phone} aria-label={t.phone} className="w-1/2 rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <input name="email" type="email" maxLength={254} placeholder={t.email} aria-label={t.email} className="w-1/2 rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          </div>
          <input name="message" maxLength={500} placeholder={t.need} aria-label={t.need} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <input name="website" tabIndex={-1} autoComplete="off" className="hidden" aria-hidden="true" />
          <label className="flex items-start gap-2 text-xs text-slate-600">
            <input type="checkbox" name="consent" className="mt-0.5" /> {t.consent}
          </label>
          <button type="submit" disabled={leadBusy} className="w-full rounded-lg py-2 text-sm font-medium text-white disabled:opacity-60" style={{ background: color }}>
            {leadBusy ? t.sending : t.send}
          </button>
        </form>
      )}
    </div>
  );

  return (
    <div className="flex h-screen flex-col bg-white">
      <header className="flex items-center justify-between px-4 py-3 text-white" style={{ background: color }}>
        <div>
          <p className="text-sm font-semibold">{assistantName}</p>
          <p className="text-xs opacity-80">{businessName} · {t.replies}</p>
        </div>
        {leadCaptureEnabled && !leadDone && !showLead && (
          <button onClick={() => setShowLead(true)} className="rounded-md bg-white/15 px-2 py-1 text-xs hover:bg-white/25">{t.contactMe}</button>
        )}
      </header>
      {ready ? (
        <ChatWindow
          send={send}
          welcome={welcome}
          color={color}
          initialMessages={history}
          onReply={(r) => {
            if (r.offerLeadCapture && !leadDone) setShowLead(true);
          }}
          footer={leadPanel}
          poll={conversationId ? poll : undefined}
          placeholder={t.placeholder}
          labels={{ team: t.team, sentToTeam: t.sentToTeam, typing: t.typing, message: t.message, send: t.sendMsg }}
          className="min-h-0 flex-1"
        />
      ) : (
        <div className="flex-1" />
      )}
      <p className="px-4 pb-1.5 text-center text-[10px] leading-snug text-slate-400">{t.disclaimer}</p>
    </div>
  );
}
