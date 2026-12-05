import { useState } from "react";
import { post, put } from "./api";
import { useLoad } from "./hooks";
import { Err, Loading, useAction } from "./pages";
import { Bar, Ring, Spark, libUrl } from "./visuals";

type Criterion = { id: string; title: string; weight: number; minScore?: number; question: string; anchors: Record<string, string> };
type Rubric = { name: string; brand: string; format: string; version: number; passScore: number; criteria: Criterion[] };

function RubricCard({ r, onSaved }: { r: Rubric; onSaved: () => void }) {
  const [pass, setPass] = useState(String(r.passScore));
  const [rows, setRows] = useState<Criterion[]>(r.criteria);
  const [busy, err, run] = useAction(onSaved);
  const edit = (id: string, patch: Partial<Criterion>) => setRows((xs) => xs.map((x) => (x.id === id ? { ...x, ...patch } : x)));
  const save = () => run(() => put(`/rubrics/${r.name}`, {
    passScore: Number(pass),
    criteria: rows.map((c) => ({ id: c.id, weight: Number(c.weight), minScore: c.minScore ?? null, question: c.question, anchors: c.anchors })),
  }));
  return (
    <div className="card">
      <div className="row"><strong>Brand {r.brand}, {r.format}</strong><span className="muted">version {r.version}</span></div>
      <label className="row">Pass mark (out of 5) <input type="number" min={1} max={5} step={0.1} value={pass} onChange={(e) => setPass(e.target.value)} /></label>
      {rows.map((c) => (
        <div key={c.id} className="card">
          <div className="row wrap">
            <strong className="grow">{c.title}</strong>
            <label>Weight <input type="number" min={0.5} max={10} step={0.5} value={c.weight} onChange={(e) => edit(c.id, { weight: Number(e.target.value) })} /></label>
            <label>Must reach <select value={c.minScore ?? ""} onChange={(e) => edit(c.id, { minScore: e.target.value ? Number(e.target.value) : undefined })}>
              <option value="">Not required</option>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}
            </select></label>
          </div>
          <details>
            <summary>Wording</summary>
            <label className="field">What the judge asks<textarea rows={2} value={c.question} onChange={(e) => edit(c.id, { question: e.target.value })} /></label>
            {([["1", "Weak"], ["3", "Okay"], ["5", "Great"]] as const).map(([n, label]) => (
              <label className="field" key={n}>{label}<textarea rows={2} value={c.anchors[n] ?? ""} onChange={(e) => edit(c.id, { anchors: { ...c.anchors, [n]: e.target.value } })} /></label>
            ))}
          </details>
        </div>
      ))}
      <div className="row"><button className="btn primary" disabled={busy} onClick={save}>Save changes</button><span className="muted">Saving makes a new version and keeps the old one.</span></div>
      <Err msg={err} />
    </div>
  );
}

function Proposal({ p, onDone }: { p: { file: string; title: string; text: string }; onDone: () => void }) {
  const [busy, err, run] = useAction(onDone);
  return (
    <div className="card">
      <strong>{p.title}</strong>
      <pre style={{ whiteSpace: "pre-wrap" }}>{p.text}</pre>
      <button className="btn small" disabled={busy} onClick={() => run(() => post("/rubrics/proposals/dismiss", { file: p.file }))}>Remove suggestion</button>
      <Err msg={err} />
    </div>
  );
}

const pct = (r: number | null) => (r == null ? undefined : Math.round(r * 100));

function PickSide({ label, text, visual, won }: { label: string; text?: string; visual?: string; won?: boolean }) {
  return (
    <div className={`pickside ${won ? "won" : ""}`}>
      <small>{label}</small>
      {visual && <img loading="lazy" src={libUrl(visual)} alt="" />}
      <span>{text ?? "-"}</span>
    </div>
  );
}

export function Taste() {
  const t = useLoad<any>("/taste");
  const r = useLoad<Rubric[]>("/rubrics");
  if (!t.data || !r.data) return <Loading error={t.error ?? r.error} />;
  const reload = () => { t.reload(); r.reload(); };
  const pass = r.data[0]?.passScore;
  return (
    <>
      <h1>Taste</h1>
      <div className="tastegrid">
        <section className="card">
          <h2>How well the judge matches you</h2>
          {t.data.agreement.length === 0 ? <p className="empty">No decisions yet. Approve or send back a checked video and this fills in.</p>
            : t.data.agreement.map((a: any) => (
              <div className="gauge2" key={a.brand}>
                <Ring value={a.rate ?? undefined} max={1} mark={0.7} label={pct(a.rate) !== undefined ? `${pct(a.rate)}%` : "-"} />
                <div>
                  <strong>Brand {a.brand}</strong><br />
                  <span className="muted">Agreed {a.agreed} of {a.total} times</span><br />
                  <Spark values={a.trend} min={0} max={1} mark={0.7} />
                  {a.flag && <span className="pill warn">Worth reviewing the rubric</span>}
                </div>
              </div>
            ))}
        </section>
        <section className="card">
          <h2>What the judge scores best and worst</h2>
          {t.data.criteria.length === 0 ? <p className="empty">No reviews yet.</p>
            : <div className="bars">{[...t.data.criteria].sort((x: any, y: any) => y.average - x.average).map((c: any) => <Bar key={c.id} label={c.title} value={c.average} max={5} mark={pass} />)}</div>}
          {t.data.scores.length > 1 && <><p className="muted">Overall score of each review, newest on the right</p><Spark values={t.data.scores.map((s: any) => s.weighted)} min={1} max={5} mark={pass} /></>}
        </section>
      </div>
      <h2>Your recent picks</h2>
      {t.data.picks.length === 0 ? <p className="empty">No picks yet.</p> : t.data.picks.map((p: any, i: number) => (
        <div className="card" key={i}>
          <div className="row">{p.poster && <img src={`/file/project/${p.project}/${p.poster}`} alt="" style={{ height: 48, borderRadius: 6 }} />}<strong>{p.topic}</strong>{p.reason && <span className="muted">{p.reason}</span>}</div>
          <div className="pickpair">
            <PickSide label="Passed over" text={p.rejected[0]} visual={p.rejectedVisual} />
            <span className="muted">→</span>
            <PickSide label="You chose" text={p.chosen} visual={p.chosenVisual} won />
          </div>
        </div>
      ))}
      <h2>What the judge looks for</h2>
      {r.data.length === 0 ? <p className="empty">No rubrics found.</p> : r.data.map((x) => <RubricCard key={`${x.name}-${x.version}`} r={x} onSaved={reload} />)}
      <h2>Changes the assistant suggests</h2>
      {t.data.proposals.length === 0 ? <p className="empty">Nothing suggested right now.</p> : t.data.proposals.map((p: any) => <Proposal key={p.file} p={p} onDone={reload} />)}
    </>
  );
}
