import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import api from "../../lib/api";

function PlanSetup({ id, taskId, Screen }) {
  const [target, setTarget] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    api.get("/interview/targets/" + encodeURIComponent(id), { signal: controller.signal })
      .then(({ data }) => setTarget(data.target))
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [id]);
  const task = target?.tasks.find(item => item._id === taskId);
  if (failed || (target && taskId && !task)) return (
    <p className="p-6 text-sm text-gray-500">Plan unavailable. <Link className="text-[#ea580c]" to="/dashboard/coach">Return to plans</Link></p>
  );
  if (!target) return <p className="p-6 text-sm text-gray-500">Loading practice…</p>;
  return <Screen target={target} task={task} />;
}

// Keep job descriptions out of URLs and reload the plan under the active account.
export default function PracticeRoute({ screen: Screen }) {
  const [params] = useSearchParams();
  const id = params.get("target");
  const taskId = params.get("task");
  return id ? <PlanSetup key={id + taskId} id={id} taskId={taskId} Screen={Screen}/> : <Screen/>;
}
