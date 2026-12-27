import test from "node:test";
import assert from "node:assert/strict";
import { coachingSummary, guidedPlan, practiceDays, priorities, targetInput } from "./coach.js";
import Target from "../models/target.model.js";
import LiveInterview from "../models/liveInterview.model.js";
import InterviewReport from "../models/interviewReport.model.js";

process.env.GOOGLE_API_KEY = "fixture";
const { attachTarget, createTarget, getTarget, updateTask, deleteTarget } = await import("../controllers/target.controller.js");

const input = { role: "Developer", jobDescription: "Build APIs", startDate: "2028-02-28", minutes: 20 };
const id = "0123456789abcdef01234567";
const user = { id: "0123456789abcdef01234568" };
function response() {
  return {
    status(code) { this.code = code; return this; },
    sendStatus(code) { this.code = code; },
    json(data) { this.body = data; },
  };
}

test("daily plans respect deadlines, local date boundaries and the daily time budget", () => {
  assert.ok(targetInput.safeParse(input).success);
  for (const invalid of [{ minutes: 0 }, { role: " " }, { startDate: "2026-02-29" }, { interviewDate: "2028-02-27" }]) {
    assert.equal(targetInput.safeParse({ ...input, ...invalid }).success, false);
  }
  assert.deepEqual(practiceDays({ ...input, interviewDate: "2028-03-01" }), ["2028-02-28", "2028-02-29"]);
  assert.equal(practiceDays({ ...input, interviewDate: input.startDate }).length, 1);
  assert.equal(practiceDays(input).length, 7);
});

test("guided plans prioritize report gaps and keep checkboxes independent", async () => {
  const topics = priorities([{ skill: "Caching", severity: "low" }, { skill: "SQL", severity: "high" }]);
  assert.deepEqual(topics, ["SQL", "Caching"]);
  const target = new Target({ ...input, user: user.id, tasks: guidedPlan(input, topics), source: "guided" });
  await target.validate();
  assert.equal(target.tasks[0].topic, "SQL");
  assert.equal(target.tasks[1].done, false);
  assert.notEqual(String(target.tasks[0]._id), String(target.tasks[2]._id));
});

test("weakness tracking uses graded sessions, not missing grades or resume gaps", () => {
  function attempt(technicalScore) {
    return { status: "completed", score: 68, feedback: JSON.stringify({
      technicalScore, communicationScore: 8, improvements: ["Explain trade-offs."],
    }) };
  }
  const summary = coachingSummary([
    { status: "completed", score: 0, feedback: '{"insufficientData":true}' },
    { status: "active", score: 0 }, attempt(6), attempt(4), attempt(8),
  ]);
  assert.equal(summary.sessions, 3);
  assert.equal(summary.focus.length, 1);
  assert.equal(summary.focus[0].low, 2);
  assert.equal(summary.focus[0].latest, 6);
  assert.equal(summary.advice, "Explain trade-offs.");
  assert.equal(coachingSummary(Array(8).fill(attempt(9))).sessions, 5);
});

test("a different account cannot read, change, delete, or link a saved plan", async t => {
  t.mock.method(Target, "findOne", filter => {
    assert.deepEqual(filter, { user: user.id, _id: id });
    return { lean: async () => null };
  });
  t.mock.method(Target, "updateOne", filter => {
    assert.equal(filter.user, user.id);
    assert.equal(filter["tasks._id"], id);
    return { matchedCount: 0 };
  });
  t.mock.method(Target, "deleteOne", filter => {
    assert.equal(filter.user, user.id);
    return { deletedCount: 0 };
  });
  for (const handler of [attachTarget, getTarget, updateTask, deleteTarget]) {
    const res = response();
    await handler({ user, params: { id, taskId: id }, body: { targetId: id, done: true } }, res, assert.fail);
    assert.equal(res.code, 404);
  }
  let continued = false;
  await attachTarget({ body: {} }, response(), () => { continued = true; });
  assert.ok(continued);
});

test("reports and coaching evidence are limited to the current user and job", async t => {
  t.mock.method(InterviewReport, "findOne", filter => {
    assert.deepEqual(filter, { user: user.id, _id: id });
    return { select: () => null };
  });
  const res = response();
  await createTarget({ user, body: { ...input, reportId: id } }, res);
  assert.equal(res.code, 404);
  t.mock.method(Target, "findOne", () => ({ lean: () => ({ _id: id }) }));
  t.mock.method(LiveInterview, "find", filter => {
    assert.equal(filter.target, id);
    assert.equal(filter.user, user.id);
    assert.equal(filter.status, "completed");
    return { select: () => ({ sort: () => ({ limit: () => ({ lean: () => [] }) }) }) };
  });
  await getTarget({ user, params: { id } }, res);
  assert.equal(res.body.coach.sessions, 0);
});

test("a stale or changed exercise cannot receive credit for another topic", async t => {
  const task = { _id: id, topic: "Query plans", exercise: "Explain the index." };
  t.mock.method(Target, "findOne", () => ({ lean: () => ({ role: input.role, tasks: [task] }) }));
  const body = { targetId: id, taskId: id, subject: input.role, topic: task.topic };
  const req = { user, body };
  let allowed = false;
  await attachTarget(req, response(), () => { allowed = true; });
  assert.ok(allowed);
  assert.equal(req.practiceTask, task);
  for (const change of [{ taskId: user.id }, { subject: "Other role" }, { topic: "Other topic" }]) {
    const res = response();
    await attachTarget({ user, body: { ...body, ...change } }, res, assert.fail);
    assert.equal(res.code, 400);
  }
});

test("a scored exercise updates only its own checklist, once", async t => {
  const { endInterviewController } = await import("../controllers/liveInterview.controller.js");
  const { redis } = await import("./redis.service.js");
  const { Readable } = await import("node:stream");
  t.mock.method(redis, "scanStream", () => Readable.from([]));
  t.mock.method(redis, "get", () => JSON.stringify({ technicalScore: 5, communicationScore: 8 }));
  const task = "0123456789abcdef01234569";
  const interview = new LiveInterview({
    mode: "prepare", user: user.id, target: id, targetTask: task,
    conversation: Array.from({ length: 5 }, () => ({ question: "Why?", answer: "Because." })),
  });
  t.mock.method(interview, "save", async () => {});
  t.mock.method(LiveInterview, "findOne", async () => interview);
  const update = t.mock.method(Target, "updateOne", async () => ({ matchedCount: 1 }));
  for (let i = 0; i < 2; i++) {
    const res = response();
    await endInterviewController({ user, body: { interviewId: String(interview._id) } }, res);
    assert.equal(res.body.score, 62);
  }
  assert.equal(update.mock.callCount(), 1);
  const [filter, change] = update.mock.calls[0].arguments;
  assert.equal(String(filter.user), user.id);
  assert.equal(String(filter._id), id);
  assert.equal(String(filter["tasks._id"]), task);
  assert.deepEqual(change, { $set: { "tasks.$.done": true } });
});

test("malformed AI drills still produce a usable plan ordered by report priority", async t => {
  delete process.env.GROQ_API_KEY;
  t.mock.method(globalThis, "fetch", async () => Response.json({
    candidates: [{ content: { parts: [{ text: '{"drills":[]}' }] } }],
  }));
  t.mock.method(InterviewReport, "findOne", () => ({ select: () => ({
    skillGaps: [null, { skill: "Replication", severity: "high" }],
  }) }));
  const create = t.mock.method(Target, "create", async () => ({ _id: id }));
  const res = response();
  await createTarget({ user, body: { ...input, reportId: id } }, res);
  assert.equal(res.code, 201);
  const [record] = create.mock.calls[0].arguments;
  assert.equal(record.user, user.id);
  assert.equal(record.tasks.length, 7);
  assert.equal(record.source, "guided");
  assert.equal(record.tasks[0].topic, "Replication");
});
