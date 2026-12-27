import { useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ArrowRight, BookOpen, CalendarDays, Check, ChevronLeft, Mic, Plus, Sparkles, Trash2 } from "lucide-react";
import toast from "react-hot-toast";
import api from "../../lib/api";

const base = "/dashboard/coach";
const panel = "min-w-0 [overflow-wrap:anywhere] rounded-2xl border border-gray-200 bg-white p-5 dark:border-[#2a2a2a] dark:bg-[#161616]";
const field = "mt-2 w-full rounded-xl border border-gray-200 bg-white p-3 text-sm font-normal text-gray-900 focus:border-[#ea580c] focus:outline-none dark:border-[#333] dark:bg-[#202020] dark:text-white";
const primary = "inline-flex items-center justify-center gap-2 rounded-xl bg-[#ea580c] px-4 py-3 text-sm font-semibold text-white hover:bg-[#d24e0b] disabled:opacity-50";
const muted = "text-sm leading-relaxed text-gray-500 dark:text-gray-400";
const back = "mb-5 inline-flex items-center gap-1 text-sm text-gray-500 hover:text-[#ea580c]";

function today() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

const dateLabel = date => new Date(date + "T12:00:00").toLocaleDateString(undefined,
  { weekday: "short", month: "short", day: "numeric" });

function CreatePlan({ report, navigate }) {
  const [saving, setSaving] = useState(false);
  async function save(event) {
    event.preventDefault();
    if (saving) return;
    const values = Object.fromEntries(new FormData(event.currentTarget));
    setSaving(true);
    try {
      const { data } = await api.post("/interview/targets", {
        ...values, minutes: Number(values.minutes), reportId: report?._id,
        startDate: today(), interviewDate: values.interviewDate || undefined,
      });
      navigate(base + "/" + data.id, { replace: true });
    } catch (error) {
      toast.error(error.response?.data?.message || "Could not save this plan.");
      setSaving(false);
    }
  }
  return (
    <form onSubmit={save} className={panel + " mx-auto max-w-2xl space-y-5"}>
      <div>
        <h1 className="text-xl font-bold">Prepare for a job</h1>
        <p className={muted + " mt-1"}>Get up to seven days of practice, starting today. Add an interview date to shorten the plan.</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <label>Target role<input name="role" className={field} required maxLength={150} placeholder="Backend engineer" defaultValue={(report?.role || report?.title)?.slice(0, 150)} /></label>
        <label>Company (optional)<input name="company" maxLength={120} placeholder="Company name" className={field} /></label>
        <label>Interview date (optional)<input type="date" min={today()} name="interviewDate" className={field} /></label>
        <label>Daily practice time<select name="minutes" defaultValue="20" className={field}>
          {[10, 15, 20, 30, 45, 60].map(n => <option key={n} value={n}>{n} minutes</option>)}
        </select></label>
      </div>
      <label className="block">Job description<textarea name="jobDescription" className={field} required rows={6} maxLength={5000} defaultValue={report?.jobDescription?.slice(0, 5000)} placeholder="Paste the responsibilities and requirements here." /></label>
      {report && <p className={muted}>Your report’s priority skills will help shape the exercises. You can edit the role and description above.</p>}
      <button disabled={saving} className={primary}><Sparkles size={16} />{saving ? "Building your plan…" : "Create my plan"}</button>
      <p className={muted}>Creating a plan uses no tokens. Voice practice and mock interviews still ask for confirmation.</p>
    </form>
  );
}

function Plan({ target, coach, navigate }) {
  const [tasks, setTasks] = useState(target.tasks);
  const [busy, setBusy] = useState(false);
  const completed = tasks.filter(task => task.done).length;
  const next = tasks.find(task => !task.done);
  async function toggle(task) {
    setBusy(true);
    try {
      await api.patch(`/interview/targets/${target._id}/tasks/${task._id}`, { done: !task.done });
      setTasks(prev => prev.map(t => t._id === task._id ? { ...t, done: !t.done } : t));
    } catch {
      toast.error("Progress was not saved. Try again.");
    } finally { setBusy(false); }
  }
  async function remove() {
    if (!window.confirm("Delete this practice plan? Your interviews and reports will stay in history.")) return;
    setBusy(true);
    try {
      await api.delete("/interview/targets/" + target._id);
      navigate(base, { replace: true });
    } catch {
      toast.error("Could not delete this plan.");
      setBusy(false);
    }
  }
  return <>
    <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 className="text-2xl font-bold">{target.role}</h1>
        <p className={muted}>{[target.company, target.interviewDate && "Interview " + dateLabel(target.interviewDate), target.minutes + " min a day"].filter(Boolean).join(" · ")}</p>
      </div>
      <Link to={`/dashboard/interview?target=${target._id}`} className={primary}><Mic size={15}/> Mock interview · 20 tokens</Link>
    </div>
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_310px]">
      <div className={panel}>
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-base font-semibold">Daily practice</h2>
          <span className={muted}>{completed} of {tasks.length} complete</span>
        </div>
        <progress aria-label="Practice progress" className="my-4 h-2 w-full accent-[#ea580c]" max={tasks.length} value={completed}/>
        {target.source === "guided" && <p className={muted}>AI planning was unavailable. These guided exercises are ready to use.</p>}
        <p className={muted}>Check off an exercise yourself or finish a scored session on its selected topic.</p>
        <ol className="divide-y divide-gray-100 dark:divide-[#2a2a2a]">
          {tasks.map(task => <li key={task._id} className="flex gap-3 py-5">
            <button type="button" disabled={busy} aria-pressed={task.done} aria-label={"Mark " + task.topic + (task.done ? " incomplete" : " complete")} onClick={() => toggle(task)}
              className={"mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border " + (task.done ? "border-green-600 bg-green-600 text-white" : "border-gray-300 hover:border-orange-600")}>
              {task.done && <Check size={15}/>}
            </button>
            <div className="min-w-0 break-words">
              <p className="mb-1 text-xs font-medium text-gray-500">{dateLabel(task.date)}{task.date === today() ? " · Today" : ""}</p>
              <h3 className="font-semibold">{task.topic}</h3>
              <p className={muted + " mt-1"}>{task.exercise}</p>
              <Link className="mt-3 inline-flex items-center gap-1.5 text-xs font-semibold text-[#ea580c]" to={`/dashboard/prepare?target=${target._id}&task=${task._id}`}>
                <BookOpen size={14}/> Practice this topic · 20 tokens
              </Link>
            </div>
          </li>)}
        </ol>
      </div>
      <aside className="space-y-4">
        <section className={panel}>
          <h2 className="mb-3 flex items-center gap-2 font-semibold"><Sparkles size={16} className="text-[#ea580c]"/> Coach feedback</h2>
          {Number.isFinite(coach.latest) && <p className="mb-2 text-sm font-semibold">
            Latest score {coach.latest}/100
            {Number.isFinite(coach.trend) && <span className={muted}> · {coach.trend > 0 ? "+" : ""}{coach.trend} since last session</span>}
          </p>}
          <p className={muted}>{coach.advice || (coach.sessions ? "Keep testing your answers with fresh examples." : "Complete a scored mock or topic session from this plan for personalized feedback.")}</p>
          {coach.focus.map(item => <div className="mt-4 border-t border-gray-100 pt-4 dark:border-[#333]" key={item.label}>
            <h3 className="font-semibold">{item.label} · {item.latest}/10 latest</h3>
            <p className="my-1 text-xs text-[#ea580c]">{item.latest >= 7 ? "Improving" : item.low > 1 ? "Recurring" : "Watch"} · Below 7 in {item.low} of {item.samples} sessions</p>
            <p className={muted}>{item.tip}</p>
          </div>)}
          <p className="mt-4 text-xs text-gray-500">Based on {coach.sessions} recent scored sessions for this job.</p>
        </section>
        <section className={panel}>
          <p className="mb-2 font-semibold">{next ? "Next exercise" : "Plan complete"}</p>
          <p className={muted}>{next?.topic || "Try a mock interview to check your progress."}</p>
        </section>
        <button className="flex items-center gap-1.5 px-2 text-xs text-gray-500 hover:text-red-500" disabled={busy} onClick={remove}><Trash2 size={14}/> Delete plan</button>
      </aside>
    </div>
  </>;
}

function CoachContent({ id, reportId }) {
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const creating = id === "new";
  useEffect(() => {
    if (creating && !reportId) return;
    const controller = new AbortController();
    const path = creating ? "/interview/report/" + encodeURIComponent(reportId) : "/interview/targets" + (id ? "/" + encodeURIComponent(id) : "");
    api.get(path, { signal: controller.signal }).then(res => setData(res.data)).catch(err => {
      if (!controller.signal.aborted) setError(err.response?.data?.message || "Could not load your plans.");
    });
    return () => controller.abort();
  }, [creating, id, reportId]);
  if (error) return <p role="alert">{error}</p>;
  if (!data && (!creating || reportId)) return <p className={muted}>Loading your plan…</p>;
  if (creating) return <CreatePlan report={data?.report} navigate={navigate}/>;
  if (id) return <Plan {...data} navigate={navigate}/>;
  return <>
    <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
      <div><h1 className="text-2xl font-bold">My practice plans</h1><p className={muted}>Choose a job to see your daily exercises and interview feedback.</p></div>
      <Link className={primary} to={base + "/new"}><Plus size={16}/> New plan</Link>
    </div>
    {data.targets.length === 0 && <div className={panel}>
      <CalendarDays className="mb-4 text-[#ea580c]"/><h2 className="mb-2 text-base font-semibold">Start with a job description</h2>
      <p className={muted}>Create a plan above, or open a résumé report and choose “Prepare for this job” to include its priority skills.</p>
      <Link to="/dashboard/analyze" className="mt-4 inline-block font-semibold text-[#ea580c]">Open résumé analysis →</Link>
    </div>}
    <div className="grid gap-4 md:grid-cols-2">{data.targets.map(t => <Link className={panel + " hover:border-[#ea580c]"} key={t._id} to={base + "/" + t._id}>
      <div className="flex items-center justify-between gap-3"><h2 className="text-base font-semibold">{t.role}</h2><ArrowRight size={16}/></div>
      <p className={muted}>{[t.company, t.minutes + " min a day", t.completed + "/" + t.total + " done"].filter(Boolean).join(" · ")}</p>
      <p className="mt-4 text-sm font-medium text-[#ea580c]">{t.next?.topic || "Plan complete"}</p>
    </Link>)}</div>
  </>;
}

export default function CoachView() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const reportId = params.get("report");
  return <div className="mx-auto max-w-5xl [overflow-wrap:anywhere] p-5 text-sm text-gray-900 dark:text-white md:p-8">
    {id && <Link className={back} to={base}><ChevronLeft size={14}/> All plans</Link>}
    <CoachContent key={`${id}-${reportId}`} id={id} reportId={reportId}/>
  </div>;
}
