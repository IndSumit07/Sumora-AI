import test from "node:test";
import assert from "node:assert/strict";
import { createSummary } from "./history.js";
import { getStats } from "../controllers/stats.controller.js";
import LiveInterview from "../models/liveInterview.model.js";
import CodingInterview from "../models/codingInterview.model.js";
import InterviewReport from "../models/interviewReport.model.js";

const completed = { createdAt: new Date(), status: "completed", score: 80, feedback: "{}" };

test("older interviews without a mode contribute to the interview bucket", () => {
  const summary = createSummary();
  for (const mode of [undefined, null, "", "legacy", "constructor"]) {
    summary.add({ ...completed, mode });
  }
  const data = summary.result();
  assert.equal(data.totals.interviewDone, 5);
  assert.equal(data.totals.overallDone, 5);
  assert.equal(data.averages.interview, 80);
  assert.equal(data.recentLogs[0].type, "Interview");
});

test("stats mixes pre-Prepare sessions, modern sessions and missing coding modes", async t => {
  const rows = [
    ...Array.from({ length: 12 }, () => ({ ...completed })),
    { ...completed, mode: "prepare", score: 40 },
    { ...completed, mode: "job", score: 0, feedback: '{"insufficientData":true}' },
  ];
  t.mock.method(LiveInterview, "aggregate", () => ({ cursor: () => rows }));
  t.mock.method(CodingInterview, "aggregate", () => ({ cursor: () => [{ ...completed, score: 50 }] }));
  t.mock.method(InterviewReport, "find", () => ({ lean: () => ({ cursor: () => [] }) }));
  let result;
  await getStats({ user: { id: "0123456789abcdef01234567" } }, { json(value) { result = value; } });
  assert.equal(result.totals.logs, 15);
  assert.equal(result.totals.interviewDone, 13);
  assert.equal(result.averages.interview, 80);
  assert.equal(result.averages.prepare, 40);
  assert.equal(result.averages.coding, 50);
  assert.equal(result.averages.overall, 75);
});
