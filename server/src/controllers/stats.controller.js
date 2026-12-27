import InterviewReport from "../models/interviewReport.model.js";
import CodingInterview from "../models/codingInterview.model.js";
import LiveInterview from "../models/liveInterview.model.js";
import { createSummary } from "../services/history.js";

export async function getStats(req, res) {
  const stats = createSummary();
  const owner = { user: req.user.id };
  const fields = "mode status score createdAt completedAt role topic subject language";
  // Read legacy feedback only for ambiguous zeros. Never return private answers in stats.
  for (const Model of [LiveInterview, CodingInterview]) {
    const cursor = Model.aggregate([
      { $match: { user: Model.castObject(owner).user } },
      { $project: {
        ...Object.fromEntries(fields.split(" ").map(field => [field, 1])),
        feedback: { $cond: [{ $eq: ["$score", 0] }, "$feedback", { graded: true }] },
      } },
    ]).cursor();
    for await (const row of cursor) {
      // Aggregation skips Mongoose defaults. The collection identifies coding
      // sessions even when old documents have an absent or stale mode.
      const mode = Model === CodingInterview ? "coding" : row.mode === "prepare" ? "prepare" : "job";
      stats.add({ ...row, mode });
    }
  }
  for await (const report of InterviewReport.find(owner, "title role matchScore createdAt").lean().cursor()) {
    stats.add({ ...report, mode: "analysis" });
  }
  res.json(stats.result());
}
