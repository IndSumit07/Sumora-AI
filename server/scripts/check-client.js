// Exercise the production build with synthetic session data and no remote requests.
// Run after building the client with VITE_API_URL=http://localhost:3000.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve, extname, sep } from "node:path";
import puppeteer from "puppeteer";
import { createSummary } from "../src/services/history.js";
import { renderResume, resumeSource } from "../src/services/resume.js";

const dir = resolve(process.argv[2] || "../client/dist");
const origin = "http://localhost:3000";
const stats = createSummary();
stats.add({ mode: "coding", language: "Python", createdAt: new Date(), status: "completed", feedback: "{}", score: 87 });
const user = { id: "one", username: "candidate", tokens: 100 };
const target = {
  _id: "example", role: "Backend Engineer", company: "Sample Company",
  jobDescription: "Build scalable APIs", minutes: 20, source: "ai",
  tasks: [{ _id: "exercise", topic: "Index selection", exercise: "Explain how an index changes write costs.", date: "2028-01-20", done: false }],
};
const mock = {
  "/api/interview/report/test": { report: { ...target, _id: "test" } },
  "/api/interview/targets": { targets: [] },
  "/api/interview/targets/example": { target, coach: { sessions: 0, focus: [] } },
  "/api/health": { status: "ok" },
  "/api/auth/me": { user },
  "/api/interview/stats": stats.result(),
  "/api/interview/reports": { reports: [] },
  "/api/interview/live": { interviews: [] },
  "/api/interview/coding": { interviews: [] },
  "/api/payment/tokens": { tokens: 100, transactions: [], success: true },
  "/api/interview": { report: { _id: "test", title: "Fixture report", matchScore: 79 }, tokensLeft: 75 },
};
const browser = await puppeteer.launch({ headless: true });
try {
  const page = await browser.newPage();
  const errors = [];
  let tokenRequests = 0, submitted = "", planInput, taskUpdate, prepInput, deleted = false;
  await page.setViewport({ width: 1440, height: 940 });
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
      getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }),
    } });
  });
  await page.setRequestInterception(true);
  page.on("pageerror", err => errors.push(err.message));
  page.on("request", async request => {
    const url = new URL(request.url());
    if (url.origin !== origin) return request.abort();
    const path = url.pathname;
    if (path.startsWith("/api/")) {
      if (path === "/api/interview/targets" && request.method() === "POST") {
        planInput = JSON.parse(request.postData());
        return request.respond({ contentType: "application/json", body: JSON.stringify({ id: "example" }) });
      }
      if (path === "/api/interview/prepare/start") {
        prepInput = JSON.parse(request.postData());
        return request.respond({ status: 503, contentType: "application/json", body: JSON.stringify({ message: "Voice unavailable. No tokens charged." }) });
      }
      if (path === "/api/interview/targets/example" && request.method() === "DELETE") {
        deleted = true;
        return request.respond({ status: 204 });
      }
      if (path.endsWith("/tasks/exercise") && request.method() === "PATCH") {
        taskUpdate = JSON.parse(request.postData());
        return request.respond({ status: 204 });
      }
      if (path === "/api/payment/tokens") tokenRequests++;
      if (path === "/api/interview") submitted = request.postData() || "";
      return request.respond({ status: mock[path] ? 200 : 404, contentType: "application/json", body: JSON.stringify(mock[path] || {}) });
    }
    const file = resolve(dir, "." + (extname(path) ? path : "/index.html"));
    if (!file.startsWith(dir + sep)) return request.abort();
    const type = { ".css": "text/css", ".html": "text/html", ".js": "text/javascript", ".png": "image/png" }[extname(file)];
    try { await request.respond({ contentType: type, body: await readFile(file) }); }
    catch { await request.abort(); }
  });
  page.setDefaultTimeout(7000);
  const text = async value => {
    try { await page.waitForFunction(s => document.body.innerText.includes(s), {}, value); }
    catch { throw new Error(`Missing ${value} on ${page.url()}: ${errors.join(", ")} ${await page.evaluate(() => document.body.innerText.slice(0, 300))}`); }
  };
  const click = async label => {
    await text(label);
    await page.evaluate(label => [...document.querySelectorAll("button")].find(b => b.textContent.includes(label)).click(), label);
  };
  for (const [path, expected] of [
    ["/dashboard", "87%"], ["/dashboard/stats", "Coding average"],
    ["/dashboard/billing", "No transactions yet"], ["/dashboard/interview", "Choose a Company"],
    ["/dashboard/prepare", "New Preparation Session"], ["/dashboard/coding", "Coding Interviews"],
    ["/terms.html", "Terms of Service"], ["/privacy.html", "Privacy Policy"],
    ["/dashboard/analyze", "Generate AI Report"],
  ]) {
    await page.goto(origin + path);
    await text(expected);
    if (path.endsWith("billing")) await new Promise(resolve => setTimeout(resolve, 350));
    console.log("Passed", path);
  }
  assert.equal(tokenRequests, 1);
  await click("Paste Text");
  await page.type('textarea[placeholder^="Paste the job"]', "Software developer");
  await page.type('textarea[placeholder^="Paste your full"]', "Candidate distinct resume text");
  await click("Generate AI Report");
  await click("Use 25 tokens");
  await text("Download ATS-Optimized Resume PDF");
  assert.ok(submitted.includes("Candidate distinct resume text"));
  assert.deepEqual(errors, []);
  console.log("Passed pasted resume submission and single billing fetch");
  await page.click('a[href="/dashboard/coach/new?report=test"]');
  await text("Create my plan");
  await page.type('input[name="company"]', target.company);
  await click("Create my plan");
  await text(target.tasks[0].exercise);
  assert.equal(planInput.reportId, "test");
  assert.equal(planInput.jobDescription, target.jobDescription);
  await page.click('button[aria-label="Mark Index selection complete"]');
  await text("1 of 1 complete");
  assert.deepEqual(taskUpdate, { done: true });
  await page.click('a[href^="/dashboard/prepare?target="]');
  await text("Index selection");
  await text(target.tasks[0].exercise);
  await click("Start Preparation Session");
  await text("Use 20 tokens");
  assert.equal(prepInput, undefined);
  await click("Use 20 tokens");
  await text("Voice unavailable. No tokens charged.");
  assert.equal(prepInput.voice, true);
  assert.equal(prepInput.relay, true);
  assert.equal(prepInput.targetId, target._id);
  assert.equal(prepInput.taskId, target.tasks[0]._id);
  assert.equal(prepInput.topic, target.tasks[0].topic);
  await text("Start Preparation Session");
  await page.goto(origin + "/dashboard/coach/example");
  await text("Mock interview · 20 tokens");
  await page.click('a[href^="/dashboard/interview?target="]');
  await text(target.jobDescription);
  await text("Sample Company — Backend Engineer");
  await page.setViewport({ width: 390, height: 844, isMobile: true });
  await page.goto(origin + "/dashboard/coach/example");
  await text(target.tasks[0].exercise);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
  page.once("dialog", dialog => dialog.accept());
  await click("Delete plan");
  await text("My practice plans");
  assert.equal(deleted, true);
  await page.goto(origin + "/dashboard/prepare?target=missing");
  await text("Plan unavailable.");
  await page.goto(origin + "/dashboard/coach/new");
  await text("Create my plan");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
  console.log("Passed failed-start recovery, confirmation, plan removal and missing-plan handling");
  console.log("Passed report-to-plan, task progress, targeted practice, mock setup and mobile Coach layout");
  await page.setContent(renderResume(["Candidate", ...Array(100).fill("Work history"), "Final achievement"], {}));
  const buffer = Buffer.from(await page.pdf({ format: "A4" }));
  const output = await resumeSource({ file: { mimetype: "application/pdf", buffer } });
  assert.ok(output.includes("Final achievement"));
  console.log("Passed multi-page PDF round trip");
} finally {
  await browser.close();
}
