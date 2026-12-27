import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createSummary, historySummary, normalizeHistory } from "./history.js";
import { settlePayment, finishRefund, validSignature } from "./payments.js";
import { resumeSource, renderResume } from "./resume.js";
import { CACHE_KEYS } from "./redis.service.js";
import { CONFIG } from "../configs/app.config.js";
import { voiceGrant, getVoiceToken } from "../controllers/voice.controller.js";
import Target from "../models/target.model.js";
import LiveInterview from "../models/liveInterview.model.js";
import CodingInterview from "../models/codingInterview.model.js";
import InterviewReport from "../models/interviewReport.model.js";
import { charge } from "./balance.js";
import User from "../models/user.model.js";

process.env.GOOGLE_API_KEY = "test-only";
const { getInterviewReportByIdController } = await import("../controllers/interview.controller.js");
const { getLiveInterviewController, checkpointController } = await import("../controllers/liveInterview.controller.js");
const { getCodingInterviewController } = await import("../controllers/codingInterview.controller.js");

function response() {
  return {
    status(code) { this.code = code; return this; },
    sendStatus(code) { this.code = code; },
    json(data) { this.body = data; },
  };
}

test("every session contributes to totals, while reports and ungraded activity never affect practice scores", () => {
  const stats = createSummary();
  for (let i = 0; i < 25; i++) {
    stats.add({ mode: "job", status: "completed", score: 80, createdAt: new Date(), feedback: "{}" });
  }
  stats.add({ mode: "coding", status: "completed", score: 0, feedback: "{}", createdAt: new Date() });
  stats.add({ mode: "analysis", matchScore: 99, createdAt: new Date() });
  stats.add({ mode: "prepare", status: "completed", feedback: '{"insufficientData":true}', score: 0, createdAt: new Date() });
  const data = stats.result();
  assert.equal(data.totals.logs, 28);
  assert.equal(data.totals.interviewDone, 25);
  assert.equal(data.averages.coding, 0);
  assert.equal(data.averages.analysis, 99);
  assert.equal(data.averages.overall, 77);
  assert.equal(data.averages.prepare, null);
  assert.equal(data.maxScores.overall, 80);
  assert.equal(data.recentLogs.length, 20);
});

test("ungraded history has no score and list rows omit answer details", () => {
  assert.equal(createSummary().result().averages.overall, null);
  for (const feedback of ["", "invalid", '{"weaknesses":["The AI failed to generate structured feedback"]}']) {
    assert.equal(normalizeHistory({ status: "completed", score: 0, feedback }).score, null);
  }
  assert.deepEqual(historySummary({ status: "completed", feedback: "{}", score: 0 }), { status: "completed", score: 0 });
});

const payment = { order_id: "order1", id: "payment1", amount: 4900, currency: "INR", status: "captured" };
function store() {
  const tx = { _id: "tx1", user: "usr1", status: "created", amount: 49, tokensAdded: 200, currency: "INR" };
  let tokens = 100;
  const markers = new Set();
  return {
    tx, invalidate: async () => {},
    Transaction: {
      findOne: async filter => filter.user && filter.user !== tx.user ? null : { ...tx },
      updateOne: async (filter, update) => {
        if (filter.status.$in?.includes(tx.status) || filter.status === tx.status) Object.assign(tx, update.$set);
      },
    },
    User: {
      updateOne: async (filter, update) => {
        if (filter.creditedOrders && markers.has(filter.creditedOrders.$ne)) return;
        if (filter.refundHolds && !markers.delete("hold")) return;
        if (update.$addToSet) markers.add(update.$addToSet.creditedOrders);
        tokens += update.$inc?.tokens || 0;
      },
      exists: async filter => markers.has(filter.creditedOrders),
      findById: () => ({ select: () => ({ tokens }) }),
    },
    hold() { markers.add("hold"); tokens -= 200; tx.status = "refunding"; tx.razorpay_order_id = payment.order_id; },
    balance: () => tokens,
  };
}

test("captured webhook and checkout racing or retrying only credit once", async () => {
  const db = store();
  await Promise.all([settlePayment(db, payment), settlePayment(db, payment, "usr1")]);
  await settlePayment(db, payment);
  assert.equal(db.balance(), 300);
  assert.equal(db.tx.status, "success");
  db.hold();
  await settlePayment(db, payment);
  assert.equal(db.balance(), 100);
  const refund = { amount: 4900, payment_id: payment.id, status: "failed" };
  await finishRefund(db, db.tx, refund);
  await finishRefund(db, db.tx, refund);
  assert.equal(db.balance(), 300);
});

test("interrupted credit resumes on webhook retry", async () => {
  const db = store();
  const update = db.Transaction.updateOne;
  db.Transaction.updateOne = () => { throw new Error("interrupted"); };
  await assert.rejects(settlePayment(db, payment));
  db.Transaction.updateOne = update;
  await settlePayment(db, payment);
  assert.equal(db.balance(), 300);
  assert.equal(db.tx.status, "success");
});

test("reject wrong currency, amount, owner and uncaptured payments", async () => {
  const db = store();
  for (const changes of [{ currency: "USD" }, { amount: 1 }, { status: "authorized" }]) {
    assert.equal(await settlePayment(db, { ...payment, ...changes }), null);
  }
  assert.equal(await settlePayment(db, payment, "other"), null);
  assert.equal(db.balance(), 100);
});

test("webhook signatures bind the exact request body", () => {
  const body = Buffer.from('{ "id": 1 }');
  const sig = createHmac("sha256", "fixture").update(body).digest("hex");
  assert.ok(validSignature(body, sig, "fixture"));
  assert.ok(!validSignature('{"id":1}', sig, "fixture"));
  assert.ok(!validSignature(body, "bad", "fixture"));
});

test("a concurrent debit cannot overdraw the balance", async t => {
  let removed = false;
  t.mock.method(User, "findOneAndUpdate", (filter, update) => {
    assert.equal(filter.tokens.$gte, 20);
    assert.equal(update.$inc.tokens, -20);
    return { select: async () => null };
  });
  assert.equal(await charge({ _id: "one" }, 20, { deleteOne: () => { removed = true; } }), false);
  assert.ok(removed);
});

test("pasted resume is preserved, unreadable inputs are rejected and PDF markup is escaped", async () => {
  const text = "Jane Doe\nEngineer at Example 2024";
  assert.equal(await resumeSource({ body: { resumeText: text } }, response()), text);
  for (const req of [{ body: {} }, { body: { resumeText: " " } }, { file: { mimetype: "application/pdf", buffer: Buffer.from("bad") } }]) {
    const res = response();
    assert.equal(await resumeSource(req, res), undefined);
    assert.ok(res.code >= 400);
  }
  const html = renderResume(["Jane", "<b>Engineer 2024</b>", "Last line"], { headings: [1] });
  assert.ok(html.includes("&lt;b&gt;Engineer 2024&lt;/b&gt;"));
  assert.ok(html.includes("Last line"));
});

test("the two pack definitions and discounts agree", async () => {
  const json = async path => JSON.parse(await readFile(new URL(path, import.meta.url), "utf8"));
  const pricing = await json("../configs/pricing.json");
  assert.deepEqual(pricing, await json("../../../client/src/shared/pricing.json"));
  assert.equal(pricing.free.tokens, CONFIG.tokens.FREE_ON_SIGNUP);
  for (const plan of [pricing.starter, pricing.pro]) {
    assert.ok(plan.discountText.includes(Math.round(100 - plan.price * 100 / plan.originalPrice) + "%"));
  }
});

const id = "0123456789abcdef01234567";
test("all private detail reads require an owner on every call", async t => {
  for (const [Model, handler] of [[LiveInterview, getLiveInterviewController], [CodingInterview, getCodingInterviewController], [InterviewReport, getInterviewReportByIdController]]) {
    t.mock.method(Model, "findOne", query => {
      const row = query._id === id && query.user === "owner" ? { user: "owner" } : null;
      return Model === InterviewReport ? row : { lean: () => row };
    });
    for (const user of ["owner", "other", "owner"]) {
      const res = response();
      await handler({ user: { id: user }, params: { interviewId: id } }, res);
      assert.equal(res.code, user === "owner" ? 200 : 404);
    }
  }
  for (const key of [CACHE_KEYS.aiReport, CACHE_KEYS.aiFeedback]) assert.notEqual(key("one", id), key("two", id));
});

test("voice credentials are short-lived grants and require an active owned session", async t => {
  process.env.DEEPGRAM_API_KEY = "fixture";
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://api.deepgram.com/v1/auth/grant");
    assert.equal(options.headers.Authorization, "Token fixture");
    return Response.json({ access_token: "temporary" });
  });
  assert.equal(await voiceGrant(), "temporary");
  t.mock.method(LiveInterview, "findOne", filter => {
    assert.equal(filter.user, "owner");
    assert.equal(filter.status, "active");
    return { select: () => ({ lean: async () => null }) };
  });
  const res = response();
  await getVoiceToken({ user: { id: "owner" }, body: { interviewId: id } }, res);
  assert.equal(res.code, 404);
});

test("checkpoint updates only active, owned sessions with older revisions", async t => {
  const turns = [{ role: "user", text: "answer".repeat(4000) }];
  t.mock.method(LiveInterview, "updateOne", async (filter, update) => {
    assert.equal(filter.user, "owner");
    assert.equal(filter.status, "active");
    assert.equal(filter.$or[1]["checkpoint.revision"].$lt, 12);
    assert.deepEqual(update.$set.checkpoint.turns, turns);
  });
  const res = response();
  await checkpointController({ user: { id: "owner" }, body: { interviewId: id, turns, revision: 12 } }, res);
  assert.equal(res.code, 204);
});

test("account deletion clears only the requested account and its practice records", async t => {
  const { deleteAccountController } = await import("../controllers/auth.controller.js");
  const { default: Session } = await import("../models/session.model.js");
  const { default: Feedback } = await import("../models/siteFeedback.model.js");
  const { default: Otp } = await import("../models/otp.model.js");
  const { redis } = await import("./redis.service.js");
  const { Readable } = await import("node:stream");
  const deleted = [];
  t.mock.method(redis, "scanStream", () => Readable.from([]));
  t.mock.method(redis, "del", async () => 0);
  t.mock.method(User, "findById", () => ({ select: async () => ({ email: "fixture@example.org" }) }));
  t.mock.method(User, "findByIdAndDelete", async value => assert.equal(value, id));
  for (const Model of [LiveInterview, CodingInterview]) t.mock.method(Model, "distinct", async () => []);
  for (const Model of [LiveInterview, CodingInterview, InterviewReport, Session, Feedback, Target, Otp]) {
    t.mock.method(Model, "deleteMany", async filter => {
      assert.deepEqual(filter, Model === Otp ? { email: "fixture@example.org" } : { user: id });
      deleted.push(Model.modelName);
    });
  }
  const res = { ...response(), clearCookie() {} };
  await deleteAccountController({ user: { id }, cookies: {} }, res);
  assert.equal(res.code, 200);
  assert.equal(deleted.length, 7);
});

test("short voice sessions finish without a grade, even when recovering a checkpoint", async t => {
  const { endInterviewController } = await import("../controllers/liveInterview.controller.js");
  const { redis } = await import("./redis.service.js");
  const { Readable } = await import("node:stream");
  t.mock.method(redis, "scanStream", () => Readable.from([]));
  const interview = new LiveInterview({ user: id, mode: "job", checkpoint: { revision: 2, turns: [
    { role: "agent", text: "Introduce yourself" }, { role: "user", text: "Candidate" },
  ] } });
  t.mock.method(interview, "save", async () => interview);
  t.mock.method(LiveInterview, "findOne", async () => interview);
  const res = response();
  await endInterviewController({ user: { id }, body: { interviewId: id } }, res);
  assert.equal(res.code, 200);
  assert.equal(res.body.score, null);
  assert.equal(res.body.feedback.answeredCount, 1);
  assert.equal(interview.conversation[0].answer, "Candidate");
  assert.equal(interview.status, "completed");
  assert.equal(interview.checkpoint?.turns, undefined);
});

test("stats use owner-filtered collections including the coding model", async t => {
  const { getStats } = await import("../controllers/stats.controller.js");
  for (const Model of [LiveInterview, CodingInterview]) {
    t.mock.method(Model, "aggregate", pipeline => {
      assert.equal(String(pipeline[0].$match.user), id);
      return { cursor: () => [{ mode: Model === CodingInterview ? "coding" : "job",
        status: "completed", score: 72, feedback: { graded: true }, createdAt: new Date() }] };
    });
  }
  t.mock.method(InterviewReport, "find", filter => {
    assert.equal(filter.user, id);
    return { lean: () => ({ cursor: () => [] }) };
  });
  const res = response();
  await getStats({ user: { id } }, res);
  assert.equal(res.body.averages.coding, 72);
  assert.equal(res.body.totals.overallDone, 2);
});
