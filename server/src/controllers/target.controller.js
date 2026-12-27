import mongoose from "mongoose";
import Target from "../models/target.model.js";
import LiveInterview from "../models/liveInterview.model.js";
import InterviewReport from "../models/interviewReport.model.js";
import { coachingSummary, guidedPlan, practiceDays, priorities, targetInput } from "../services/coach.js";
import { generatePracticeTasks } from "../services/ai.service.js";

const validId = value => typeof value === "string" && mongoose.isObjectIdOrHexString(value);
const missing = res => res.status(404).json({ message: "Practice plan not found." });

export async function listTargets(req, res) {
  const targets = await Target.find({ user: req.user.id })
    .select("company role interviewDate minutes tasks updatedAt").sort({ updatedAt: -1 }).lean();
  res.json({ targets: targets.map(({ tasks, ...target }) => ({
    ...target, completed: tasks.filter(task => task.done).length, total: tasks.length,
    next: tasks.find(task => !task.done) || null,
  })) });
}

export async function createTarget(req, res) {
  const validation = targetInput.safeParse(req.body);
  if (!validation.success) return res.status(400).json({ message: validation.error.issues[0].message });
  const input = validation.data;
  let topics = [];
  if (input.reportId) {
    const report = await InterviewReport.findOne({ _id: input.reportId, user: req.user.id }).select("skillGaps");
    if (!report) return res.status(404).json({ message: "Resume report not found." });
    topics = priorities(report.skillGaps);
  }
  let tasks, source;
  try {
    tasks = await generatePracticeTasks(input, topics, practiceDays(input));
    source = "ai";
  } catch {
    tasks = guidedPlan(input, topics);
    source = "guided";
  }
  const { company, role, jobDescription, minutes, interviewDate, reportId } = input;
  const target = await Target.create({
    user: req.user.id, company, role, jobDescription, minutes, interviewDate,
    report: reportId, source, tasks,
  });
  res.status(201).json({ id: target._id });
}

export async function getTarget(req, res) {
  if (!validId(req.params.id)) return missing(res);
  const target = await Target.findOne({ _id: req.params.id, user: req.user.id }).lean();
  if (!target) return missing(res);
  const rows = await LiveInterview.find({
    target: target._id, user: req.user.id, status: "completed", score: { $ne: null },
  }).select("feedback status score").sort({ completedAt: -1 }).limit(5).lean();
  res.json({ target, coach: coachingSummary(rows) });
}

export async function updateTask(req, res) {
  const { id, taskId } = req.params;
  if (!validId(id) || !validId(taskId)) return missing(res);
  if (typeof req.body?.done !== "boolean") return res.status(400).json({ message: "Expected a completion flag." });
  const result = await Target.updateOne(
    { _id: id, user: req.user.id, "tasks._id": taskId },
    { $set: { "tasks.$.done": req.body.done } },
  );
  if (!result.matchedCount) return missing(res);
  res.sendStatus(204);
}

export async function deleteTarget(req, res) {
  if (!validId(req.params.id)) return missing(res);
  const owner = { user: req.user.id };
  const result = await Target.deleteOne({ ...owner, _id: req.params.id });
  if (!result.deletedCount) return missing(res);
  await LiveInterview.updateMany({ ...owner, target: req.params.id }, { $unset: { target: 1, targetTask: 1, practiceExercise: 1 } }, { timestamps: false });
  res.sendStatus(204);
}

// Resolve linkage before any AI calls or token deductions. Standalone sessions
// keep the original setup path.
export async function attachTarget(req, res, next) {
  const id = req.body?.targetId;
  if (id === undefined) return next();
  if (!validId(id)) return missing(res);
  const target = await Target.findOne({ _id: id, user: req.user.id }).lean();
  if (!target) return missing(res);
  const taskId = req.body.taskId;
  if (taskId !== undefined) {
    const task = validId(taskId) && target.tasks.find(item => String(item._id) === taskId);
    if (!task || task.topic !== req.body.topic || target.role.slice(0, 100) !== req.body.subject) {
      return res.status(400).json({ message: "Practice task does not match this session." });
    }
    req.practiceTask = task;
  }
  req.practiceTarget = target;
  return next();
}
