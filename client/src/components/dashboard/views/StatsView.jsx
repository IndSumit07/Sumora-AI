import { useEffect, useState } from "react";
import {
  Activity,
  BarChart2,
  BookOpen,
  Clock3,
  ClipboardList,
  Gauge,
  Loader2,
  Mic,
  Sparkles,
  TrendingUp,
} from "lucide-react";
import api from "../../../lib/api";

const REFRESH_SECONDS = 120;

const formatDate = (value) =>
  new Date(value).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });

const percent = (score) => score == null ? "—" : `${score}%`;

const formatCountdown = (secondsLeft) => {
  const mm = String(Math.floor(secondsLeft / 60)).padStart(2, "0");
  const ss = String(secondsLeft % 60).padStart(2, "0");
  return `${mm}:${ss}`;
};

const scoreTone = (score) => {
  if (score >= 75) return "text-green-600 dark:text-green-400";
  if (score >= 50) return "text-amber-600 dark:text-amber-400";
  return "text-red-600 dark:text-red-400";
};

const ProgressRow = ({ label, value }) => (
  <div className="space-y-1.5">
    <div className="flex items-center justify-between text-xs">
      <span className="text-gray-500 dark:text-gray-400">{label}</span>
      <span className={`font-semibold ${scoreTone(value)}`}>{percent(value)}</span>
    </div>
    <div className="h-2 w-full rounded-full bg-gray-100 dark:bg-[#252525] overflow-hidden">
      <div
        className="h-full rounded-full bg-[#ea580c]"
        style={{ width: `${value ?? 0}%` }}
      />
    </div>
  </div>
);

const StatsCard = ({ title, value, subtitle, icon, color = "#ea580c" }) => {
  const IconComponent = icon;
  return (
    <div className="rounded-2xl border border-gray-200 dark:border-[#2a2a2a] bg-white dark:bg-[#161616] p-5 shadow-sm hover:shadow-md transition-shadow">
      <div className="flex items-center justify-between mb-3">
        <p className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider">
          {title}
        </p>
        <div
          className="h-8 w-8 rounded-lg flex items-center justify-center flex-shrink-0"
          style={{ background: `${color}18`, color }}
        >
          <IconComponent size={16} />
        </div>
      </div>
      <p className="text-3xl font-bold text-gray-900 dark:text-white mb-1">
        {value}
      </p>
      <p className="text-xs text-gray-500 dark:text-gray-400">{subtitle}</p>
    </div>
  );
};

const FeatureSummaryCard = ({ title, avgValue, maxValue, total, icon, color = "#ea580c" }) => {
  const IconComponent = icon;
  return (
    <div
      className="relative rounded-2xl border-2 border-transparent p-4 overflow-hidden group hover:shadow-md transition-all duration-200 bg-white dark:bg-[#161616]"
      style={{
        backgroundImage: `linear-gradient(white, white) padding-box, linear-gradient(135deg, ${color}40, ${color}10) border-box`,
      }}
    >
      <div
        className="absolute inset-0 opacity-5 group-hover:opacity-10 transition-opacity"
        style={{ background: `radial-gradient(circle at top right, ${color}, transparent 70%)` }}
      />
      <div className="flex items-center justify-between mb-3 relative z-10">
        <p className="text-sm font-bold text-gray-900 dark:text-white">{title}</p>
        <div
          className="h-8 w-8 rounded-xl flex items-center justify-center"
          style={{ background: `${color}18`, color }}
        >
          <IconComponent size={15} />
        </div>
      </div>
      <div className="grid grid-cols-3 gap-2 text-center relative z-10">
        {[
          { label: "Avg", val: percent(avgValue), tone: scoreTone(avgValue) },
          { label: "Max", val: percent(maxValue), tone: scoreTone(maxValue) },
          { label: "Total", val: total, tone: "text-gray-900 dark:text-white" },
        ].map(({ label, val, tone }) => (
          <div key={label} className="rounded-xl py-2" style={{ background: `${color}08` }}>
            <p className="text-[10px] text-gray-500 dark:text-gray-400 mb-0.5">{label}</p>
            <p className={`text-sm font-bold ${tone}`}>{val}</p>
          </div>
        ))}
      </div>
    </div>
  );
};

const StatsView = () => {
  const [model, setModel] = useState(null);
  const [error, setError] = useState("");
  const [secondsToRefresh, setSecondsToRefresh] = useState(REFRESH_SECONDS);
  const [lastUpdated, setLastUpdated] = useState(null);
  const isRefreshLocked = secondsToRefresh > 0;
  useEffect(() => {
    if (isRefreshLocked && model) return;
    const controller = new AbortController();
    api.get("/interview/stats", { signal: controller.signal })
      .then(({ data }) => {
        setModel(data);
        setLastUpdated(new Date());
        setSecondsToRefresh(REFRESH_SECONDS);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError("Failed to load stats.");
      });
    return () => controller.abort();
  }, [isRefreshLocked, model]);

  useEffect(() => {
    const tick = setInterval(() => {
      setSecondsToRefresh((prev) => {
        if (prev <= 0) return 0;
        return prev - 1;
      });
    }, 1000);

    return () => clearInterval(tick);
  }, []);

  if (!model && !error) {
    return (
      <div className="h-full flex items-center justify-center px-6">
        <div className="flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400">
          <Loader2 size={16} className="animate-spin" />
          Loading your stats
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="h-full px-6 py-10">
        <div className="max-w-3xl mx-auto rounded-2xl border border-red-200 dark:border-red-900/50 bg-red-50 dark:bg-red-900/10 p-5">
          <p className="text-sm font-medium text-red-700 dark:text-red-300">
            {error}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="max-w-6xl mx-auto px-6 py-8 space-y-6">
        <section className="relative overflow-hidden rounded-3xl border border-[#ea580c]/25 bg-gradient-to-br from-[#fff7ed] via-[#fffaf5] to-white dark:from-[#20130c] dark:via-[#151311] dark:to-[#0f0f0f] p-7 sm:p-8 shadow-[0_20px_50px_rgba(234,88,12,0.08)] dark:shadow-none">
          <div className="absolute -right-24 -top-24 h-72 w-72 rounded-full bg-[#ea580c]/12 blur-3xl pointer-events-none" />
          <div className="absolute -left-20 -bottom-24 h-64 w-64 rounded-full bg-orange-200/30 dark:bg-orange-900/20 blur-3xl pointer-events-none" />
          <div className="relative z-10 flex items-start justify-between gap-6 flex-wrap">
            <div>
              <p className="text-[11px] uppercase tracking-[0.18em] font-semibold text-[#ea580c] mb-2 inline-flex items-center gap-1.5">
                <Sparkles size={12} />
                Performance Snapshot
              </p>
              <h1 className="text-2xl sm:text-3xl font-semibold text-gray-900 dark:text-white">
                Stats & Activity Center
              </h1>
              <p className="text-sm text-gray-600 dark:text-gray-400 mt-2 max-w-2xl">
                Professional analytics for your interview practice, preparation
                sessions, and resume analysis progress.
              </p>
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-2">
                {isRefreshLocked
                  ? `Auto-refresh in ${formatCountdown(secondsToRefresh)}`
                  : "Refreshing stats…"}
                {lastUpdated
                  ? ` • Last updated ${lastUpdated.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
                  : ""}
              </p>
            </div>
            <div className="flex items-start gap-3">
              <div className="rounded-2xl border border-gray-200 dark:border-[#2a2a2a] bg-white/80 dark:bg-[#161616]/80 px-4 py-3 min-w-[150px]">
                <p className="text-[11px] text-gray-500 dark:text-gray-400 inline-flex items-center gap-1.5">
                  <Gauge size={12} /> Practice average
                </p>
                <p
                  className={`text-2xl font-bold ${scoreTone(model.averages.overall)}`}
                >
                  {percent(model.averages.overall)}
                </p>
              </div>
            </div>
          </div>
        </section>

        <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatsCard
            title="Interviews Completed"
            value={model.totals.interviewDone}
            subtitle="Job-based live interviews"
            icon={Mic}
            color="#ea580c"
          />
          <StatsCard
            title="Prepare Sessions"
            value={model.totals.prepareDone}
            subtitle="Topic-focused practice done"
            icon={BookOpen}
            color="#7c3aed"
          />
          <StatsCard
            title="Analyses Generated"
            value={model.totals.analysisDone}
            subtitle="Resume and JD analysis reports"
            icon={BarChart2}
            color="#0ea5e9"
          />
          <StatsCard
            title="Activity Logs"
            value={model.totals.logs}
            subtitle="Combined timeline entries"
            icon={ClipboardList}
            color="#10b981"
          />
        </section>

        <section className="grid gap-4 lg:grid-cols-3">
          <div className="lg:col-span-2 rounded-2xl border border-gray-200 dark:border-[#2a2a2a] bg-white dark:bg-[#161616] p-5 sm:p-6 shadow-sm">
            <div className="flex items-center justify-between mb-5">
              <h2 className="text-sm font-semibold text-gray-900 dark:text-white">
                Score Averages
              </h2>
              <span className="text-xs text-gray-500 dark:text-gray-400">
                Across completed work
              </span>
            </div>
            <div className="space-y-4">
              <ProgressRow
                label="Interview average"
                value={model.averages.interview}
              />
              <ProgressRow
                label="Prepare average"
                value={model.averages.prepare}
              />
              <ProgressRow
                label="Analysis match average"
                value={model.averages.analysis}
              />
              <ProgressRow
                label="Coding average"
                value={model.averages.coding}
              />
            </div>

            <div className="mt-6 pt-5 border-t border-gray-100 dark:border-[#222]">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400 mb-3 inline-flex items-center gap-1.5">
                <Clock3 size={12} /> Max and Average by Feature
              </h3>
              <div className="grid gap-3 sm:grid-cols-2">
                <FeatureSummaryCard
                  title="Interview"
                  avgValue={model.averages.interview}
                  maxValue={model.maxScores.interview}
                  total={model.totals.interviewAll}
                  icon={Mic}
                  color="#ea580c"
                />
                <FeatureSummaryCard
                  title="Prepare"
                  avgValue={model.averages.prepare}
                  maxValue={model.maxScores.prepare}
                  total={model.totals.prepareAll}
                  icon={BookOpen}
                  color="#7c3aed"
                />
                <FeatureSummaryCard
                  title="Analysis"
                  avgValue={model.averages.analysis}
                  maxValue={model.maxScores.analysis}
                  total={model.totals.analysisDone}
                  icon={BarChart2}
                  color="#0ea5e9"
                />
                <FeatureSummaryCard
                  title="Coding"
                  avgValue={model.averages.coding}
                  maxValue={model.maxScores.coding}
                  total={model.totals.codingAll}
                  icon={TrendingUp}
                  color="#10b981"
                />
              </div>
            </div>
          </div>

          <div className="rounded-2xl border border-gray-200 dark:border-[#2a2a2a] bg-white dark:bg-[#161616] p-5 sm:p-6 shadow-sm">
            <div className="flex items-center gap-2 mb-5">
              <TrendingUp size={16} className="text-[#ea580c]" />
              <h2 className="text-sm font-semibold text-gray-900 dark:text-white">
                Highlights
              </h2>
            </div>
            <div className="space-y-3 text-sm">
              <div className="rounded-xl bg-gray-50 dark:bg-[#1e1e1e] px-3.5 py-3">
                <p className="text-gray-500 dark:text-gray-400 text-xs">
                  Completion rate
                </p>
                <p className="text-lg font-semibold text-gray-900 dark:text-white">
                  {model.completionRate}%
                </p>
              </div>
              <div className="rounded-xl bg-gray-50 dark:bg-[#1e1e1e] px-3.5 py-3">
                <p className="text-gray-500 dark:text-gray-400 text-xs">
                  Activity in last 7 days
                </p>
                <p className="text-lg font-semibold text-gray-900 dark:text-white">
                  {model.weekActivity}
                </p>
              </div>
              <div className="rounded-xl bg-gray-50 dark:bg-[#1e1e1e] px-3.5 py-3">
                <p className="text-gray-500 dark:text-gray-400 text-xs">
                  Activity in last 30 days
                </p>
                <p className="text-lg font-semibold text-gray-900 dark:text-white">
                  {model.monthActivity}
                </p>
              </div>
              <div className="rounded-xl bg-gray-50 dark:bg-[#1e1e1e] px-3.5 py-3">
                <p className="text-gray-500 dark:text-gray-400 text-xs">
                  Top prepare subject
                </p>
                <p className="text-sm font-semibold text-gray-900 dark:text-white truncate">
                  {model.topSubject}
                </p>
              </div>
            </div>
          </div>
        </section>

        <section className="rounded-2xl border border-gray-200 dark:border-[#2a2a2a] bg-white dark:bg-[#161616] overflow-hidden">
          <div className="flex items-center justify-between px-5 sm:px-6 py-4 border-b border-gray-100 dark:border-[#222]">
            <div className="flex items-center gap-2">
              <Activity size={15} className="text-[#ea580c]" />
              <h2 className="text-sm font-semibold text-gray-900 dark:text-white">
                Recent Logs
              </h2>
            </div>
            <span className="text-xs text-gray-500 dark:text-gray-400">
              Latest 20 entries
            </span>
          </div>

          {model.recentLogs.length === 0 ? (
            <div className="px-6 py-10 text-center text-sm text-gray-500 dark:text-gray-400">
              No activity yet. Start an interview, prepare session, or analysis
              to populate stats.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full text-sm">
                <thead>
                  <tr className="bg-gray-50 dark:bg-[#1b1b1b] text-gray-500 dark:text-gray-400 text-xs uppercase tracking-wider">
                    <th className="px-5 sm:px-6 py-3 text-left font-semibold">
                      Type
                    </th>
                    <th className="px-5 sm:px-6 py-3 text-left font-semibold">
                      Title
                    </th>
                    <th className="px-5 sm:px-6 py-3 text-left font-semibold">
                      Status
                    </th>
                    <th className="px-5 sm:px-6 py-3 text-left font-semibold">
                      Score
                    </th>
                    <th className="px-5 sm:px-6 py-3 text-left font-semibold">
                      Date
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {model.recentLogs.map((row) => (
                    <tr
                      key={row.id}
                      className="border-t border-gray-100 dark:border-[#222] text-gray-700 dark:text-gray-300"
                    >
                      <td className="px-5 sm:px-6 py-3.5">
                        <span className="inline-flex px-2.5 py-1 rounded-full text-xs font-medium bg-[#ea580c]/10 text-[#ea580c]">
                          {row.type}
                        </span>
                      </td>
                      <td className="px-5 sm:px-6 py-3.5">
                        <span className="font-medium text-gray-900 dark:text-gray-100">
                          {row.title}
                        </span>
                      </td>
                      <td className="px-5 sm:px-6 py-3.5 text-gray-500 dark:text-gray-400">
                        {row.status}
                      </td>
                      <td className="px-5 sm:px-6 py-3.5">
                        {typeof row.score === "number" ? (
                          <span
                            className={`font-semibold ${scoreTone(row.score)}`}
                          >
                            {row.score}%
                          </span>
                        ) : (
                          <span className="text-gray-400 dark:text-gray-500">
                            -
                          </span>
                        )}
                      </td>
                      <td className="px-5 sm:px-6 py-3.5 text-gray-500 dark:text-gray-400">
                        {formatDate(row.createdAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
};

export default StatsView;
