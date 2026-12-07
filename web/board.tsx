import { useState } from "react";
import { post } from "./api";
import { useBrand } from "./brand";
import { useLoad } from "./hooks";
import { GoStart } from "./go";
import { Err, Loading, useAction } from "./pages";
import { askFor, FORMAT_LABEL, mmss, stageLabel } from "./words";

export interface Card {
  id: string; title: string; brand: string; format: string; stage: string;
  holder: "agent" | "idle" | "person" | "person_editing" | "done"; needsPerson: boolean; askLabel?: string;
  poster?: string; durationMs?: number; score?: number; verdict?: string; notes: string[]; updatedAt?: string;
}
interface BoardData { columns: { name: string; title: string }[]; cards: Card[] }

const HOLDER: Record<Card["holder"], string> = {
  agent: "Helper is working", idle: "Waiting for a helper", person: "Waiting for you", person_editing: "You are editing", done: "All done",
};

/** A real frame of the video; a colour made from the id until there is one. */
export function Poster({ c, wide }: { c: Card; wide?: boolean }) {
  const hue = [...c.id].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) % 360, 7);
  const style = c.poster ? undefined : { background: `linear-gradient(160deg,hsl(${hue} 40% 30%),hsl(${(hue + 50) % 360} 45% 45%))` };
  return (
    <div className={`poster ${wide ? "wide" : ""}`} style={style}>
      {c.poster && <img loading="lazy" alt="" src={`/file/project/${c.id}/${c.poster}?v=${encodeURIComponent(c.updatedAt ?? "")}`} />}
      <span className={`badge brand${c.brand}`}>Brand {c.brand} · {FORMAT_LABEL[c.format] ?? c.format}</span>
      {c.durationMs ? <span className="dur">{mmss(c.durationMs)}</span> : null}
    </div>
  );
}

function Who({ c }: { c: Card }) {
  return <span className={`who ${c.holder}`}><i className={`dot ${c.holder}`} />{c.askLabel ?? HOLDER[c.holder]}</span>;
}

function useCards(): { data?: BoardData; error?: string; reload: () => void; cards: Card[] } {
  const brand = useBrand();
  const r = useLoad<BoardData>("/board");
  const cards = (r.data?.cards ?? []).filter((c) => !brand.value || c.brand === brand.value);
  return { ...r, cards };
}

function NeedCard({ c, done }: { c: Card; done: () => void }) {
  const [busy, err, run] = useAction(done);
  const [back, setBack] = useState(false);
  const [note, setNote] = useState("");
  const ask = askFor(c.stage, "awaiting_person");
  // Review problems go back to Edit, script problems stay at Script; the video page has finer choices.
  const target = c.stage === "review" ? "assemble" : c.stage;
  return (
    <div className="needc">
      <a href={`#/project/${c.id}`} className="needposter"><Poster c={c} /></a>
      <div className="needbody">
        <a href={`#/project/${c.id}`}><strong>{c.title}</strong></a> <small className="muted">#{c.id.slice(-4)}</small>
        <p className="muted">{c.askLabel ?? ask.title}.{c.score != null && ` Quality score ${c.score.toFixed(1)} of 5.`}</p>
        {c.notes.length > 0 && <p className="muted small">Last note: {c.notes.at(-1)}</p>}
        {back ? (
          <div className="form">
            <textarea rows={2} autoFocus value={note} placeholder="What should change?" onChange={(e) => setNote(e.target.value)} />
            <div className="row">
              <button className="btn" disabled={busy || !note.trim()} onClick={() => run(() => post(`/projects/${c.id}/send-back`, { stage: target, note }))}>Send back</button>
              <button className="btn small" onClick={() => setBack(false)}>Cancel</button>
            </div>
          </div>
        ) : c.stage === "record" ? (
          <div className="row wrap">
            <a className="btn primary" href={`#/project/${c.id}/recording`}>Record voiceover →</a>
            <a className="btn small" href={`#/project/${c.id}`}>Open</a>
          </div>
        ) : c.stage === "preview" && c.askLabel ? (
          <div className="row wrap">
            <a className="btn primary" href={`#/project/${c.id}/video`}>Check rough preview →</a>
          </div>
        ) : (
          <div className="row wrap">
            <button className="btn primary" disabled={busy} onClick={() => run(() => post(`/projects/${c.id}/advance`))} title={`Approves "${c.title}" (${c.id}) at ${stageLabel(c.stage)}`}>Approve {stageLabel(c.stage)}</button>
            <button className="btn" disabled={busy} onClick={() => setBack(true)}>Send back</button>
            <a className="btn small" href={`#/project/${c.id}`}>Open</a>
          </div>
        )}
        <Err msg={err} />
      </div>
    </div>
  );
}

export function NeedsYou({ cards, reload }: { cards: Card[]; reload: () => void }) {
  const waiting = cards.filter((c) => c.needsPerson);
  if (waiting.length === 0) {
    return <div className="card calm"><strong>Nothing is waiting for you.</strong><p className="muted">Helpers are working, or start something new.</p></div>;
  }
  return <div className="need">{waiting.map((c) => <NeedCard key={c.id} c={c} done={reload} />)}</div>;
}

export function MiniCard({ c, tall }: { c: Card; tall?: boolean }) {
  return (
    <a className={`vc ${c.needsPerson ? "me" : ""}`} href={`#/project/${c.id}`}>
      <Poster c={c} wide={!tall} />
      <strong>{c.title}</strong>
      <small><Who c={c} /></small>
    </a>
  );
}

export function PipelineBoard({ data, cards }: { data: BoardData; cards: Card[] }) {
  return (
    <div className="board" style={{ gridTemplateColumns: `repeat(${data.columns.length},minmax(140px,1fr))` }}>
      {data.columns.map((col) => {
        const here = cards.filter((c) => c.stage === col.name);
        return (
          <div className="col" key={col.name}>
            <h3>{stageLabel(col.name)} <span>{here.length}</span></h3>
            {here.map((c) => <MiniCard key={c.id} c={c} />)}
          </div>
        );
      })}
    </div>
  );
}

export function HomeBoard() {
  const { data, error, reload, cards } = useCards();
  const meta = useLoad<{ brands: string[] }>("/meta");
  const metaBrands = meta.data?.brands ?? ["A", "B"];
  if (!data) return <Loading error={error} />;
  const waiting = cards.filter((c) => c.needsPerson).length;
  return (
    <>
      <GoStart brands={metaBrands} />
      <h1>Needs you <span className="muted small">{waiting ? `${waiting} waiting` : ""}</span></h1>
      <NeedsYou cards={cards} reload={reload} />
      <h2>Pipeline</h2>
      {cards.length === 0 ? <p className="empty">No videos yet. <a href="#/new">Start your first one</a> or <a href="#/ideas">pick an idea</a>.</p> : <PipelineBoard data={data} cards={cards} />}
    </>
  );
}

type Mode = "posters" | "board" | "table";

export function VideosPage() {
  const { data, error, cards } = useCards();
  const [mode, setMode] = useState<Mode>(() => (localStorage.getItem("studio.videos") as Mode) || "posters");
  const [format, setFormat] = useState("");
  const [stage, setStage] = useState("");
  if (!data) return <Loading error={error} />;
  const pick = (m: Mode) => { localStorage.setItem("studio.videos", m); setMode(m); };
  const shown = cards.filter((c) => (!format || c.format === format) && (!stage || c.stage === stage));
  return (
    <>
      <h1>Videos</h1>
      <div className="row wrap toolbar">
        {(["posters", "board", "table"] as Mode[]).map((m) => <button key={m} className={`btn small ${mode === m ? "primary" : ""}`} onClick={() => pick(m)}>{m === "posters" ? "Posters" : m === "board" ? "Board" : "Table"}</button>)}
        <span className="grow" />
        <select value={format} onChange={(e) => setFormat(e.target.value)} aria-label="Kind"><option value="">All kinds</option>{Object.entries(FORMAT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <select value={stage} onChange={(e) => setStage(e.target.value)} aria-label="Step"><option value="">All steps</option>{data.columns.map((c) => <option key={c.name} value={c.name}>{stageLabel(c.name)}</option>)}</select>
      </div>
      {shown.length === 0 ? <p className="empty">No videos match. <a href="#/new">Start a new one</a>.</p>
        : mode === "board" ? <PipelineBoard data={data} cards={shown} />
        : mode === "table" ? (
          <table><thead><tr><th /><th>Title</th><th>Brand</th><th>Step</th><th>Who</th><th>Length</th></tr></thead><tbody>
            {[...shown].reverse().map((c) => <tr key={c.id}><td className="thumb"><Poster c={c} wide /></td><td><a href={`#/project/${c.id}`}>{c.title}</a></td><td>{c.brand}</td><td>{c.stage === "done" ? "Done" : stageLabel(c.stage)}</td><td><Who c={c} /></td><td>{mmss(c.durationMs)}</td></tr>)}
          </tbody></table>
        ) : <div className="pgrid">{[...shown].reverse().map((c) => <MiniCard key={c.id} c={c} tall />)}</div>}
    </>
  );
}
