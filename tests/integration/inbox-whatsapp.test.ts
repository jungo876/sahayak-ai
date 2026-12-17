import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withServiceTx } from "@/server/db/client";
import { runJobsOnce } from "@/server/jobs/runner";
import { resetAiRegistry, setAiRegistryForTests } from "@/server/ai/registry";
import { LocalHashEmbeddings } from "@/server/ai/providers/local-hash";
import { setWhatsAppProviderForTests, type WhatsAppProvider } from "@/server/notifications/whatsapp";
import { handleInboundMessage, parseInboundMessages } from "@/server/services/whatsapp-inbound";
import { connectWhatsApp } from "@/server/services/channels";
import { getThread, inboxCounts, listInbox, replyToConversation, updateConversation } from "@/server/services/inbox";
import { chat } from "@/server/ai/chat";
import { createAppointment, listAppointments, updateAppointment } from "@/server/services/appointments";
import { importLeadsCsv, mapHeaders, parseCsv } from "@/server/services/import";
import { listLeads } from "@/server/services/leads";
import { appointmentSchema, channelAccountSchema } from "@/lib/validation";
import type { ChatRequest, ChatResult, LlmProvider } from "@/server/ai/types";
import { UpstreamError } from "@/server/resilience";
import { cleanupFixtures, closeAll } from "../helpers/fixtures";
import { actorFor, cleanupTestPlans, makeBusiness, setPlanLimits } from "../helpers/actors";

class FakeLlm implements LlmProvider {
  readonly name = "fake";
  readonly model = "fake-1";
  calls: ChatRequest[] = [];
  async chat(req: ChatRequest): Promise<ChatResult> {
    this.calls.push(req);
    return { text: "We are open 9am to 7pm.", provider: this.name, model: this.model, promptTokens: 10, completionTokens: 8, finishReason: "stop" };
  }
}

class CapturingWhatsApp implements WhatsAppProvider {
  readonly name = "capture";
  texts: Array<{ to: string; body: string; from?: string }> = [];
  async sendTemplate() {
    return { providerMessageId: "tpl", delivered: true };
  }
  async sendText(msg: { to: string; body: string; fromPhoneNumberId?: string }) {
    this.texts.push({ to: msg.to, body: msg.body, from: msg.fromPhoneNumberId });
    return { providerMessageId: `wamid.out.${this.texts.length}`, delivered: true };
  }
}

const drain = async () => {
  for (let i = 0; i < 10; i++) if ((await runJobsOnce({ maxJobs: 100 })).processed === 0) return;
};

function inbound(phoneNumberId: string, from: string, id: string, body: string, name = "Ravi Kumar") {
  return {
    entry: [{ changes: [{ value: {
      metadata: { phone_number_id: phoneNumberId },
      contacts: [{ wa_id: from, profile: { name } }],
      messages: [{ id, from, timestamp: "1800000000", type: "text", text: { body } }],
    } }] }],
  };
}

type Biz = Awaited<ReturnType<typeof makeBusiness>>;

describe("two-way WhatsApp + shared inbox", () => {
  let a: Biz;
  let b: Biz;
  const llm = new FakeLlm();
  const wa = new CapturingWhatsApp();
  const PNID_A = `9${Date.now()}`.slice(0, 15);
  const CUSTOMER = "919876500001";

  beforeAll(async () => {
    setAiRegistryForTests({ chat: [llm], embeddings: new LocalHashEmbeddings(256) });
    setWhatsAppProviderForTests(wa);
    a = await makeBusiness("wa-a");
    b = await makeBusiness("wa-b");
    await setPlanLimits(a.tenantId, { whatsapp_enabled: true });
    const owner = await actorFor(a.owner, a.tenantId, "owner");
    await connectWhatsApp(owner, channelAccountSchema.parse({ phoneNumberId: PNID_A, displayPhone: "9876500000" }));
    // No documents here, so the fake model's answer must come from the owner's own instructions.
    await withServiceTx((tx) => tx`
      update app.ai_settings set system_instructions = 'Opening hours: 9am to 7pm.' where tenant_id = ${a.tenantId}`);
  });
  afterAll(async () => {
    setWhatsAppProviderForTests(undefined);
    resetAiRegistry();
    await cleanupFixtures();
    await cleanupTestPlans();
  });

  it("connecting a number requires a WhatsApp plan and is unique across businesses", async () => {
    await expect(connectWhatsApp(b.ownerActor, channelAccountSchema.parse({ phoneNumberId: "12345678" }))).rejects.toMatchObject({ status: 409 });
    await setPlanLimits(b.tenantId, { whatsapp_enabled: true });
    const bOwner = await actorFor(b.owner, b.tenantId, "owner");
    await expect(connectWhatsApp(bOwner, channelAccountSchema.parse({ phoneNumberId: PNID_A }))).rejects.toMatchObject({ status: 409 });
  });

  it("parses Meta payloads including non-text messages", () => {
    const msgs = parseInboundMessages({
      entry: [{ changes: [{ value: { metadata: { phone_number_id: "1" }, messages: [
        { id: "a", from: "919999999999", type: "image" },
        { id: "b", from: "bad!", type: "text", text: { body: "x" } },
      ] } }] }],
    });
    expect(msgs).toHaveLength(1);
    expect(msgs[0].text).toContain("image");
  });

  it("routes an inbound message to the right business, creates a lead and the AI replies on WhatsApp", async () => {
    const [m] = parseInboundMessages(inbound(PNID_A, CUSTOMER, "wamid.in.1", "What are your timings?"));
    const r = await handleInboundMessage(m);
    expect(r?.tenantId).toBe(a.tenantId);
    expect(r?.leadId).toBeTruthy();
    expect(r?.botReplyQueued).toBe(true);
    await drain();
    expect(wa.texts.at(-1)).toMatchObject({ to: CUSTOMER, body: "We are open 9am to 7pm.", from: PNID_A });

    const items = await listInbox(a.memberActor);
    const conv = items.find((i) => i.contactPhone === `+${CUSTOMER}`)!;
    expect(conv).toMatchObject({ channel: "whatsapp", mode: "bot", contactName: "Ravi Kumar", leadName: "Ravi Kumar" });
    const thread = await getThread(a.memberActor, conv.id);
    expect(thread.messages.map((x) => x.role)).toEqual(["user", "assistant"]);
    expect(thread.messages[1].deliveryStatus).toBe("sent");
    const leads = await listLeads(a.ownerActor, { limit: 50, source: "whatsapp" });
    expect(leads.items.some((l) => l.phone === `+${CUSTOMER}`)).toBe(true);
  });

  it("deduplicates Meta webhook retries", async () => {
    const before = wa.texts.length;
    const [m] = parseInboundMessages(inbound(PNID_A, CUSTOMER, "wamid.in.1", "What are your timings?"));
    const r = await handleInboundMessage(m);
    expect(r?.messageId).toBeNull();
    await drain();
    expect(wa.texts.length).toBe(before);
  });

  it("still delivers the AI reply when the first send fails transiently (job retry)", async () => {
    // Regression (2026-12-18 audit): the reply was stored before sending, so on retry the
    // "already answered" guard returned early and the customer never got a reply.
    class FlakyWhatsApp extends CapturingWhatsApp {
      failuresLeft = 1;
      override async sendText(msg: { to: string; body: string; fromPhoneNumberId?: string }) {
        if (this.failuresLeft-- > 0) throw new UpstreamError("Meta Cloud API 503", 503, true);
        this.texts.push({ to: msg.to, body: msg.body, from: msg.fromPhoneNumberId });
        // Own id space: message external ids are unique per business.
        return { providerMessageId: `wamid.flaky.${this.texts.length}`, delivered: true };
      }
    }
    const flaky = new FlakyWhatsApp();
    setWhatsAppProviderForTests(flaky);
    try {
      const customer = "919876500077";
      const callsBefore = llm.calls.length;
      const [m] = parseInboundMessages(inbound(PNID_A, customer, "wamid.in.flaky.1", "What are your timings?", "Asha Rao"));
      expect((await handleInboundMessage(m))?.botReplyQueued).toBe(true);
      await drain(); // first attempt: send throws, job is re-queued with backoff
      expect(flaky.texts).toHaveLength(0);
      await withServiceTx((tx) => tx`
        update app.jobs set run_at = now()
        where tenant_id = ${a.tenantId} and type = 'whatsapp.reply' and status = 'queued'`);
      await drain(); // retry
      expect(flaky.texts).toHaveLength(1);
      expect(flaky.texts[0]).toMatchObject({ to: customer, body: "We are open 9am to 7pm." });
      // The answer is generated once (no second AI call, no second message).
      expect(llm.calls.length).toBe(callsBefore + 1);
      const conv = (await listInbox(a.memberActor)).find((i) => i.contactPhone === `+${customer}`)!;
      const thread = await getThread(a.memberActor, conv.id);
      expect(thread.messages.map((x) => x.role)).toEqual(["user", "assistant"]);
      expect(thread.messages[1].deliveryStatus).toBe("sent");
    } finally {
      setWhatsAppProviderForTests(wa);
    }
  });

  it("ignores messages to numbers not connected to any business", async () => {
    const [m] = parseInboundMessages(inbound("555000111", CUSTOMER, "wamid.x", "hi"));
    expect(await handleInboundMessage(m)).toBeNull();
  });

  it("staff takeover: agent reply is delivered and the bot stops answering", async () => {
    const conv = (await listInbox(a.memberActor)).find((i) => i.contactPhone === `+${CUSTOMER}`)!;
    await replyToConversation(a.memberActor, conv.id, "Hi Ravi, this is Meera from the clinic.");
    await drain();
    expect(wa.texts.at(-1)?.body).toBe("Hi Ravi, this is Meera from the clinic.");
    const callsBefore = llm.calls.length;
    const [m] = parseInboundMessages(inbound(PNID_A, CUSTOMER, "wamid.in.2", "Can I come at 5?"));
    const r = await handleInboundMessage(m);
    expect(r?.botReplyQueued).toBe(false);
    await drain();
    expect(llm.calls.length).toBe(callsBefore);
    const counts = await inboxCounts(a.memberActor);
    expect(counts.unread).toBeGreaterThanOrEqual(1);
    // Hand back to the bot: next message is answered again.
    await updateConversation(a.memberActor, conv.id, { mode: "bot" });
    const [m3] = parseInboundMessages(inbound(PNID_A, CUSTOMER, "wamid.in.3", "Do you take cards?"));
    await handleInboundMessage(m3);
    await drain();
    expect(llm.calls.length).toBe(callsBefore + 1);
    // Agent message appears to the model as the business's side of the conversation.
    expect(llm.calls.at(-1)!.messages.some((t) => t.role === "assistant" && t.content.includes("Meera"))).toBe(true);
  });

  it("refuses free-text replies outside WhatsApp's 24-hour window", async () => {
    const conv = (await listInbox(a.memberActor)).find((i) => i.contactPhone === `+${CUSTOMER}`)!;
    await withServiceTx((tx) => tx`update app.conversations set last_customer_message_at = now() - interval '25 hours' where id = ${conv.id}`);
    await expect(replyToConversation(a.memberActor, conv.id, "hello?")).rejects.toMatchObject({ status: 409 });
    expect((await getThread(a.memberActor, conv.id)).canSendFreeText).toBe(false);
  });

  it("inbox is tenant-isolated", async () => {
    const conv = (await listInbox(a.memberActor)).find((i) => i.contactPhone === `+${CUSTOMER}`)!;
    expect((await listInbox(b.ownerActor)).find((i) => i.id === conv.id)).toBeUndefined();
    await expect(getThread(b.ownerActor, conv.id)).rejects.toMatchObject({ status: 404 });
    await expect(replyToConversation(b.ownerActor, conv.id, "x")).rejects.toMatchObject({ status: 404 });
    await expect(updateConversation(b.ownerActor, conv.id, { status: "closed" })).rejects.toMatchObject({ status: 404 });
  });

  it("replaces an invented answer with a handoff when the business has given no such fact", async () => {
    const r = await chat({ tenantId: b.tenantId, limits: b.ownerActor.limits, channel: "widget", message: "What are your timings?", visitorId: "visitor_no_facts" });
    expect(r.outcome).toBe("no_context");
    expect(r.answer).not.toContain("9am");
    expect(r.answer).toMatch(/don't have that information/);
  });

  it("website widget: human takeover stops AI replies and the visitor sees staff messages", async () => {
    const first = await chat({ tenantId: a.tenantId, limits: a.ownerActor.limits, channel: "widget", message: "hello", visitorId: "visitor_inbox_1" });
    expect(first.outcome).not.toBe("human");
    await replyToConversation(a.memberActor, first.conversationId, "Hi! I'm Meera, how can I help?");
    const calls = llm.calls.length;
    const second = await chat({ tenantId: a.tenantId, limits: a.ownerActor.limits, channel: "widget", message: "I need an appointment", visitorId: "visitor_inbox_1", conversationId: first.conversationId });
    expect(second.outcome).toBe("human");
    expect(llm.calls.length).toBe(calls);
    const thread = await getThread(a.memberActor, first.conversationId);
    expect(thread.messages.map((m) => m.role)).toEqual(["user", "assistant", "agent", "user"]);
  });
});

afterAll(async () => {
  await cleanupTestPlans();
  await closeAll();
});

describe("appointments and CSV import", () => {
  let c: Biz;
  beforeAll(async () => {
    c = await makeBusiness("appt");
  });
  afterAll(async () => {
    await cleanupFixtures();
  });

  it("books an appointment for a lead, schedules a reminder, and reschedules", async () => {
    const leads = await importLeadsCsv(c.ownerActor, "Name,Email\nAsha Patel,asha@test.local\n");
    expect(leads.imported).toBe(1);
    const lead = (await listLeads(c.ownerActor, { limit: 5 })).items[0];
    const startsAt = new Date(Date.now() + 3 * 86_400_000).toISOString();
    const appt = await createAppointment(c.memberActor, appointmentSchema.parse({ leadId: lead.id, title: "Consultation", startsAt, durationMinutes: 30 }));
    expect(appt).toMatchObject({ customerName: "Asha Patel", customerEmail: "asha@test.local", status: "scheduled" });
    const jobs = await withServiceTx((tx) => tx<{ run_at: Date }[]>`
      select run_at from app.jobs where type = 'appointment.reminder' and payload->>'appointmentId' = ${appt.id}`);
    expect(jobs).toHaveLength(1);
    const lead24h = new Date(startsAt).getTime() - 86_400_000;
    expect(Math.abs(jobs[0].run_at.getTime() - lead24h)).toBeLessThan(120_000);

    // Fire the reminder now: it is skipped because the appointment was rescheduled.
    const moved = new Date(Date.now() + 4 * 86_400_000).toISOString();
    await updateAppointment(c.memberActor, appt.id, { startsAt: moved });
    await withServiceTx((tx) => tx`update app.jobs set run_at = now() where type = 'appointment.reminder' and payload->>'appointmentId' = ${appt.id}`);
    await drain();
    const sent = await withServiceTx((tx) => tx<{ to_address: string; subject: string }[]>`
      select to_address, subject from app.outbound_messages where tenant_id = ${c.tenantId}`);
    // Exactly one reminder: for the new time (the stale job for the old time was skipped).
    expect(sent.filter((s) => s.subject.startsWith("Reminder")).length).toBe(1);
    const list = await listAppointments(c.memberActor, { from: new Date(), to: new Date(Date.now() + 10 * 86_400_000) });
    expect(list[0].reminderSentAt).not.toBeNull();
  });

  it("parses messy CSV, maps headers, validates rows and skips duplicates", async () => {
    expect(parseCsv('a,b\r\n"x, ""y""","multi\nline"\n\n')).toEqual([["a", "b"], ['x, "y"', "multi\nline"]]);
    expect(mapHeaders(["Full Name", "Mobile Number", "E-mail", "Deal Value (INR)"])).toMatchObject({ name: 0, phone: 1, email: 2, dealValue: 3 });
    const csv = [
      "Name,Mobile,Email,Status,Deal value,Tags",
      "Kiran Rao,98765 12345,kiran@test.local,qualified,\"₹15,000\",vip;east",
      "No Contact,,,new,,",
      "Dup Email,,ASHA@test.local,new,,",
      "Kiran Again,+91 98765 12345,,new,,",
      "Bad Email,,not-an-email,new,,",
    ].join("\n");
    const r = await importLeadsCsv(c.ownerActor, csv);
    expect(r).toMatchObject({ imported: 1, skippedDuplicates: 2, totalRows: 5 });
    expect(r.errors.map((e) => e.row)).toEqual([3, 6]);
    const kiran = (await listLeads(c.ownerActor, { limit: 10, q: "Kiran" })).items[0];
    expect(kiran).toMatchObject({ status: "qualified", dealValue: 15000, phone: "+919876512345", source: "import", tags: ["vip", "east"] });
    // Imports never trigger follow-up workflows.
    const triggers = await withServiceTx((tx) => tx`select 1 from app.jobs where type = 'workflow.trigger' and payload->>'leadId' = ${kiran.id}`);
    expect(triggers).toHaveLength(0);
  });

  it("enforces lead quota and member permissions on import", async () => {
    await expect(importLeadsCsv(c.memberActor, "Name,Email\nX,x@test.local\n")).rejects.toMatchObject({ status: 403 });
    await setPlanLimits(c.tenantId, { leads_per_month: 3 });
    const owner = await actorFor(c.owner, c.tenantId, "owner");
    const rows = ["Name,Email", ...Array.from({ length: 5 }, (_, i) => `P${i},p${i}@test.local`)].join("\n");
    await expect(importLeadsCsv(owner, rows)).rejects.toMatchObject({ status: 402 });
    await expect(importLeadsCsv(owner, "Email\nx@test.local")).rejects.toMatchObject({ status: 400 });
  });
});
