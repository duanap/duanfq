import { useEffect, useState } from "react";

const names = {
  queued: "等待发布",
  done: "已更新快照",
  stale: "修订有变化，未发布",
  cancelled: "已取消",
};
interface Job {
  id: number;
  revision: number;
  runAt: number;
  state: keyof typeof names;
}

export default function PublishTime({
  id,
  revision,
  dirty,
  csrf,
  request,
  onUnauthorized,
}: {
  id: number;
  revision: number;
  dirty: boolean;
  csrf: string;
  request: <T>(url: string, options?: RequestInit) => Promise<T>;
  onUnauthorized: () => void;
}) {
  const [date, setDate] = useState("");
  const [busy, setBusy] = useState(false);
  const [generation, refresh] = useState(0);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [feedback, notify] = useState({ message: "", error: false });
  const path = `/content/${id}/schedule`;
  function reportError(error: unknown) {
    if (error instanceof Error && "status" in error && error.status === 401)
      onUnauthorized();
    notify({
      message: error instanceof Error ? error.message : "暂时无法读取发布计划",
      error: true,
    });
  }
  useEffect(() => {
    let live = true;
    request<{ data: Job[] }>(path)
      .then((result) => {
        if (live) setJobs(result.data);
      })
      .catch((error) => {
        if (live) reportError(error);
      });
    return () => {
      live = false;
    };
  }, [path, generation, request]);
  async function task(job?: number) {
    if (busy) return;
    setBusy(true);
    notify({ message: "", error: false });
    try {
      if (job)
        await request(path + "/" + job, {
          method: "DELETE",
          headers: { "x-csrf-token": csrf },
        });
      else {
        const runAt = new Date(date).getTime();
        if (!Number.isFinite(runAt) || runAt <= Date.now())
          throw new Error("选择将来的实际时间");
        await request(path, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-csrf-token": csrf },
          body: JSON.stringify({ revision, runAt }),
        });
        setDate("");
      }
      notify({
        message: job ? "已取消定时发布" : "定时发布已保存",
        error: false,
      });
      refresh(generation + 1);
    } catch (error) {
      reportError(error);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label="定时发布">
      <h3>定时发布</h3>
      <p>
        <small>
          只发布已保存的当前修订。草稿变化后原计划不会自动改发新版。时间按本机时区解释。
        </small>
      </p>
      <form
        className="actions"
        onSubmit={(event) => {
          event.preventDefault();
          void task();
        }}
      >
        <label>
          日期与时间
          <input
            required
            disabled={busy || dirty}
            type="datetime-local"
            value={date}
            onChange={(e) => setDate(e.currentTarget.value)}
          />
        </label>
        <button type="submit" disabled={busy || dirty}>
          保存计划
        </button>
      </form>
      {feedback.message && (
        <p role={feedback.error ? "alert" : "status"}>{feedback.message}</p>
      )}
      {jobs.length > 0 && (
        <ul>
          {jobs.map((job) => (
            <li key={job.id}>
              <time dateTime={new Date(job.runAt).toISOString()}>
                {new Date(job.runAt).toLocaleString("zh-CN")}
              </time>
              {" · "}
              {names[job.state]}
              {job.state === "queued" && (
                <button disabled={busy} onClick={() => void task(job.id)}>
                  取消计划
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
