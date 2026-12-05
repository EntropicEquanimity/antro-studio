import { useEffect, useRef, useState } from "react";
import { get, post } from "./api";
import { useLoad } from "./hooks";
import { Err, Loading, useAction } from "./pages";
import { mmss } from "./words";

type Shot = { index: number; atMs: number; durationMs: number; trimStartMs: number; source: string; frame?: string; said: string; text: string[] };
type Line = { from: number; to: number; text: string; startMs: number; endMs: number };
type Edit = { n: number; at: string; actor: string; label: string };
type Data = {
  hasTimeline: boolean; durationMs?: number; shots: Shot[];
  voice: { index: number; atMs: number; durationMs: number; volume: number; peaks?: number[] }[];
  music: { index: number; atMs: number; durationMs: number; volume: number; title: string }[];
  sfx: { index: number; atMs: number; volume: number; title: string }[];
  captions: Line[];
  checks?: { pass: boolean; quality?: string; results: { id: string; pass: boolean; severity: string; message: string }[] };
  loudness?: { lufs: number; target?: number };
  script?: { hook?: string; beats: { title: string; vo: string[]; text: string[]; shots: string[] }[] };
  edits: Edit[]; canUndo: boolean;
};
type Sel = { kind: "shot" | "caption" | "music" | "sfx" | "voice"; i: number } | undefined;

const s = (ms: number) => Math.round(ms) / 1000;
const SHOT_COLOURS = ["#3b5b8c", "#2a7a6a", "#7a5a2a", "#6a3b7a", "#7a3b4b"];

/** Number box in seconds with 0.1 s nudge buttons: no typing needed for small fixes. */
function Secs({ label, ms, onSet, min = 0 }: { label: string; ms: number; onSet: (ms: number) => void; min?: number }) {
  return (
    <span className="secs">
      <span className="muted">{label}</span>
      <button className="btn small" title="0.1 s earlier" onClick={() => onSet(Math.max(min, ms - 100))}>−</button>
      <b>{s(ms).toFixed(1)} s</b>
      <button className="btn small" title="0.1 s later" onClick={() => onSet(ms + 100)}>+</button>
    </span>
  );
}

function Volume({ value, onSet, label }: { value: number; onSet: (v: number) => void; label: string }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <label className="vol">{label}
      <input type="range" min={0} max={100} value={Math.round(v * 100)} onChange={(e) => setV(Number(e.target.value) / 100)} onMouseUp={() => onSet(v)} onTouchEnd={() => onSet(v)} onKeyUp={() => onSet(v)} />
      <b>{Math.round(v * 100)}%</b>
    </label>
  );
}

function Wave({ peaks }: { peaks?: number[] }) {
  if (!peaks) return <span className="muted pad">No waveform yet</span>;
  const w = peaks.length;
  return (
    <svg className="wave" viewBox={`0 0 ${w} 40`} preserveAspectRatio="none" aria-label="Voice waveform">
      {peaks.map((p, i) => <rect key={i} x={i} y={20 - p * 19} width={0.7} height={Math.max(1, p * 38)} />)}
    </svg>
  );
}

function ScoreRing({ score, pass }: { score?: number; pass?: number }) {
  if (score === undefined) return <div className="ring none"><b>–</b></div>;
  const pct = Math.min(100, (score / 5) * 100);
  const ok = pass === undefined || score >= pass;
  return <div className={`ring ${ok ? "ok" : "bad"}`} style={{ ["--pct" as any]: `${pct}%` }}><b>{score.toFixed(1)}</b></div>;
}

function Loudness({ lufs, target = -14 }: { lufs: number; target?: number }) {
  const pos = (v: number) => `${Math.min(100, Math.max(0, ((v + 26) / 20) * 100))}%`;
  return (
    <div className="card">
      <strong>Loudness</strong> <span className={Math.abs(lufs - target) <= 1 ? "ok-text" : "warn-text"}>{lufs.toFixed(1)} LUFS</span>
      <div className="gauge"><i className="goal" style={{ left: pos(target) }} /><i className="now" style={{ left: pos(lufs) }} /></div>
      <small className="muted">The marker should sit on the line ({target} LUFS, what the platforms play at).</small>
    </div>
  );
}

function CheckPane({ d, detail }: { d: Data; detail: any }) {
  const last = detail.reviews?.at(-1);
  return (
    <div className="cockright">
      <div className="card row">
        <ScoreRing score={last ? Number(last.weighted) : undefined} pass={3.6} />
        <div><strong>Quality score</strong><br /><small className="muted">{last ? `round ${last.round} · ${last.verdict === "pass" ? "passed" : "needs changes"}` : "not checked yet"}</small></div>
      </div>
      {last && <div className="card">{last.scores.map((c: any) => (
        <div key={c.criterion} title={c.evidence?.[0]?.note}>{c.criterion}<div className="bar"><i className={c.score < 3 ? "low" : ""} style={{ width: `${(c.score / 5) * 100}%` }} /></div></div>
      ))}</div>}
      <div className="card">
        <strong>Checks</strong>
        <div className="chips-row">
          {d.checks ? d.checks.results.map((r) => (
            <span key={r.id} className={`ck ${r.pass ? "ok" : r.severity === "block" ? "bad" : "warn"}`} title={r.message}>{r.pass ? "✓" : r.severity === "block" ? "✕" : "!"} {r.id.replace(/-/g, " ")}</span>
          )) : <span className="muted">Make a preview to run the checks.</span>}
        </div>
      </div>
      {d.loudness && <Loudness {...d.loudness} />}
      {d.durationMs ? <div className="card"><strong>Length</strong> {mmss(d.durationMs)}</div> : null}
    </div>
  );
}

/** Script as cards (frame, what is said, on-screen text) with quick shot edits; "edit as text" lives in the page. */
function Storyboard({ d, sel, setSel, edit, canEdit, seek }: { d: Data; sel: Sel; setSel: (s: Sel) => void; edit: (op: any) => void; canEdit: boolean; seek: (ms: number) => void }) {
  const [trim, setTrim] = useState<number>();
  if (!d.hasTimeline) {
    if (!d.script) return <p className="empty">Nothing to show yet. The script and the edit appear here.</p>;
    return (
      <div className="story">
        {d.script.beats.map((b, i) => (
          <div className="shot" key={i}>
            <div className="shotimg none">{i + 1}</div>
            <div><small className="muted">{b.title}</small>{b.vo.map((v, k) => <p key={k}>“{v}”</p>)}{b.text.map((t, k) => <em key={k}>text: {t} </em>)}{b.shots.map((x, k) => <small key={k} className="muted block">shot: {x}</small>)}</div>
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="story">
      {d.shots.map((sh, n) => (
        <div key={sh.index} className={`shot ${sel?.kind === "shot" && sel.i === n ? "sel" : ""}`} onClick={() => { setSel({ kind: "shot", i: n }); seek(sh.atMs); }}>
          <div className="shotimg">{sh.frame ? <img src={sh.frame} alt="" loading="lazy" /> : <span>{n + 1}</span>}</div>
          <div className="shotbody">
            <small className="muted">{mmss(sh.atMs)} · {s(sh.durationMs).toFixed(1)} s</small>
            {sh.said ? <p>“{sh.said}”</p> : <p className="muted">(no speech)</p>}
            {sh.text.map((t, k) => <em key={k}>text: {t}</em>)}
            {canEdit && (
              <div className="row tight" onClick={(e) => e.stopPropagation()}>
                <button className="btn small" disabled={n === 0} title="Move earlier" onClick={() => edit({ op: "move", shot: n, to: n - 1 })}>↑</button>
                <button className="btn small" disabled={n === d.shots.length - 1} title="Move later" onClick={() => edit({ op: "move", shot: n, to: n + 1 })}>↓</button>
                <button className="btn small" onClick={() => setTrim(trim === n ? undefined : n)}>Trim</button>
                <button className="btn small" disabled={d.shots.length < 2} onClick={() => edit({ op: "drop", shot: n })}>Drop</button>
              </div>
            )}
            {canEdit && trim === n && (
              <div className="row tight wrap" onClick={(e) => e.stopPropagation()}>
                <Secs label="Starts at" ms={sh.trimStartMs} onSet={(ms) => edit({ op: "trim", shot: n, startMs: ms })} />
                <Secs label="Plays for" ms={sh.durationMs} min={300} onSet={(ms) => edit({ op: "trim", shot: n, durationMs: ms })} />
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function Lane({ name, children, onSeek }: { name: string; children: React.ReactNode; onSeek: (frac: number) => void }) {
  return (
    <div className="lane"><i>{name}</i>
      <div className="track" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); onSeek((e.clientX - r.left) / r.width); }}>{children}</div>
    </div>
  );
}

export function Cockpit({ id, detail, reload, locked }: { id: string; detail: any; reload: () => void; locked: boolean }) {
  const { data: d, error, reload: reloadCk } = useLoad<Data>(`/projects/${id}/cockpit`);
  const [sel, setSel] = useState<Sel>();
  const [busy, err, run] = useAction();
  const [render, setRender] = useState<{ state: string; fraction: number; error?: string }>({ state: "idle", fraction: 0 });
  const [ver, setVer] = useState(0);
  const [again, setAgain] = useState(false);
  const [now, setNow] = useState(0);
  const video = useRef<HTMLVideoElement>(null);
  const prev = useRef("idle");
  const hasVideo = detail.files.includes("renders/preview.mp4") || detail.files.includes("renders/final.mp4");
  const file = detail.files.includes("renders/preview.mp4") ? "preview.mp4" : "final.mp4";
  const canEdit = locked && !!d?.hasTimeline;

  useEffect(() => {
    const t = setInterval(() => get<any>(`/projects/${id}/render`).then(setRender).catch(() => undefined), 1000);
    return () => clearInterval(t);
  }, [id]);
  useEffect(() => {
    if (prev.current === "running" && render.state !== "running") {
      setVer((v) => v + 1); reloadCk(); reload();
      if (again) { setAgain(false); void post(`/projects/${id}/render`, { quality: "preview" }).catch(() => undefined); }
    }
    prev.current = render.state;
  }, [render.state]);

  if (!d) return <Loading error={error} />;
  const dur = d.durationMs ?? 1;
  const seek = (ms: number) => { if (video.current) video.current.currentTime = ms / 1000; };
  const seekFrac = (f: number) => seek(Math.max(0, Math.min(1, f)) * dur);
  const edit = (op: any) => run(async () => {
    const r = await post<{ render: any }>(`/projects/${id}/edit`, op);
    if (r.render?.state === "running" && r.render.startedAt && Date.now() - r.render.startedAt > 1500) setAgain(true);
    setRender(r.render ?? render); reloadCk(); reload();
  });
  const undo = () => run(async () => { const r = await post<{ render: any }>(`/projects/${id}/edit/undo`); setRender(r.render ?? render); reloadCk(); reload(); });
  const pct = (ms: number) => `${(ms / dur) * 100}%`;
  const selShot = sel?.kind === "shot" ? d.shots[sel.i] : undefined;
  const selLine = sel?.kind === "caption" ? d.captions[sel.i] : undefined;
  const selSfx = sel?.kind === "sfx" ? d.sfx[sel.i] : undefined;
  const selMusic = sel?.kind === "music" ? d.music[sel.i] : undefined;
  const selVoice = sel?.kind === "voice" ? d.voice[sel.i] : undefined;

  return (
    <div className="cockpit">
      <div className="cockleft"><h3>Storyboard</h3><Storyboard d={d} sel={sel} setSel={setSel} edit={edit} canEdit={canEdit} seek={seek} /></div>
      <div className="cockmid">
        {hasVideo ? <video ref={video} className="player" controls src={`/file/project/${id}/renders/${file}?v=${ver}`} onTimeUpdate={(e) => setNow(e.currentTarget.currentTime * 1000)} /> : <div className="player none">No preview yet.</div>}
        {render.state === "running" && <p className="muted"><progress max={100} value={Math.round(render.fraction * 100)} /> Updating the preview… {Math.round(render.fraction * 100)}%</p>}
        {render.state === "failed" && <p className="error">{render.error}</p>}
        {d.hasTimeline && (
          <div className="tl">
            <div className="playhead" style={{ left: `calc(64px + (100% - 64px) * ${now / dur})` }} />
            <Lane name="Shots" onSeek={seekFrac}>
              {d.shots.map((sh, n) => <span key={n} className={`blk ${sel?.kind === "shot" && sel.i === n ? "sel" : ""}`} style={{ left: pct(sh.atMs), width: pct(sh.durationMs), background: sh.frame ? `center/cover url(${sh.frame})` : SHOT_COLOURS[n % 5] }} title={`Shot ${n + 1}`} onClick={(e) => { e.stopPropagation(); setSel({ kind: "shot", i: n }); seek(sh.atMs); }}>{n + 1}</span>)}
            </Lane>
            <Lane name="Voice" onSeek={seekFrac}>
              {d.voice.map((v) => <div key={v.index} className={`blk wavebox ${sel?.kind === "voice" ? "sel" : ""}`} style={{ left: pct(v.atMs), width: pct(v.durationMs) }} onClick={(e) => { e.stopPropagation(); setSel({ kind: "voice", i: v.index }); }}><Wave peaks={v.peaks} /></div>)}
            </Lane>
            <Lane name="Music" onSeek={seekFrac}>
              {d.music.length ? d.music.map((m) => <span key={m.index} className={`blk music ${sel?.kind === "music" ? "sel" : ""}`} style={{ left: pct(m.atMs), width: pct(m.durationMs) }} onClick={(e) => { e.stopPropagation(); setSel({ kind: "music", i: m.index }); }}>♪ {m.title}</span>) : <span className="muted pad">No music</span>}
            </Lane>
            <Lane name="Sounds" onSeek={seekFrac}>
              {d.sfx.map((x) => <span key={x.index} className={`blk sfx ${sel?.kind === "sfx" && sel.i === x.index ? "sel" : ""}`} style={{ left: pct(x.atMs) }} title={x.title} onClick={(e) => { e.stopPropagation(); setSel({ kind: "sfx", i: x.index }); seek(x.atMs); }}>◆</span>)}
            </Lane>
            <Lane name="Captions" onSeek={seekFrac}>
              {d.captions.map((l, n) => <span key={n} className={`blk cap ${sel?.kind === "caption" && sel.i === n ? "sel" : ""}`} style={{ left: pct(l.startMs), width: pct(l.endMs - l.startMs) }} title={l.text} onClick={(e) => { e.stopPropagation(); setSel({ kind: "caption", i: n }); seek(l.startMs); }}>{l.text}</span>)}
            </Lane>
          </div>
        )}
        {d.hasTimeline && !locked && <p className="notice">To change the video yourself, press <b>I'll do it myself</b> above. That pauses the helpers so nothing changes under you.</p>}
        {canEdit && (
          <div className="card editpanel">
            <div className="row wrap">
              <strong>{selShot ? `Shot ${sel!.i + 1}` : selLine ? "Caption" : selSfx ? "Sound effect" : selMusic ? "Music" : selVoice ? "Voice" : "Click something on the timeline to change it"}</strong>
              <span className="grow" />
              <button className="btn small" disabled={busy || !d.canUndo} onClick={undo} title={d.edits[0] ? `Undo: ${d.edits[0].label}` : "Nothing to undo"}>↶ Undo{d.edits[0] ? `: ${d.edits[0].label}` : ""}</button>
            </div>
            {selShot && <p className="muted">Shots play back to back. Voice and captions keep their timing, so move them separately if needed.</p>}
            {selLine && (
              <CaptionEdit key={`${selLine.from}-${selLine.text}`} line={selLine} busy={busy} onSave={(o) => edit({ op: "caption", from: selLine.from, to: selLine.to, ...o })} />
            )}
            {selSfx && (
              <div className="row wrap">
                <Secs label="At" ms={selSfx.atMs} onSet={(ms) => edit({ op: "sfxMove", index: sel!.i, atMs: ms })} />
                <Volume label="Volume" value={selSfx.volume} onSet={(v) => edit({ op: "volume", lane: "sfx", index: sel!.i, volume: v })} />
                <button className="btn small" onClick={() => { edit({ op: "sfxDelete", index: sel!.i }); setSel(undefined); }}>Delete sound</button>
              </div>
            )}
            {selMusic && (
              <div className="row wrap">
                <Volume label="Music volume" value={selMusic.volume} onSet={(v) => edit({ op: "volume", lane: "music", index: sel!.i, volume: v })} />
                <MusicSwap onPick={(assetId) => edit({ op: "musicSwap", index: sel!.i, assetId })} />
              </div>
            )}
            {selVoice && <Volume label="Voice volume" value={selVoice.volume} onSet={(v) => edit({ op: "volume", lane: "voice", index: sel!.i, volume: v })} />}
            <Err msg={err} />
          </div>
        )}
        {d.edits.length > 0 && <small className="muted">Last change: {d.edits[0].label} ({d.edits[0].actor === "person" ? "you" : d.edits[0].actor})</small>}
      </div>
      <CheckPane d={d} detail={detail} />
    </div>
  );
}

function CaptionEdit({ line, busy, onSave }: { line: Line; busy: boolean; onSave: (o: { text?: string; startMs?: number; endMs?: number }) => void }) {
  const [text, setText] = useState(line.text);
  return (
    <div className="row wrap">
      <input className="captext" value={text} onChange={(e) => setText(e.target.value)} aria-label="Caption text" />
      <button className="btn small" disabled={busy || text.trim() === line.text || !text.trim()} onClick={() => onSave({ text })}>Save text</button>
      <Secs label="Shows at" ms={line.startMs} onSet={(ms) => onSave({ startMs: ms, endMs: ms + (line.endMs - line.startMs) })} />
      <Secs label="Until" ms={line.endMs} min={line.startMs + 200} onSet={(ms) => onSave({ startMs: line.startMs, endMs: ms })} />
    </div>
  );
}

function MusicChoices({ onPick }: { onPick: (assetId: string) => void }) {
  const { data } = useLoad<any[]>("/library?kind=music&limit=30");
  return (
    <div className="swap">{(data ?? []).map((a: any) => (
      <button key={a.id} className="btn small" onClick={() => onPick(a.id)}>{a.title ?? a.id}</button>
    ))}{data && !data.length && <span className="muted">No music in the library yet.</span>}</div>
  );
}

function MusicSwap({ onPick }: { onPick: (assetId: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <span>
      <button className="btn small" onClick={() => setOpen(!open)}>Swap track</button>
      {open && <MusicChoices onPick={(id) => { setOpen(false); onPick(id); }} />}
    </span>
  );
}
