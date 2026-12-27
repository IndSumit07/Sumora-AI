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
const mock = {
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
  let tokenRequests = 0, submitted = "";
  await page.setViewport({ width: 1440, height: 940 });
  await page.setRequestInterception(true);
  page.on("pageerror", err => errors.push(err.message));
  page.on("request", async request => {
    const url = new URL(request.url());
    if (url.origin !== origin) return request.abort();
    const path = url.pathname;
    if (path.startsWith("/api/")) {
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
  await page.setContent(renderResume(["Candidate", ...Array(100).fill("Work history"), "Final achievement"], {}));
  const buffer = Buffer.from(await page.pdf({ format: "A4" }));
  const output = await resumeSource({ file: { mimetype: "application/pdf", buffer } });
  assert.ok(output.includes("Final achievement"));
  console.log("Passed multi-page PDF round trip");
} finally {
  await browser.close();
}
