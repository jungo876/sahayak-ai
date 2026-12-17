import { beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";

// Regression tests for the 2026-12-18 audit:
//  - the WhatsApp webhook must stream its body with a hard cap (it is unauthenticated
//    until the signature is checked), and compare the verify token in constant time;
//  - the page proxy must apply the same request-id sanitising as the API routes.

const VERIFY_TOKEN = "verify-token-for-unit-tests";
type Handler = (req: NextRequest, seg: { params: Promise<Record<string, string>> }) => Promise<Response>;
let GET: Handler;
let POST: Handler;
let proxy: (req: NextRequest) => Promise<Response>;

beforeAll(async () => {
  process.env.WHATSAPP_APP_SECRET = "app-secret-for-unit-tests";
  process.env.WHATSAPP_VERIFY_TOKEN = VERIFY_TOKEN;
  const mod = await import("@/app/api/v1/webhooks/whatsapp/route");
  GET = mod.GET as unknown as Handler;
  POST = mod.POST as unknown as Handler;
  ({ proxy } = await import("@/proxy"));
});

const seg = { params: Promise.resolve({}) };

/** A body that never ends: reading it to completion would hang forever. */
function endlessBody(): ReadableStream<Uint8Array> {
  const chunk = new Uint8Array(64 * 1024).fill(0x61);
  return new ReadableStream({
    pull(controller) {
      controller.enqueue(chunk);
    },
  });
}

describe("WhatsApp webhook body limit", () => {
  it("rejects an endless chunked body with 413 instead of buffering it", async () => {
    const req = new NextRequest("http://localhost:3000/api/v1/webhooks/whatsapp", {
      method: "POST",
      body: endlessBody(),
      headers: { "content-type": "application/json", "x-hub-signature-256": "sha256=00" },
      // Required by undici for streamed request bodies.
      duplex: "half",
    } as NonNullable<ConstructorParameters<typeof NextRequest>[1]> & { duplex: "half" });
    const res = await POST(req, seg);
    expect(res.status).toBe(413);
  }, 10_000);

  it("rejects a declared Content-Length over the limit before reading", async () => {
    const req = new NextRequest("http://localhost:3000/api/v1/webhooks/whatsapp", {
      method: "POST",
      body: "{}",
      headers: { "content-type": "application/json", "content-length": String(600 * 1024) },
    });
    const res = await POST(req, seg);
    expect(res.status).toBe(413);
  });

  it("still rejects a small body with a bad signature", async () => {
    const req = new NextRequest("http://localhost:3000/api/v1/webhooks/whatsapp", {
      method: "POST",
      body: JSON.stringify({ entry: [] }),
      headers: { "content-type": "application/json", "x-hub-signature-256": "sha256=deadbeef" },
    });
    const res = await POST(req, seg);
    expect(res.status).toBe(403);
  });
});

describe("WhatsApp webhook subscription check", () => {
  const verifyUrl = (token: string) =>
    `http://localhost:3000/api/v1/webhooks/whatsapp?hub.mode=subscribe&hub.challenge=12345&hub.verify_token=${encodeURIComponent(token)}`;

  it("echoes the challenge for the right token", async () => {
    const res = await GET(new NextRequest(verifyUrl(VERIFY_TOKEN)), seg);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("12345");
  });

  it("refuses a wrong token of the same length and of a different length", async () => {
    const sameLength = "x".repeat(VERIFY_TOKEN.length);
    expect((await GET(new NextRequest(verifyUrl(sameLength)), seg)).status).toBe(403);
    expect((await GET(new NextRequest(verifyUrl("short")), seg)).status).toBe(403);
  });

  it("refuses a request without a token", async () => {
    const res = await GET(new NextRequest("http://localhost:3000/api/v1/webhooks/whatsapp?hub.mode=subscribe"), seg);
    expect(res.status).toBe(403);
  });
});

describe("page proxy request id", () => {
  async function proxied(requestId: string): Promise<string | null> {
    // Without Supabase settings the proxy skips the session refresh (no network).
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    try {
      const res = await proxy(new NextRequest("http://localhost:3000/pricing", { headers: { "x-request-id": requestId } }));
      return res.headers.get("x-request-id");
    } finally {
      process.env.NEXT_PUBLIC_SUPABASE_URL = url;
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = key;
    }
  }

  it("keeps a well-formed id", async () => {
    expect(await proxied("req-1234abcd")).toBe("req-1234abcd");
  });

  it("replaces an id with unsafe characters or excessive length", async () => {
    const injected = await proxied("abc def <script>");
    expect(injected).not.toContain("<script>");
    expect(injected).toMatch(/^[0-9a-f-]{36}$/);
    const long = await proxied("a".repeat(500));
    expect(long).toMatch(/^[0-9a-f-]{36}$/);
  });
});
