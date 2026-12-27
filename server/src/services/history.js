// Old sessions stored feedback as JSON and used zero for skipped or failed grades.
export function normalizeHistory(row) {
  let feedback = row.feedback;
  if (typeof feedback === "string") {
    try { feedback = JSON.parse(feedback); } catch { feedback = null; }
  }
  const failed = Array.isArray(feedback?.weaknesses) && feedback.weaknesses.includes("The AI failed to generate structured feedback");
  const graded = row.status === "completed" && feedback && !feedback.insufficientData &&
    !failed && Number.isFinite(row.score);
  return { ...row, feedback, score: graded ? row.score : null };
}

export function historySummary(doc) {
  const row = normalizeHistory(doc.toObject ? doc.toObject() : doc);
  delete row.feedback;
  return row;
}

export function createSummary(now = Date.now()) {
  const metrics = {};
  for (const type of ["interview", "prepare", "coding", "analysis", "overall"]) {
    metrics[type] = { total: 0, done: 0, graded: 0, sum: 0, max: null };
  }
  const recentLogs = [];
  const subjects = new Map();
  let weekActivity = 0, monthActivity = 0, logs = 0;
  function add(row) {
    const report = row.mode === "analysis";
    // Live interviews created before Prepare was introduced have no mode.
    // Never use an unchecked stored value as a metrics key.
    const type = ["prepare", "coding", "analysis"].includes(row.mode) ? row.mode : "interview";
    const completed = report || row.status === "completed";
    const score = report ? row.matchScore : normalizeHistory(row).score;
    for (const key of report ? [type] : [type, "overall"]) {
      const item = metrics[key];
      item.total++;
      if (completed) item.done++;
      if (Number.isFinite(score)) {
        item.graded++;
        item.sum += score;
        item.max = Math.max(item.max ?? 0, score);
      }
    }
    if (completed && type === "prepare") {
      const subject = row.subject || "General";
      subjects.set(subject, (subjects.get(subject) || 0) + 1);
    }
    logs++;
    const age = (now - new Date(row.createdAt).getTime()) / 86400000;
    if (age <= 7) weekActivity++;
    if (age <= 30) monthActivity++;
    if (recentLogs.length === 20 && row.createdAt <= recentLogs.at(-1).createdAt) return;
    const label = type[0].toUpperCase() + type.slice(1);
    recentLogs.push({
      id: `${type}-${row._id}`, type: label, score: score ?? null,
      title: row.title || row.role || row.topic || row.subject || row.language || label,
      status: report ? "Generated" : completed ? "Completed" : "In Progress",
      createdAt: row.createdAt,
      duration: row.completedAt ? `${Math.max(1, Math.round((row.completedAt - row.createdAt) / 60000))} min` : "—",
    });
    recentLogs.sort((a, b) => b.createdAt - a.createdAt);
    if (recentLogs.length > 20) recentLogs.pop();
  }
  function result() {
    const totals = { logs }, averages = {}, maxScores = {};
    for (const [type, m] of Object.entries(metrics)) {
      totals[type + "All"] = m.total;
      totals[type + "Done"] = m.done;
      averages[type] = m.graded ? Math.round(m.sum / m.graded) : null;
      maxScores[type] = m.max;
    }
    const top = [...subjects].sort((a, b) => b[1] - a[1])[0];
    return {
      totals, averages, maxScores, recentLogs, weekActivity, monthActivity,
      completionRate: totals.overallAll ? Math.round(100 * totals.overallDone / totals.overallAll) : 0,
      topSubject: top ? `${top[0]} (${top[1]})` : "No prepare sessions yet",
    };
  }
  return { add, result };
}
