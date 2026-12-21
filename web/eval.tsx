import { useState } from "react";
import { post } from "./api";
import { useLoad } from "./hooks";
import { Err, Loading, useAction } from "./pages";

interface EvalItemView {
  id: string;
  brand: string;
  format: string;
}

interface NextEval {
  item: EvalItemView | null;
  progress: { done: number; total: number };
  canUndo: boolean;
}

export function Eval() {
  const [skip, setSkip] = useState<string[]>([]);
  const [reason, setReason] = useState("");
  const [notice, setNotice] = useState<string>();
  const query = skip.length ? `/eval/next?skip=${encodeURIComponent(skip.join(","))}` : "/eval/next";
  const { data, error, reload } = useLoad<NextEval>(query);
  const [busy, err, run] = useAction(() => {
    setReason("");
    reload();
  });

  if (!data) return <Loading error={error} />;

  const { item, progress, canUndo } = data;

  const submit = (verdict: "pass" | "send_back") => {
    if (!item) return;
    void run(async () => {
      await post("/eval/label", { item: item.id, verdict, reason: reason.trim() || undefined });
      setSkip((xs) => xs.filter((x) => x !== item.id));
      setNotice(undefined);
    });
  };

  const skipCurrent = () => {
    if (!item) return;
    setReason("");
    setNotice(undefined);
    setSkip((xs) => (xs.includes(item.id) ? [item.id] : [...xs, item.id]));
  };

  const undoLast = () => {
    void run(async () => {
      const r = await post<{ undone: { item: string; verdict: "pass" | "send_back" } | null }>("/eval/undo");
      if (r.undone) {
        const undoneId = r.undone.item;
        setSkip((xs) => xs.filter((x) => x !== undoneId));
        setNotice(`Undid last label (${r.undone.verdict === "pass" ? "Yes, publish it" : "No, send it back"}).`);
      }
    });
  };

  return (
    <>
      <div className="row wrap">
        <h1 className="grow">Eval</h1>
        <span className="pill">{progress.done} / {progress.total}</span>
        <button className="btn small" disabled={busy || !canUndo} onClick={undoLast}>Undo last</button>
      </div>
      <p className="muted">Blind taste evaluation. Judge each clip on its own — judge scores are hidden here.</p>
      {notice && <p className="notice">{notice}</p>}
      <Err msg={err} />

      {progress.total === 0 ? (
        <div className="card calm">
          <strong>No eval clips yet.</strong>
          <p className="muted">Add clips with <code>studio eval add &lt;file|url&gt; --brand &lt;brand&gt;</code>.</p>
        </div>
      ) : !item ? (
        <div className="card calm">
          <strong>All done!</strong>
          <p className="muted">You labelled all {progress.total} clips. Run <code>npm run taste-report</code> to compare with the judge.</p>
        </div>
      ) : (
        <div className="card">
          <div className="row wrap">
            <span className={`tag brand${item.brand}`}>{item.brand}</span>
            <span className="muted">{item.format}</span>
            <span className="grow" />
            <span className="muted">{progress.done} / {progress.total}</span>
          </div>
          <video
            key={item.id}
            className="player"
            controls
            playsInline
            preload="metadata"
            src={`/eval/clip/${encodeURIComponent(item.id)}`}
          />
          <div className="row wrap" style={{ marginTop: 12 }}>
            <input
              className="grow"
              type="text"
              placeholder="Optional one-line reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              disabled={busy}
            />
          </div>
          <p style={{ marginTop: 10 }}><strong>Would you publish this today, as it is?</strong></p>
          <div className="row wrap">
            <button className="btn primary" disabled={busy} onClick={() => submit("pass")} title="Good enough to publish as it is">Yes, publish it</button>
            <button className="btn" disabled={busy} onClick={() => submit("send_back")} title="Not good enough: it needs changes or shouldn't go out">No, send it back</button>
            <span className="grow" />
            <button className="btn" disabled={busy} onClick={skipCurrent}>Skip</button>
          </div>
        </div>
      )}
    </>
  );
}
