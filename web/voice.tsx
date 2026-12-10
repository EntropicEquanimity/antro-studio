import { useEffect, useRef, useState } from "react";
import { post } from "./api";
import { useLoad } from "./hooks";
import { Err, Loading, useAction } from "./pages";
import { mmss } from "./words";

const token = () => document.querySelector<HTMLMetaElement>('meta[name="studio-token"]')?.content ?? "";

type Take = { k: number; durationMs: number; meanDb: number | null; peakDb: number | null; warn?: string };
type Line = { n: number; beat: string; text: string; takes: Take[]; picked?: number; changed?: boolean };
type State = { lines: Line[]; whole: Line; totalMs: number; source: "whole" | "lines" | "none" };

const takeUrl = (id: string, n: number, k: number) => `/file/project/${id}/media/takes/${n}/take-${k}.wav`;

/** Loudness of the microphone right now, 0..1, from an analyser node. */
function useMeter() {
  const [level, setLevel] = useState(0);
  const stop = useRef<() => void>(() => undefined);
  const start = async (stream: MediaStream, onFrame?: (peak: number) => void) => {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    const ctx: AudioContext = new AudioCtx();
    if (ctx.state === "suspended") {
      try { await ctx.resume(); } catch { /* ignore */ }
    }
    const an = ctx.createAnalyser();
    an.fftSize = 1024;
    const src = ctx.createMediaStreamSource(stream);
    // Connect through a silent gain to destination so Chromium always pumps the audio graph.
    const silent = ctx.createGain();
    silent.gain.value = 0;
    src.connect(an);
    an.connect(silent);
    silent.connect(ctx.destination);

    const buf = new Float32Array(an.fftSize);
    let alive = true;
    const tick = () => {
      if (!alive) return;
      if (ctx.state === "suspended") void ctx.resume().catch(() => undefined);
      an.getFloatTimeDomainData(buf);
      let peak = 0;
      for (const v of buf) peak = Math.max(peak, Math.abs(v));
      setLevel(peak);
      onFrame?.(peak);
      requestAnimationFrame(tick);
    };
    tick();
    stop.current = () => { alive = false; setLevel(0); void ctx.close().catch(() => undefined); };
  };
  return { level, start, stop: () => stop.current() };
}

const SILENT_HELP = "Nothing was heard, so this take was not saved. The wrong microphone is probably selected: pick your microphone in the list above, check it is not muted (also in Windows sound settings), then use Check my microphone.";
const MIC_HELP = "The browser could not use your microphone. Allow microphone access for this page (the icon next to the address bar), then try again.";

type Narrator = { id: string; name: string; language: string };
type NarratorList = { narrators: Narrator[]; defaultId?: string };
type SynthResult = { narrator: Narrator; done: { line: number; take: number }[]; failed: { line: number; error: string }[] };

/**
 * Narrator panel: speak lines in a made voice (VoiceStudio) instead of recording yourself.
 * Each generated line becomes its newest, picked take, so you can switch narrator line by line.
 */
function NarratorPanel({ id, line, lineCount, disabled, onChange }: { id: string; line?: Line; lineCount: number; disabled: boolean; onChange: () => void }) {
  const { data: list, reload: reloadList } = useLoad<NarratorList>("/narrators");
  const { data: status, reload: reloadStatus } = useLoad<{ running: boolean; message: string }>("/voicestudio/status");
  const [choice, setChoice] = useState<string>();
  const [name, setName] = useState("");
  const [consent, setConsent] = useState(false);
  const [note, setNote] = useState("");
  const [busy, err, run] = useAction();
  const [waiting, setWaiting] = useState(false);
  const [vsNote, setVsNote] = useState("");
  const narrators = list?.narrators ?? [];
  const sel = choice ?? list?.defaultId ?? "";
  const picked = line?.takes.find((t) => t.k === line.picked);
  const real = !!line && line.n > 0;

  const generate = (lines?: number[]) => run(async () => {
    setNote(lines?.length === 1 ? `Generating line ${lines[0]}. This takes a few seconds.` : "Generating every line. This takes about 5 seconds a line.");
    const r = await post<SynthResult>(`/projects/${id}/voice/synthesize`, { narrator: sel, lines });
    const ok = r.done.length;
    setNote(r.failed.length ? `${ok} done. Not made: ${r.failed.map((f) => `line ${f.line} (${f.error})`).join("; ")}` : `${ok} ${ok === 1 ? "line" : "lines"} made with ${r.narrator.name}. Listen below, or switch narrator and make a line again.`);
    onChange();
  });
  const clone = () => run(async () => {
    if (!line || !picked) return;
    const n = await post<Narrator>("/narrators/clone", { project: id, name, line: line.n, take: picked.k, consent });
    setName(""); setConsent(false); setChoice(n.id);
    setNote(`${n.name} is ready to use as a narrator.`);
    reloadList();
  });
  const setDefault = () => run(async () => { await post("/narrators/default", { id: sel || undefined }); reloadList(); });
  const remove = () => run(async () => { await post("/narrators/remove", { id: sel }); setChoice(""); reloadList(); });
  const w = disabled || busy;

  // After Start, re-check every 5 seconds until VoiceStudio answers; give up after 3 minutes.
  useEffect(() => {
    if (!waiting) return;
    if (status?.running) { setWaiting(false); setVsNote(""); return; }
    const began = Date.now();
    const t = setInterval(() => {
      if (Date.now() - began > 3 * 60_000) {
        setWaiting(false);
        setVsNote("VoiceStudio did not come up within 3 minutes. Check runtime/voicestudio.log for what went wrong.");
        return;
      }
      reloadStatus();
    }, 5000);
    return () => clearInterval(t);
  }, [waiting, status?.running]);
  const startVs = () => run(async () => {
    const r = await post<{ running: boolean; starting: boolean; message: string }>("/voicestudio/start", {});
    setVsNote(r.message);
    if (r.running) reloadStatus(); else setWaiting(true);
  });
  const stopVs = () => run(async () => {
    setWaiting(false);
    const r = await post<{ message: string }>("/voicestudio/stop", {});
    setVsNote(r.message);
    reloadStatus();
  });

  return (
    <div className="card">
      <h4>Narrator</h4>
      <div className="row">
        <label className="muted">Voice: <select value={sel} disabled={w} onChange={(e) => setChoice(e.target.value)}>
          <option value="">Record myself</option>
          {narrators.map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
        </select></label>
        {sel && <button className="btn small" disabled={w || list?.defaultId === sel} onClick={() => void setDefault()}>{list?.defaultId === sel ? "Default narrator" : "Make default"}</button>}
        {sel && <button className="btn small" disabled={w} onClick={() => void remove()}>Remove narrator</button>}
      </div>
      <p className="muted">{status ? status.message : "Checking VoiceStudio..."} <button className="btn small" disabled={busy} onClick={() => reloadStatus()}>Check again</button>{" "}
        {status?.running
          ? <button className="btn small" disabled={busy} onClick={() => void stopVs()}>Stop VoiceStudio</button>
          : <button className="btn small" disabled={busy || waiting || !status} onClick={() => void startVs()}>{waiting ? "Starting..." : "Start VoiceStudio"}</button>}</p>
      {vsNote && <p className="muted">{vsNote}</p>}
      {sel && (
        <div className="row">
          <button className="btn primary" disabled={w || !real || !status?.running} onClick={() => void generate([line!.n])}>Generate this line</button>
          <button className="btn" disabled={w || lineCount === 0 || !status?.running} onClick={() => void generate()}>Generate all lines</button>
        </div>
      )}
      {!sel && <p className="muted">Pick a narrator to have lines spoken for you, or keep recording yourself below.</p>}
      <details>
        <summary className="muted">Use my voice as a narrator</summary>
        {!real || !picked ? <p className="muted">Record a line below first. The picked take of the line shown is what gets copied.</p> : (
          <>
            <p className="muted">The voice will be made from your take of line {line!.n}, where you say: "{line!.text}"</p>
            <div className="row">
              <input placeholder="Narrator name" value={name} disabled={w} onChange={(e) => setName(e.target.value)} />
              <label className="muted"><input type="checkbox" checked={consent} disabled={w} onChange={(e) => setConsent(e.target.checked)} /> This is my own voice, or I have permission to use it</label>
              <button className="btn" disabled={w || !consent || !name.trim() || !status?.running} onClick={() => void clone()}>Make narrator</button>
            </div>
          </>
        )}
      </details>
      {note && <p className="muted">{note}</p>}
      <Err msg={err} />
    </div>
  );
}

/**
 * Record the voiceover on the project page: the line to say is shown big, one button records it,
 * retakes are one click, and the best take of each line is joined into the project's voice file.
 */
export function VoiceRecorder({ id, onDone }: { id: string; onDone: () => void }) {
  const { data, error, reload } = useLoad<State>(`/projects/${id}/voice`);
  const [mode, setMode] = useState<"lines" | "whole">("lines");
  const [cur, setCur] = useState(0);
  const [rec, setRec] = useState<MediaRecorder>();
  const [msg, setMsg] = useState("");
  const [mic, setMic] = useState<string>();
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState(() => localStorage.getItem("studio-mic") ?? "");
  const [busy, err, run] = useAction();
  const meter = useMeter();
  const recording = useRef(false);
  const micTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const micStream = useRef<MediaStream | undefined>(undefined);

  const clearMicPreview = () => {
    if (micTimer.current) { clearTimeout(micTimer.current); micTimer.current = undefined; }
    if (micStream.current) { micStream.current.getTracks().forEach((t) => t.stop()); micStream.current = undefined; }
  };

  useEffect(() => () => { clearMicPreview(); meter.stop(); }, []);

  const lines = data?.lines ?? [];
  const whole = mode === "whole" || lines.length === 0;
  const line: Line | undefined = data ? (whole ? data.whole : lines[Math.min(cur, lines.length - 1)]) : undefined;

  /** Opens the chosen microphone (or the system default) and refreshes the list of microphones. */
  async function openMic() {
    // Disable aggressive browser DSP gating that can mute studio/interface mics on Windows.
    const base: MediaTrackConstraints = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    let stream: MediaStream;
    try {
      const audio: MediaTrackConstraints = deviceId ? { ...base, deviceId: { exact: deviceId } } : base;
      stream = await navigator.mediaDevices.getUserMedia({ audio });
    } catch {
      const audio: MediaTrackConstraints | boolean = deviceId ? { deviceId: { ideal: deviceId } } : true;
      stream = await navigator.mediaDevices.getUserMedia({ audio });
    }
    void navigator.mediaDevices.enumerateDevices().then((d) => setDevices(d.filter((x) => x.kind === "audioinput"))).catch(() => undefined);
    return stream;
  }
  const pickMic = (id: string) => { setDeviceId(id); localStorage.setItem("studio-mic", id); };

  async function micCheck() {
    setMic("Stay quiet for 3 seconds...");
    try {
      const stream = await openMic();
      let peak = 0;
      await meter.start(stream, (p) => { peak = Math.max(peak, p); });
      await new Promise((r) => setTimeout(r, 3000));
      meter.stop();
      stream.getTracks().forEach((t) => t.stop());
      setMic(peak > 0.12 ? "The room is noisy. Close a window, turn off a fan, or move somewhere quieter." : peak < 0.0002 ? "Hearing nothing. Is the microphone muted or the wrong one chosen?" : "Quiet enough. Now say a sentence and watch the bar: it should reach about the middle.");
      // Keep the meter alive for a few seconds so the person can try their voice.
      clearMicPreview();
      const s2 = await openMic();
      micStream.current = s2;
      await meter.start(s2);
      micTimer.current = setTimeout(() => { meter.stop(); clearMicPreview(); }, 6000);
    } catch {
      setMic(MIC_HELP);
    }
  }

  const [recN, setRecN] = useState<number>(); // which line is being recorded
  async function start(target: Line | undefined = line) {
    if (!target || recording.current) return;
    clearMicPreview();
    meter.stop();
    setMsg("");
    try {
      const stream = await openMic();
      const mr = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      let heard = 0;
      const n = target.n;
      setRecN(n);
      mr.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      mr.onstop = () => {
        meter.stop();
        stream.getTracks().forEach((t) => t.stop());
        recording.current = false;
        setRec(undefined);
        setRecN(undefined);
        if (chunks.length === 0) { setMsg(SILENT_HELP); return; }
        const blob = new Blob(chunks, { type: mr.mimeType || "audio/webm" });
        if (blob.size < 256) { setMsg(SILENT_HELP); return; }
        // Never discard a non-empty take client-side if the browser meter missed signal; let FFmpeg volumedetect verify.
        void run(async () => {
          setMsg("Saving your take...");
          const res = await fetch(`/api/projects/${id}/voice/take?line=${n}&name=take.webm`, { method: "POST", headers: { "x-studio-token": token() }, body: blob });
          if (!res.ok) throw new Error((await res.json()).message);
          const { take } = await res.json();
          setMsg(take.warn ?? (heard < 0.0005 ? "Saved (browser meter was quiet — play it back below to verify)." : "Saved. Listen to it below, or record the line again."));
          reload();
        });
      };
      await meter.start(stream, (p) => { heard = Math.max(heard, p); });
      mr.start(250);
      recording.current = true;
      setRec(mr);
    } catch {
      setMsg(MIC_HELP);
    }
  }

  const stop = () => rec?.stop();

  // Space starts and stops recording (when the person is not typing).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (e.code !== "Space" || tag === "INPUT" || tag === "TEXTAREA" || tag === "BUTTON" || tag === "AUDIO") return;
      e.preventDefault();
      if (rec) stop(); else void start();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (!data) return <Loading error={error} />;
  const noScript = lines.length === 0;
  const doneLines = lines.filter((l) => l.picked).length;
  const build = () => run(async () => {
    await post(`/projects/${id}/voice/build`, {});
    setMsg("Your voice is added to the video. You can go on to the next step.");
    onDone();
  });

  return (
    <div className="card voice">
      <h3>Record your voiceover</h3>
      {!noScript && (
        <div className="row">
          <button className={`btn small ${!whole ? "primary" : ""}`} disabled={!!rec} onClick={() => setMode("lines")}>Line by line</button>
          <button className={`btn small ${whole ? "primary" : ""}`} disabled={!!rec} onClick={() => setMode("whole")}>Whole script in one go</button>
          <button className="btn small" disabled={!!rec} onClick={() => void micCheck()}>Check my microphone</button>
        </div>
      )}
      {!noScript && <NarratorPanel id={id} line={line} lineCount={lines.length} disabled={!!rec} onChange={reload} />}
      {noScript && <p className="muted">There is no script yet, so there is nothing to read. You can still record freely.</p>}
      {devices.length > 1 && (
        <div className="row"><label className="muted">Microphone: <select value={deviceId} disabled={!!rec} onChange={(e) => pickMic(e.target.value)}>
          <option value="">System default</option>
          {devices.map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label || "Microphone"}</option>)}
        </select></label></div>
      )}
      {mic && <p className="muted">{mic}</p>}

      {!whole && (
        <>
          <div className="voice-chips"><span className="muted">{doneLines} of {lines.length} lines recorded</span></div>
          <div className="voice-cards">
            {lines.map((l, i) => {
              const active = recN === l.n;
              const pick = l.takes.find((t) => t.k === l.picked);
              return (
                <div key={l.n} className={`voice-card ${l.picked ? "done" : ""} ${active ? "live" : ""} ${i === cur ? "cur" : ""}`} onClick={() => !rec && setCur(i)}>
                  <div className="voice-card-head"><span className="voice-num">{l.n}</span><span className="muted">{l.beat}</span>{pick && <span className="muted">{mmss(pick.durationMs)}</span>}</div>
                  <p className="voice-card-text">{l.text || "Say anything you like."}</p>
                  {l.changed && <p className="muted">The script changed after you recorded this. Check your take still matches.</p>}
                  {active && <div className="voice-meter" aria-hidden><div style={{ width: `${Math.min(100, Math.round(meter.level * 130))}%` }} /></div>}
                  <div className="row">
                    {active
                      ? <button className="btn primary voice-rec on" onClick={(e) => { e.stopPropagation(); stop(); }}>■ Stop</button>
                      : <button className="btn primary" disabled={busy || (!!rec && !active)} onClick={(e) => { e.stopPropagation(); setCur(i); void start(l); }}>● {l.takes.length ? "Record again" : "Record"}</button>}
                    {pick && !active && <audio controls src={takeUrl(id, l.n, pick.k)} preload="none" />}
                  </div>
                  {pick?.warn && <p className="error">{pick.warn}</p>}
                  {l.takes.length > 1 && !active && (
                    <details className="voice-more"><summary className="muted">{l.takes.length} takes</summary>
                      <ul className="voice-takes">
                        {l.takes.map((t) => (
                          <li key={t.k}>
                            <label><input type="radio" name={`take-${l.n}`} checked={l.picked === t.k} disabled={busy || !!rec} onChange={() => void run(async () => { await post(`/projects/${id}/voice/pick`, { line: l.n, take: t.k }); reload(); })} /> Take {t.k}</label>
                            <audio controls src={takeUrl(id, l.n, t.k)} preload="none" />
                            <button className="btn small" disabled={busy || !!rec} onClick={() => void run(async () => { await post(`/projects/${id}/voice/discard`, { line: l.n, take: t.k }); reload(); })}>Delete</button>
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}

      {whole && line && (
        <div className="voice-prompt">
          <div className="muted">Read the whole script. Leave a breath between lines.</div>
          <p className="voice-say">{line.text || "Say anything you like."}</p>
        </div>
      )}

      {whole && (<>
      <div className="voice-meter" aria-hidden><div style={{ width: `${Math.min(100, Math.round(meter.level * 130))}%` }} /></div>
      <div className="row">
        {!rec
          ? <button className="btn primary voice-rec" disabled={busy} onClick={() => void start()}>● {line?.takes.length ? "Record again" : "Start recording"}</button>
          : <button className="btn primary voice-rec on" onClick={stop}>■ Stop</button>}
        <span className="muted">{rec ? "Recording... speak now." : "Tip: press the space bar to start and stop."}</span>
      </div>
      </>)}

      {whole && line && line.takes.length > 0 && (
        <ul className="voice-takes">
          {line.takes.map((t) => (
            <li key={t.k}>
              <label><input type="radio" name={`take-${line.n}`} checked={line.picked === t.k} disabled={busy || !!rec} onChange={() => void run(async () => { await post(`/projects/${id}/voice/pick`, { line: line.n, take: t.k }); reload(); })} /> Take {t.k}</label>
              <audio controls src={takeUrl(id, line.n, t.k)} preload="none" />
              <span className="muted">{mmss(t.durationMs)}</span>
              <button className="btn small" disabled={busy || !!rec} onClick={() => void run(async () => { await post(`/projects/${id}/voice/discard`, { line: line.n, take: t.k }); reload(); })}>Delete</button>
              {t.warn && <span className="error">{t.warn}</span>}
            </li>
          ))}
        </ul>
      )}

      <div className="row">
        <button className="btn primary" disabled={busy || !!rec || data.source === "none"} onClick={() => void build()}>
          Use these takes{data.source !== "none" ? ` (${mmss(data.totalMs)})` : ""}
        </button>
        <span className="muted">{data.source === "none" ? "Record at least one line first." : data.source === "whole" ? "Using your whole-script take." : "Joins the picked take of each line. Silence at the start and end of each take is cut for you."}</span>
      </div>
      {msg && <p className="muted">{msg}</p>}
      <Err msg={err} />
    </div>
  );
}
