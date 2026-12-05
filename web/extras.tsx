import { useEffect, useRef, useState } from "react";
import { get, post } from "./api";
import { useLoad } from "./hooks";
import { Err, Loading, useAction } from "./pages";
import { mmss } from "./words";
import { Stars } from "./visuals";

const token = () => document.querySelector<HTMLMetaElement>('meta[name="studio-token"]')?.content ?? "";
const fileUrl = (p: string) => `/file/library/${p.split("/").map(encodeURIComponent).join("/")}`;

export function References() {
  const [q, setQ] = useState("");
  const { data, error } = useLoad<any[]>("/style-groups");
  const needle = q.trim().toLowerCase();
  const hit = (g: any) => !needle || [g.title, g.description ?? "", ...Object.values(g.facets ?? {}).flat(), ...g.members.map((m: any) => m.title)].join(" ").toLowerCase().includes(needle);
  return (
    <>
      <h1>References</h1>
      <input className="grow" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search styles and references" />
      {!data ? <Loading error={error} /> : data.length === 0 ? <p className="empty">No references yet. Add one with <code>studio ref add &lt;link&gt;</code>.</p>
        : data.filter(hit).map((g) => (
          <section className="cluster" key={g.id || "loose"}>
            <header>
              <h3>{g.title}</h3>
              <span className="muted">{g.count} {g.count === 1 ? "video" : "videos"}</span>
              {g.avgRating != null && <span title="Average of your ratings"><Stars n={Math.round(g.avgRating)} /></span>}
            </header>
            {g.description && <p className="muted">{g.description}</p>}
            {g.frames.length > 0 && <div className="strip" aria-label="Frames from this group">{g.frames.map((f: string) => <span key={f}><img loading="lazy" src={fileUrl(f)} alt="" /></span>)}</div>}
            <div className="row wrap">{Object.entries(g.facets ?? {}).flatMap(([k, vs]) => (vs as string[]).map((v) => <span className="tag" key={`${k}:${v}`} title={k}>{v}</span>))}</div>
            <div className="members">{g.members.map((m: any) => (
              <a className="member" key={m.id} href={`#/reference/${m.id}`} title={m.title}>
                {m.still ? <img loading="lazy" src={fileUrl(m.still)} alt="" /> : <span />}{m.title}<Stars n={m.rating} />
              </a>
            ))}</div>
          </section>
        ))}
    </>
  );
}

export function ReferencePage({ id }: { id: string }) {
  const { data, error, reload } = useLoad<any>(`/library/${id}`);
  const [rating, setRating] = useState<number>();
  const [why, setWhy] = useState<string>();
  const [copy, setCopy] = useState<string>();
  const [avoid, setAvoid] = useState<string>();
  const [busy, err, run] = useAction(reload);
  if (!data) return <Loading error={error} />;
  const d = data.data ?? {};
  const m = d.measured ?? {};
  const v = d.verdict ?? {};
  const stars = rating ?? v.rating ?? 0;
  const area = (label: string, cur: string | undefined, saved: string | undefined, set: (s: string) => void) => (
    <label className="field">{label}<textarea rows={2} value={cur ?? saved ?? ""} onChange={(e) => set(e.target.value)} /></label>
  );
  return (
    <>
      <p><a href="#/references">Back to references</a></p>
      <h1>{data.title}</h1>
      {d.source?.url && <p><a href={d.source.url} target="_blank" rel="noreferrer noopener">Open the original post</a></p>}
      <p className="muted">
        {m.durationS != null && `${Math.round(m.durationS)} seconds`}{m.aspect ? `, ${m.aspect}` : ""}
        {m.cuts != null && `. ${m.cuts} cuts${m.avgShotS ? `, about ${m.avgShotS.toFixed(1)} s per shot` : ""}`}
        {m.hasAudio && m.loudnessLufs != null ? `. Loudness ${Math.round(m.loudnessLufs)} LUFS` : ""}.
      </p>
      <div className="row wrap">{(d.media ?? []).map((p: string) => <img key={p} loading="lazy" src={fileUrl(p)} alt="" style={{ maxHeight: 220 }} />)}</div>
      {d.transcript?.text && <details><summary>What is said</summary><p>{d.transcript.text}</p></details>}
      <div className="card">
        <h3>Your verdict</h3>
        <div className="row">
          {[1, 2, 3, 4, 5].map((n) => <button key={n} className={`btn small ${stars >= n ? "primary" : ""}`} aria-label={`${n} of 5`} onClick={() => setRating(n)}>{n}</button>)}
          {v.confirmed ? <span className="pill">Counts for the judge</span> : <span className="pill warn">Needs a rating and a reason to count</span>}
        </div>
        {area("Why it works or doesn't", why, v.why, setWhy)}
        {area("What to copy", copy, v.copy, setCopy)}
        {area("What to avoid", avoid, v.avoid, setAvoid)}
        <button className="btn primary" disabled={busy} onClick={() => run(() => post(`/references/${id}/verdict`, { rating: rating ?? v.rating, why: why ?? v.why, copy: copy ?? v.copy, avoid: avoid ?? v.avoid }))}>Save my verdict</button>
        <Err msg={err} />
      </div>
    </>
  );
}

export function UploadBox({ onDone }: { onDone: () => void }) {
  const [results, setResults] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  async function send(files: File[]) {
    setBusy(true);
    setResults([]);
    for (const f of files) {
      let line: string;
      try {
        const res = await fetch(`/api/library/upload?name=${encodeURIComponent(f.name)}`, { method: "POST", headers: { "x-studio-token": token() }, body: f });
        const j = await res.json();
        line = !res.ok ? `${f.name}: ${j.message}` : j.status === "added" ? `${f.name}: added` : j.status === "exists" ? `${f.name}: already in the library` : `${f.name}: skipped, ${j.reason}`;
      } catch {
        line = `${f.name}: could not be sent`;
      }
      setResults((r) => [...r, line]);
    }
    setBusy(false);
    onDone();
  }
  return (
    <div className="card" style={{ border: "2px dashed var(--line, #bbb)", textAlign: "center" }}
      onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void send([...e.dataTransfer.files]); }}>
      <p>Drop music, sounds or footage here, or <button className="btn small" disabled={busy} onClick={() => input.current?.click()}>choose files</button></p>
      <input ref={input} type="file" multiple hidden onChange={(e) => { void send([...(e.target.files ?? [])]); e.target.value = ""; }} />
      {busy && <p className="muted">Adding...</p>}
      <ul>{results.map((r) => <li key={r}>{r}</li>)}</ul>
    </div>
  );
}

type RenderState = { state: "idle" | "running" | "done" | "failed"; fraction: number; error?: string; pass?: boolean };

export function RenderPanel({ id, onDone }: { id: string; onDone: () => void }) {
  const [s, setS] = useState<RenderState>({ state: "idle", fraction: 0 });
  const [busy, err, run] = useAction();
  const prev = useRef(s.state);
  useEffect(() => {
    let live = true;
    const tick = () => get<RenderState>(`/projects/${id}/render`).then((r) => live && setS(r)).catch(() => undefined);
    tick();
    const t = setInterval(tick, 1000);
    return () => { live = false; clearInterval(t); };
  }, [id]);
  useEffect(() => {
    if (prev.current === "running" && s.state === "done") onDone();
    prev.current = s.state;
  }, [s.state]);
  const start = (quality: string) => run(async () => setS(await post<RenderState>(`/projects/${id}/render`, { quality })));
  const running = s.state === "running";
  return (
    <div className="card">
      <div className="row">
        <button className="btn" disabled={busy || running} onClick={() => start("preview")}>Make a preview</button>
        <button className="btn" disabled={busy || running} onClick={() => start("final")}>Make the final video</button>
      </div>
      {running && <p><progress max={100} value={Math.round(s.fraction * 100)} /> Rendering... {Math.round(s.fraction * 100)}%</p>}
      {s.state === "done" && <p>Finished.{s.pass === false ? " The quality check found problems." : ""}</p>}
      {s.state === "failed" && <p className="error">{s.error}</p>}
      <Err msg={err} />
    </div>
  );
}

/** Lets the person start the judge that watches the real video; it can take a few minutes. */
export function VideoJudgeButton({ id, onDone }: { id: string; onDone: () => void }) {
  const [busy, err, run] = useAction(onDone);
  const [said, setSaid] = useState<string>();
  return (
    <div className="card">
      <button className="btn" disabled={busy} onClick={() => run(async () => { const r = await post<any>(`/projects/${id}/video-judge`); setSaid(`${r.review.verdict}: ${r.review.summary}`); })}>
        Ask the video judge to watch it
      </button>
      {busy && <p className="muted">Watching the video. This can take a few minutes...</p>}
      {said && <p>{said}</p>}
      <p className="muted">Uses Antigravity on this computer. If it is not available, the quick check on stills still works.</p>
      <Err msg={err} />
    </div>
  );
}

type Media = { voice?: string; captures: string[] };

/** The person's voice recording and game clips for a video: record in the browser or choose files. */
export function MediaPanel({ id, onDone }: { id: string; onDone: () => void }) {
  const { data, reload } = useLoad<Media>(`/projects/${id}/media`);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [rec, setRec] = useState<MediaRecorder | undefined>();
  const [clip, setClip] = useState<{ blob: Blob; url: string; ext: string } | undefined>();
  const voiceInput = useRef<HTMLInputElement>(null);
  const clipInput = useRef<HTMLInputElement>(null);

  async function send(file: Blob, name: string, role: "voice" | "capture") {
    setBusy(true);
    setMsg(`Adding ${name}...`);
    try {
      const res = await fetch(`/api/projects/${id}/media?role=${role}&name=${encodeURIComponent(name)}`, { method: "POST", headers: { "x-studio-token": token() }, body: file });
      if (!res.ok) throw new Error((await res.json()).message);
      setMsg(`Added ${name}.`);
    } catch (e: any) {
      setMsg(`${name} could not be added: ${e.message ?? "unknown problem"}`);
    }
    setBusy(false);
    reload();
    onDone();
  }

  async function startRecording() {
    setMsg("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mr = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      mr.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      mr.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunks, { type: mr.mimeType });
        setClip({ blob, url: URL.createObjectURL(blob), ext: mr.mimeType.includes("ogg") ? "ogg" : mr.mimeType.includes("mp4") ? "m4a" : "webm" });
      };
      mr.start();
      setRec(mr);
      setClip(undefined);
    } catch {
      setMsg("The browser could not use your microphone. Allow microphone access for this page, or choose a recording you already made.");
    }
  }

  return (
    <div className="card">
      <h3>Your recordings</h3>
      <p>Voice: {data?.voice ? <strong>{data.voice}</strong> : <span className="muted">not added yet</span>}</p>
      <p>Game clips: {data?.captures.length ? <strong>{data.captures.length} added</strong> : <span className="muted">none yet</span>}</p>
      <p className="muted">Read the Recording sheet tab out loud while you record.</p>
      <div className="row">
        {!rec && <button className="btn primary" disabled={busy} onClick={() => void startRecording()}>Record my voice now</button>}
        {rec && <button className="btn primary" onClick={() => { rec.stop(); setRec(undefined); }}>Stop recording</button>}
        <button className="btn" disabled={busy || !!rec} onClick={() => voiceInput.current?.click()}>Choose a voice file</button>
        <button className="btn" disabled={busy || !!rec} onClick={() => clipInput.current?.click()}>Add game clips</button>
      </div>
      {rec && <p>Recording... speak now. Press Stop when you are done.</p>}
      {clip && (
        <div>
          <audio controls src={clip.url} />
          <div className="row">
            <button className="btn primary" disabled={busy} onClick={() => { void send(clip.blob, `voice.${clip.ext}`, "voice"); setClip(undefined); }}>Use this recording</button>
            <button className="btn" onClick={() => setClip(undefined)}>Throw it away</button>
          </div>
        </div>
      )}
      <input ref={voiceInput} type="file" accept="audio/*,video/*" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void send(f, f.name, "voice"); e.target.value = ""; }} />
      <input ref={clipInput} type="file" accept="video/*" multiple hidden onChange={async (e) => { for (const f of [...(e.target.files ?? [])]) await send(f, f.name, "capture"); e.target.value = ""; }} />
      {msg && <p className="muted">{msg}</p>}
    </div>
  );
}
