/**
 * Records the product walkthrough published as the project's demo page.
 *
 * Everything on screen is the real app: the embed script, RAG chat, job queue, worker, inbox,
 * appointments and pipeline. Only the clinic website around the widget is a stand-in
 * (clinic.html), and WhatsApp messages arrive through the signed webhook via `wa:simulate`
 * instead of from Meta. Nothing is edited except waiting time, which is cut.
 *
 * Needs: `npm run seed:demo`, `npm start` and `npm run worker` running, ffmpeg on PATH.
 *   DEMO_WIDGET_KEY=wk_... node demo/record.mjs      ->  .data/demo/{walkthrough.mp4,poster.jpg,chapters.json}
 * Watch the result before publishing: the model words its answers differently each time. Then copy
 * the three files into demo/ and deploy that folder as a static site.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";

const APP = process.env.APP_URL ?? "http://localhost:3000";
const KEY = process.env.DEMO_WIDGET_KEY ?? "";
const OUT = ".data/demo";
const SIZE = { width: 1280, height: 720 };
const AI_TIMEOUT = 170_000; // a local model can be slow on a cold start
if (!/^wk_[a-f0-9]{64}$/.test(KEY)) throw new Error("Set DEMO_WIDGET_KEY to the demo business's widget key");
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

/** Playwright's video has no mouse pointer, so draw one in every frame. */
function drawPointer() {
  let dot;
  addEventListener("mousemove", (e) => {
    if (!dot) {
      dot = document.createElement("div");
      dot.innerHTML = '<svg width="22" height="26" viewBox="0 0 22 26"><path d="M2 2v19l5-4.6 3.2 7.2 3.4-1.5-3.2-7.1H17z" fill="#111" stroke="#fff" stroke-width="1.6"/></svg>';
      Object.assign(dot.style, { position: "fixed", left: 0, top: 0, zIndex: 2147483647, pointerEvents: "none" });
      document.documentElement.append(dot);
    }
    dot.style.display = "block";
    dot.style.transform = `translate(${e.clientX - 2}px, ${e.clientY - 2}px)`;
  }, true);
  // Leaving the window, or entering an iframe, which draws its own.
  document.addEventListener("mouseleave", () => dot && (dot.style.display = "none"));
  addEventListener("mouseover", (e) => dot && e.target.tagName === "IFRAME" && (dot.style.display = "none"), true);
}

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: SIZE, recordVideo: { dir: OUT, size: SIZE }, timezoneId: "Asia/Kolkata" });
await context.addInitScript(drawPointer);
const page = await context.newPage();
const clinic = readFileSync(new URL("./clinic.html", import.meta.url), "utf8").replace("%WIDGET_KEY%", KEY);
await page.route("**/demo-clinic", (r) => r.fulfill({ contentType: "text/html", body: clinic }));

const started = Date.now();
const now = () => (Date.now() - started) / 1000;
const chapters = [];
const cuts = [];
const chapter = (id) => {
  chapters.push({ id, at: now() });
  console.log(now().toFixed(1).padStart(6), id);
};
const hold = (seconds) => page.waitForTimeout(seconds * 1000);

/** Run something slow and cut the wait, keeping `lead` seconds so the viewer sees that it happened. */
async function cutWait(work, lead = 1) {
  const from = now() + lead;
  await work();
  const to = now() - 0.2;
  if (to > from) cuts.push([from, to]);
}
async function open(path) {
  await cutWait(() => page.goto(APP + path, { waitUntil: "networkidle" }), 0);
}
async function point(locator) {
  await locator.waitFor();
  const box = await locator.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 22 });
  await hold(0.25);
}
async function click(locator) {
  await point(locator);
  await locator.click();
}
async function type(locator, text) {
  await click(locator);
  await locator.pressSequentially(text, { delay: 36 });
  await hold(0.4);
}
/** A WhatsApp message through the real webhook, signed exactly as Meta signs it. */
function whatsapp(text, from, name) {
  const r = spawnSync("npm", ["run", "-s", "wa:simulate", "--", `"${text}"`, from, `"${name}"`], { shell: true, encoding: "utf8" });
  if (!/webhook -> 200/.test(r.stdout)) throw new Error(`WhatsApp webhook failed: ${r.stdout}${r.stderr}`);
}

// The recording starts a little before our clock. Turn the blank page green at a known moment,
// so the offset can be read from the video instead of guessed.
await page.evaluate(() => (document.documentElement.style.background = "#00ff00"));
const greenAt = now();
await hold(0.6);

// 1. A visitor asks on the clinic's website.
await open("/demo-clinic");
const begin = now();
chapter("chat");
await hold(1.6);
await click(page.getByRole("button", { name: "Chat with us" }));
const chat = page.frameLocator('iframe[title="Chat"]');
const question = chat.getByPlaceholder("Type your question…");
await cutWait(() => question.waitFor());
async function ask(text) {
  await type(question, text);
  const reply = page.waitForResponse((r) => r.url().endsWith("/api/v1/public/chat") && r.request().method() === "POST", { timeout: AI_TIMEOUT });
  await page.keyboard.press("Enter");
  await cutWait(() => reply, 1.4);
  const body = await (await reply).json();
  console.log(`       Q: ${text}\n       A: ${body.answer}`);
  if (body.outcome !== "ok" || !body.sources?.length) throw new Error("The answer has no source; record again");
}
await ask("How much is a root canal, and are you open on Saturday?");
await hold(2.6);
await click(chat.getByRole("button", { name: /Clinic FAQ/ }).first());
await hold(3.2);
await ask("Braces ke liye EMI milega kya?");
await hold(4);

// 2. They leave a number, which creates a lead linked to this chat.
chapter("lead");
await click(chat.getByRole("button", { name: "Contact me" }));
await type(chat.getByPlaceholder("Your name"), "Rohan Mehta");
await type(chat.getByPlaceholder("Phone"), "90000 00021");
await click(chat.getByRole("button", { name: "Send my details" }));
await cutWait(() => chat.getByText(/will contact you soon/).waitFor());
await hold(2.4);

// 3. The owner signs in.
await open("/login");
chapter("owner");
await page.getByLabel("Email").fill("owner@demo.local"); // the public demo login from scripts/seed-demo.ts
await page.getByLabel("Password").fill("DemoPassw0rd!");
await hold(0.8);
await click(page.getByRole("button", { name: "Sign in" }));
await cutWait(async () => {
  await page.waitForURL("**/dashboard");
  await page.getByText("Leads over time").waitFor();
  await page.waitForLoadState("networkidle");
}, 0.5);
await hold(4);

// 4. A WhatsApp message arrives while the inbox is open; the worker picks it up and the AI replies.
await cutWait(async () => {
  await page.getByRole("link", { name: /^Inbox/ }).click();
  await page.waitForURL("**/dashboard/inbox");
  await page.getByRole("button", { name: /Rohan Mehta/ }).waitFor();
}, 0.4);
chapter("inbox");
await hold(0.6);
await click(page.getByRole("button", { name: /Rohan Mehta/ }));
await cutWait(() => page.getByText("Braces ke liye EMI milega kya?").last().waitFor(), 0.4);
await hold(3);
const neha = page.getByRole("button", { name: /Neha Gupta/ });
await cutWait(async () => {
  whatsapp("Do you offer teeth whitening? What is the price?", "919000000022", "Neha Gupta");
  await neha.waitFor({ timeout: 60_000 });
}, 0.5);
await hold(0.8);
await click(neha);
await cutWait(() => page.getByText(/9,000/).last().waitFor({ timeout: AI_TIMEOUT }), 1.8);
await hold(4.5);

// 5. The dentist steps in. The AI stays quiet from here on.
chapter("takeover");
await type(page.getByRole("textbox", { name: "Reply" }), "Hi Neha, this is Dr. Anjali. I can do Thursday at 5 pm. Shall I book it?");
await page.keyboard.press("Enter");
await hold(2.6);
await cutWait(async () => {
  whatsapp("Yes please, Thursday works.", "919000000022", "Neha Gupta");
  await page.getByText("Yes please, Thursday works.").last().waitFor({ timeout: 60_000 });
}, 0.5);
await hold(4.5);

// 6. Book the visit.
await open("/dashboard/appointments");
chapter("booking");
await hold(0.8);
await click(page.getByRole("button", { name: "Book appointment" }).first());
const option = page.locator("#ap-lead option", { hasText: "Neha Gupta" });
await page.locator("#ap-lead").selectOption(await option.first().getAttribute("value"));
await page.locator("#ap-title").fill("");
await type(page.locator("#ap-title"), "Teeth whitening");
await page.locator("#ap-start").fill(nextThursdayAt17());
await hold(1);
await click(page.getByRole("button", { name: "Book", exact: true }));
await cutWait(() => page.getByText(/Appointment booked/).waitFor());
await hold(3.4);

// 7. Move the deal along.
await open("/dashboard/pipeline");
chapter("pipeline");
await hold(1.4);
const card = page.locator("li[draggable]", { hasText: "Neha Gupta" }).first();
await point(card);
await page.mouse.down();
const target = await page.getByRole("region", { name: "Qualified" }).boundingBox();
await page.mouse.move(target.x + target.width / 2, target.y + 130, { steps: 30 });
await page.mouse.up();
await page.getByRole("region", { name: "Qualified" }).getByText("Neha Gupta").waitFor();
await hold(3);

// 8. What ran by itself.
await open("/dashboard/automations");
chapter("automations");
await hold(5);

const video = page.video();
await context.close();
await video.saveAs(`${OUT}/raw.webm`);
await video.delete();
await browser.close();

// Cut the waits.
const run = (cmd, args, encoding = "utf8") => {
  const r = spawnSync(cmd, args, { encoding, maxBuffer: 1 << 26 });
  if (r.status !== 0) throw new Error(`${cmd}: ${r.stderr}`);
  return encoding === "utf8" ? r.stdout.trim() : r.stdout;
};
const FPS = 25;
const pixels = run("ffmpeg", ["-v", "error", "-t", "20", "-i", `${OUT}/raw.webm`, "-vf", `fps=${FPS},scale=1:1`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], "buffer");
let green = 0;
while (green * 3 < pixels.length && !(pixels[green * 3] < 90 && pixels[green * 3 + 1] > 190 && pixels[green * 3 + 2] < 90)) green++;
if (green * 3 >= pixels.length) throw new Error("Sync frame not found in the recording");
const shift = green / FPS - greenAt;
const gaps = [[-1, begin + shift], ...cuts.filter(([, b]) => b > begin).map(([a, b]) => [Math.max(a, begin) + shift, b + shift])];
const gone = gaps.map(([a, b]) => `between(t,${a.toFixed(2)},${b.toFixed(2)})`).join("+") || "0";
run("ffmpeg", ["-y", "-v", "error", "-i", `${OUT}/raw.webm`, "-vf", `fps=${FPS},select='not(${gone})',setpts=N/${FPS}/TB`, "-an", "-r", String(FPS),
  "-c:v", "libx264", "-crf", "25", "-preset", "slow", "-pix_fmt", "yuv420p", "-movflags", "+faststart", `${OUT}/walkthrough.mp4`]);
const edited = (t) => t + shift - gaps.reduce((sum, [a, b]) => sum + Math.max(0, Math.min(t + shift, b) - Math.max(a, 0)), 0);
const list = chapters.map((c) => ({ id: c.id, t: Math.round(Math.max(0, edited(c.at)) * 10) / 10 }));
writeFileSync(`${OUT}/chapters.json`, JSON.stringify(list));
const poster = list.find((c) => c.id === "takeover").t - 0.6;
run("ffmpeg", ["-y", "-v", "error", "-ss", String(poster), "-i", `${OUT}/walkthrough.mp4`, "-frames:v", "1", "-q:v", "3", `${OUT}/poster.jpg`]);
console.log(list, "offset", shift.toFixed(2), "length", run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", `${OUT}/walkthrough.mp4`]));

/** The next Thursday at least a day away, in the datetime-local format, so the 24 h reminder is still ahead. */
function nextThursdayAt17() {
  const d = new Date(Date.now() + 2 * 86_400_000);
  while (d.getDay() !== 4) d.setDate(d.getDate() + 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}T17:00`;
}
