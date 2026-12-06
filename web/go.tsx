import { useState } from "react";
import { post } from "./api";
import { useLoad } from "./hooks";
import { Err, useAction } from "./pages";

type Step = { key: string; title: string; status: "pending" | "done" | "skipped"; note?: string };
type GoState = {
  id: string;
  title?: string; warnings?: string[];
  job: { topic: string; style: string; research: boolean; steps: Step[]; check: { status: "none" | "waiting" | "approved" | "vetoed"; autoPassAt?: string; note?: string; by?: string } } | null;
  policy?: { pass: "ask" | "auto"; vetoHours: number };
  waitingOn?: "person-check" | "person-voice" | "agent" | "done";
  rough?: boolean;
};

const WAIT_TEXT: Record<string, string> = {
  agent: "Your helper is working on the next step.",
  "person-check": "Your turn: watch the rough preview and say go or send it back.",
  "person-voice": "Your turn: record your voice, one clip card per line.",
  done: "All done.",
};

function until(iso: string | undefined): string {
  if (!iso) return "";
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return "any moment";
  const h = Math.floor(ms / 3_600_000), m = Math.round((ms % 3_600_000) / 60_000);
  return h ? `${h} h ${m} min` : `${m} min`;
}

/** The big start: topic, optional research, a style or Default. Shows the one brief to hand to a helper. */
export function GoStart({ brands }: { brands: string[] }) {
  const [topic, setTopic] = useState("");
  const [brand, setBrand] = useState(brands[0] ?? "A");
  const [research, setResearch] = useState(false);
  const [style, setStyle] = useState("default");
  const groups = useLoad<{ id: string; title: string }[]>("/style-groups");
  const [res, setRes] = useState<{ id: string; prompt: string }>();
  const [copied, setCopied] = useState(false);
  const [busy, err, run] = useAction();
  return (
    <div className="card go-start">
      <h3>Make a video</h3>
      <p className="muted">Tell your helper the topic. It writes the script and builds a rough preview with everything except your voice. You just check it.</p>
      <div className="row">
        <input className="grow" placeholder="Topic or niche, e.g. our cozy city builder" value={topic} onChange={(e) => setTopic(e.target.value)} />
        <select value={brand} onChange={(e) => setBrand(e.target.value)}>{brands.map((b) => <option key={b} value={b}>Brand {b}</option>)}</select>
      </div>
      <div className="row">
        <label><input type="checkbox" checked={research} onChange={(e) => setResearch(e.target.checked)} /> Research first</label>
        <select value={style} onChange={(e) => setStyle(e.target.value)}>
          <option value="default">Default (let the helper choose)</option>
          {(groups.data ?? []).map((g) => <option key={g.id} value={g.title}>{g.title}</option>)}
        </select>
        <button className="btn primary" disabled={busy || !topic.trim()} onClick={() => void run(async () => setRes(await post("/go", { topic, brand, research, style })))}>Go</button>
      </div>
      {res && (
        <div className="go-brief">
          <p><b>Started.</b> Now give this to your helper (Claude Code with the studio connected). It does the rest and the video appears on Home when it needs you.</p>
          <textarea readOnly rows={6} value={res.prompt} />
          <div className="row">
            <button className="btn" onClick={() => { void navigator.clipboard.writeText(res.prompt).then(() => setCopied(true)); }}>{copied ? "Copied" : "Copy for my helper"}</button>
            <a className="btn" href={`#/project/${res.id}`}>Open the video</a>
          </div>
          <p className="muted">No helper connected? You can still do every step yourself on the video's page.</p>
        </div>
      )}
      <Err msg={err} />
    </div>
  );
}

/** Progress strip for a Go video, and the preview check: watch, approve or send back. */
export function GoStrip({ id, onChange }: { id: string; onChange: () => void }) {
  const { data, reload } = useLoad<GoState>(`/projects/${id}/go`);
  const [note, setNote] = useState("");
  const [asking, setAsking] = useState(false);
  const [busy, err, run] = useAction();
  const j = data?.job;
  if (!j) return null;
  const decide = (verdict: "approve" | "veto") => run(async () => { await post(`/projects/${id}/go/decide`, { verdict, note }); setNote(""); setAsking(false); reload(); onChange(); });
  return (
    <div className="card go-strip">
      <div className="go-steps">
        {j.steps.map((s) => <span key={s.key} className={`go-step ${s.status}`} title={s.note}>{s.status === "done" ? "✓ " : s.status === "skipped" ? "– " : ""}{s.title}</span>)}
      </div>
      <p className="muted"><strong>{data.title ?? j.topic}</strong> <small>(#{id.slice(-4)})</small>. {WAIT_TEXT[data.waitingOn ?? "agent"]}</p>
      {(data.warnings ?? []).map((w) => <p key={w} className="error">{w}</p>)}
      {j.check.status === "vetoed" && <p className="error">Sent back: {j.check.note}. Your helper is fixing it.</p>}
      {j.check.status === "waiting" && (
        <div className="go-check">
          <video className="player" controls src={`/file/project/${id}/renders/preview.mp4`} />
          <p><strong>Preview check for “{data.title ?? j.topic}”</strong> <small className="muted">(#{id.slice(-4)})</small></p>
          <p>This is a rough cut with a placeholder voice. Captions, cuts and music are the real thing.</p>
          {j.check.autoPassAt && <p className="muted">It goes ahead by itself in {until(j.check.autoPassAt)} unless you send it back.</p>}
          <div className="row">
            <button className="btn primary" disabled={busy} onClick={() => void decide("approve")}>Approve the rough preview</button>
            <button className="btn" disabled={busy} onClick={() => setAsking(!asking)}>Send it back</button>
          </div>
          {asking && (
            <div className="row">
              <input className="grow" placeholder="What should change?" value={note} onChange={(e) => setNote(e.target.value)} />
              <button className="btn" disabled={busy || !note.trim()} onClick={() => void decide("veto")}>Send</button>
            </div>
          )}
        </div>
      )}
      {j.check.status === "approved" && <p className="muted">{j.check.by === "auto" ? "Passed by itself, no veto." : "You approved the preview."}</p>}
      <Err msg={err} />
    </div>
  );
}
