import { useEffect, useRef, useState, type ReactNode } from "react";
import { get } from "./api";

export const libUrl = (p: string) => `/file/library/${p.split("/").map(encodeURIComponent).join("/")}`;

export type Visual = { id: string; kind: string; thumb?: string; stills: string[]; peaks?: number[] };

/** Loads an asset's thumbnail and waveform only once its tile scrolls into view. */
export function useVisual(id: string): [Visual | undefined, (el: Element | null) => void] {
  const [v, setV] = useState<Visual>();
  const [seen, setSeen] = useState(false);
  const obs = useRef<IntersectionObserver | undefined>(undefined);
  const ref = (el: Element | null) => {
    obs.current?.disconnect();
    if (!el) return;
    obs.current = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setSeen(true); obs.current?.disconnect(); } }, { rootMargin: "200px" });
    obs.current.observe(el);
  };
  useEffect(() => {
    if (!seen) return;
    let live = true;
    get<Visual>(`/library/${id}/visual`).then((x) => live && setV(x)).catch(() => undefined);
    return () => { live = false; };
  }, [id, seen]);
  return [v, ref];
}

export function Wave({ peaks, playing, className = "" }: { peaks: number[]; playing?: boolean; className?: string }) {
  const w = peaks.length;
  return (
    <svg className={`wave ${playing ? "playing" : ""} ${className}`} viewBox={`0 0 ${w} 40`} preserveAspectRatio="none" aria-label="Waveform">
      {peaks.map((p, i) => <rect key={i} x={i + 0.1} y={20 - p * 19} width={0.8} height={Math.max(1, p * 38)} />)}
    </svg>
  );
}

/** Round gauge: value from 0 to max, amber when below the mark. */
export function Ring({ value, max = 1, mark, label }: { value?: number; max?: number; mark?: number; label?: string }) {
  if (value === undefined) return <div className="ring2 none" aria-label="no data"><b>–</b></div>;
  const low = mark !== undefined && value < mark;
  return <div className={`ring2 ${low ? "warn" : ""}`} style={{ ["--pct" as string]: `${Math.min(100, (value / max) * 100)}%` }}><b>{label ?? value.toFixed(1)}</b></div>;
}

export function Spark({ values, min, max, mark }: { values: number[]; min?: number; max?: number; mark?: number }) {
  if (values.length < 2) return <span className="muted">Not enough yet for a trend</span>;
  const lo = min ?? Math.min(...values), hi = max ?? Math.max(...values), span = hi - lo || 1;
  const x = (i: number) => (i / (values.length - 1)) * 200;
  const y = (v: number) => 44 - ((v - lo) / span) * 40;
  return (
    <svg className="spark" viewBox="0 0 200 48" preserveAspectRatio="none" role="img" aria-label="Trend">
      {mark !== undefined && <line x1="0" x2="200" y1={y(mark)} y2={y(mark)} />}
      <polyline points={values.map((v, i) => `${x(i)},${y(v)}`).join(" ")} />
      <circle cx={x(values.length - 1)} cy={y(values.at(-1)!)} r="3" />
    </svg>
  );
}

export function Bar({ label, value, max, mark }: { label: string; value: number; max: number; mark?: number }) {
  return (
    <div className="bar"><span title={label}>{label}</span><i><b className={mark !== undefined && value < mark ? "low" : ""} style={{ width: `${Math.min(100, (value / max) * 100)}%` }} /></i><span>{value.toFixed(1)}</span></div>
  );
}

export function Stars({ n }: { n?: number }) {
  return n ? <span className="stars" aria-label={`${n} of 5`}>{"★".repeat(n)}{"☆".repeat(5 - n)}</span> : null;
}

export const KIND_ICON: Record<string, string> = { music: "♪", sfx: "✺", voice: "🎙", footage: "▶", image: "▣", hook: "✦", style: "◈", reference: "◎", motion: "◇", transition: "⇄", font: "A", caption: "❝" };

/** Image if there is one, else a big kind icon. */
export function Picture({ src, kind, children }: { src?: string; kind: string; children?: ReactNode }) {
  return <>{src ? <img loading="lazy" src={libUrl(src)} alt="" /> : <span className="kind">{KIND_ICON[kind] ?? "▤"}</span>}{children}</>;
}

/** Plays an asset's audio on hover (and on click for touch), stops when the pointer leaves. */
export function useHoverAudio(url: string) {
  const a = useRef<HTMLAudioElement | undefined>(undefined);
  const [on, setOn] = useState(false);
  const stop = () => { a.current?.pause(); setOn(false); };
  const start = () => {
    a.current ??= Object.assign(new Audio(), { preload: "none" });
    a.current.src = url;
    a.current.onended = () => setOn(false);
    a.current.play().then(() => setOn(true)).catch(() => setOn(false));
  };
  useEffect(() => () => { a.current?.pause(); }, []);
  return { on, start, stop, toggle: () => (on ? stop() : start()) };
}
