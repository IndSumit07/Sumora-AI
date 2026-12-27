import { z } from "zod";
import { normalizeHistory } from "./history.js";

const objectId = z.string().regex(/^[a-f0-9]{24}$/i);
export const targetInput = z.object({
  role: z.string().trim().min(1).max(150),
  company: z.string().trim().max(120).default(""),
  jobDescription: z.string().trim().min(1).max(5000),
  reportId: objectId.optional(),
  startDate: z.iso.date(),
  interviewDate: z.iso.date().optional(),
  minutes: z.number().int().min(10).max(60),
}).refine(input => !input.interviewDate || input.interviewDate >= input.startDate,
  { message: "Choose an interview date on or after today." });

// Dates represent a candidate's local calendar, independent of the server time zone.
export function practiceDays({ startDate, interviewDate }) {
  const days = [];
  const cursor = new Date(startDate);
  while (days.length < 7) {
    const date = cursor.toISOString().slice(0, 10);
    if (days.length && interviewDate && date >= interviewDate) break;
    days.push(date);
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return days;
}

export function priorities(gaps = []) {
  const weight = { high: 3, medium: 2, low: 1 };
  return (Array.isArray(gaps) ? [...gaps] : []).filter(g => typeof g?.skill === "string" && g.skill.trim())
    .sort((a, b) => (weight[b.severity] || 0) - (weight[a.severity] || 0))
    .map(g => g.skill.trim().slice(0, 120)).slice(0, 5);
}

export function guidedPlan(input, topics) {
  const areas = topics.length ? topics : [input.role.slice(0, 120), "Project decisions", "Collaboration"];
  const exercises = [
    "Choose one requirement and explain how a real project demonstrates it. Include what you personally delivered.",
    "Describe a difficult decision. Compare two options and explain why you chose one.",
    "Give a concrete example of a failure. Explain how you tested your fix and what changed.",
    "Teach the concept to a teammate. Give an example, a limitation and one way to check your assumptions.",
    "Explain a disagreement with a colleague. Include the evidence that shaped your final decision.",
    "Revisit a previous answer without notes. Add the result and explain how you measured it.",
    "Give a short introduction, explain a relevant project and prepare two questions for the interviewer.",
  ];
  return practiceDays(input).map((date, i) => ({
    date, topic: areas[i % areas.length], exercise: exercises[i],
  }));
}

// Count each criterion once per graded session. A single poor answer does not
// establish a recurring weakness, and resume gaps are never treated as grades.
export function coachingSummary(rows) {
  const criteria = [
    ["technicalScore", "Technical depth", "Explain one trade-off and how you verified your approach."],
    ["communicationScore", "Communication", "Lead with the outcome, then give one concise example."],
  ];
  const sessions = rows.map(normalizeHistory).filter(row => row.score != null).slice(0, 5);
  const focus = criteria.flatMap(([key, label, tip]) => {
    const scores = sessions.map(row => row.feedback[key]).filter(n => Number.isFinite(n) && n >= 0 && n <= 10);
    const low = scores.filter(score => score < 7).length;
    if (!low) return [];
    return [{ label, tip, low, samples: scores.length, latest: scores[0] }];
  }).sort((a, b) => b.low - a.low || a.latest - b.latest);
  const advice = sessions[0]?.feedback?.improvements?.find?.(s => typeof s === "string" && s.trim());
  const trend = sessions.length > 1 ? sessions[0].score - sessions[1].score : null;
  return { sessions: sessions.length, latest: sessions[0]?.score, trend, focus, advice: advice?.slice(0, 350) || "" };
}
