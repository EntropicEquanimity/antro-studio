import { useState } from "react";
import { post, get } from "./api";
import { useLoad } from "./hooks";
import { Err, Loading, useAction } from "./pages";
import { Ring } from "./ring";

/*
 * Script options: 3 drafts side by side, pick one. Self-contained (own file, own sopt-* styles) so it
 * moves into the full-width layout unchanged. Every button calls the same API an agent uses.
 */

function AskHelper({ id }: { id: string }) {
  const [text, setText] = useState("");
  const [copied, setCopied] = useState(false);
  if (!text) return <button className="btn primary" onClick={async () => setText((await get<{ text: string }>(`/projects/${id}/script-options/prompt`)).text)}>Ask my helper for 3 script options</button>;
  return (
    <div className="card idea-prompt">
      <strong>Paste this into your Claude</strong>
      <p className="muted">Claude writes three different versions and they appear here. Come back to this page when it is done.</p>
      <pre>{text}</pre>
      <div className="row">
        <button className="btn primary" onClick={() => { void navigator.clipboard?.writeText(text); setCopied(true); }}>{copied ? "Copied" : "Copy"}</button>
        <button className="btn" onClick={() => setText("")}>Close</button>
      </div>
    </div>
  );
}

function OptionCard({ o, picked, anyPicked, onPick, busy, onEdit, maxSec }: { maxSec: number; o: any; picked: boolean; anyPicked: boolean; onPick: () => void; busy: boolean; onEdit: () => void }) {
  const blocking = o.problems.filter((p: any) => p.severity === "block");
  return (
    <article className={`card sopt-card ${picked ? "picked" : ""}`}>
      <div className="row wrap">
        <span className="sopt-n">{o.id}</span>
        <strong>{o.title}</strong>
        <span className="grow" />
        {picked && <span className="pill ok">Picked</span>}
        <Ring value={blocking.length ? 0.25 : o.problems.length ? 0.7 : 1} tone={blocking.length ? "bad" : o.problems.length ? "warn" : "ok"} label={blocking.length ? "!" : o.problems.length ? "~" : "✓"} />
      </div>
      <div className="sopt-len" title={`${o.seconds} seconds`}><b style={{ width: `${Math.max(6, (o.seconds / maxSec) * 100)}%` }} /><em>{o.seconds} s</em></div>
      <div className="sopt-strip" title="One block per beat. Orange = footage you still have to film.">
        {o.beats.map((b: any, k: number) => <i key={k} className={b.shots.some((s: string) => /\bNEW\b/.test(s)) ? "new" : ""} title={b.title} />)}
      </div>
      {o.pitch && <p className="sopt-pitch">{o.pitch}</p>}
      <p className="sopt-hook">“{o.hook}”</p>
      <div className="row wrap sopt-facts">
        <span className="tag">{o.beats.length} beats</span>
        <span className={`pill ${o.newShots ? "warn" : "ok"}`} title="Shots you would have to film">{o.newShots ? `${o.newShots} new shot${o.newShots > 1 ? "s" : ""} to film` : "All footage in hand"}</span>
        {blocking.length > 0 ? <span className="pill off" title={blocking.map((p: any) => p.message).join("\n")}>{blocking.length} problem{blocking.length > 1 ? "s" : ""}</span>
          : o.problems.length > 0 ? <span className="pill warn" title={o.problems.map((p: any) => p.message).join("\n")}>{o.problems.length} note{o.problems.length > 1 ? "s" : ""}</span>
          : <span className="pill ok">Checks pass</span>}
      </div>
      <ol className="sopt-beats">
        {o.beats.map((b: any, k: number) => (
          <li key={k} className={b.shots.some((s: string) => /\bNEW\b/.test(s)) ? "new" : ""}>
            <span className="sopt-bt">{b.title}</span>
            {b.vo && <span className="sopt-vo">{b.vo}</span>}
            {b.text && <span className="sopt-tx">{b.text}</span>}
            {b.shots.map((s: string, j: number) => <span key={j} className={`sopt-shot ${/\bNEW\b/.test(s) ? "new" : ""}`}>{s}</span>)}
          </li>
        ))}
      </ol>
      <div className="row wrap">
        <button className="btn primary" disabled={busy} onClick={onPick}>{anyPicked ? "Use this one instead" : "Use this one"}</button>
        <button className="btn" disabled={busy} onClick={onEdit}>Edit first</button>
      </div>
    </article>
  );
}

export function ScriptOptions({ id, onChosen }: { id: string; onChosen: () => void }) {
  const { data, error, reload } = useLoad<any>(`/projects/${id}/script-options`);
  const [busy, err, run] = useAction(reload);
  const [editing, setEditing] = useState<{ id: string; text: string }>();
  if (data === undefined) return <Loading error={error} />;
  if (!data) return <div className="card"><p>No script options yet. A helper can write three different versions for you to compare.</p><AskHelper id={id} /></div>;
  const pick = (option: string, markdown?: string) => run(async () => { await post(`/projects/${id}/script-options/pick`, { option, markdown }); setEditing(undefined); onChosen(); });
  return (
    <div className="sopt">
      <div className="row wrap">
        <h3>Script options</h3>
        <span className="muted">{data.pickedId ? "You picked one; it is now your script below. You can switch." : "Compare, then pick one. You can edit the script afterwards."}</span>
        <AskHelper id={id} />
      </div>
      <div className="sopt-grid">
        {data.options.map((o: any) => (
          <OptionCard key={o.id} maxSec={Math.max(1, ...data.options.map((x: any) => x.seconds))} o={o} picked={data.pickedId === o.id} anyPicked={Boolean(data.pickedId)} busy={busy}
            onPick={() => pick(o.id)} onEdit={() => setEditing({ id: o.id, text: o.markdown })} />
        ))}
      </div>
      {editing && (
        <div className="card">
          <strong>Edit option {editing.id}</strong>
          <textarea className="doc" value={editing.text} onChange={(e) => setEditing({ ...editing, text: e.target.value })} spellCheck />
          <div className="row">
            <button className="btn primary" disabled={busy} onClick={() => pick(editing.id, editing.text)}>Use my edited version</button>
            <button className="btn" onClick={() => setEditing(undefined)}>Cancel</button>
          </div>
        </div>
      )}
      <Err msg={err} />
    </div>
  );
}
