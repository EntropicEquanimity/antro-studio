import React, { useMemo, useState } from "react";
import { AbsoluteFill, Easing, interpolate, Sequence, useCurrentFrame, useDelayRender, useVideoConfig } from "remotion";
import { Audio, Video } from "@remotion/media";
import { getAvailableFonts } from "@remotion/google-fonts";
import { fontStack, type EditProps, type MusicClip, type Timeline, type TitleOverlay, type VideoClip } from "../src/timeline/types";
import { Captions } from "./Captions";

const url = (base: string, src: string) => `${base}/${src.split("/").map(encodeURIComponent).join("/")}`;

/**
 * Loads the style's Google fonts before the first frame renders: the main font (latin) and any
 * language fallbacks (all subsets; for Chinese the browser fetches only the slices it uses).
 */
const useStyleFonts = (families: string[], weight: number) => {
  const { delayRender, continueRender } = useDelayRender();
  useState(() => families.map((family, k) => loadOne(family, weight, k === 0 ? ["latin"] : undefined, delayRender, continueRender)));
};

const loadOne = (family: string, weight: number, subsets: string[] | undefined, delayRender: (l: string) => number, continueRender: (h: number) => void) => {
  {
    const font = getAvailableFonts().find((f) => f.fontFamily === family);
    if (!font) return null; // not a Google font: assume it is installed locally
    const handle = delayRender(`font ${family}`);
    font
      .load()
      .then(async (m) => {
        // loadFont waits forever if the font host is unreachable, so probe one file first.
        const files = m.getInfo().fonts?.normal?.[String(weight)] ?? {};
        const fileUrl = subsets ? files[subsets[0]] : Object.values(files)[0];
        if (fileUrl) await fetch(fileUrl, { method: "HEAD" });
        await m.loadFont("normal", { weights: [String(weight)] as never[], ...(subsets ? { subsets: subsets as never[] } : {}) }).waitUntilDone();
      })
      .then(() => continueRender(handle))
      .catch((e) => {
        // Offline or blocked: render with a fallback font rather than failing the video.
        console.warn(`font ${family} could not load, using a fallback: ${e}`);
        continueRender(handle);
      });
    return handle;
  }
};

export const Edit: React.FC<EditProps> = ({ timeline, mediaBase, scale }) => {
  const { fps } = useVideoConfig();
  const t = timeline;
  useStyleFonts([t.style.fontFamily, ...(t.style.fontFallbacks ?? [])], t.style.fontWeight);
  const fr = (ms: number) => Math.round((ms / 1000) * fps);

  return (
    <AbsoluteFill style={{ backgroundColor: t.style.background }}>
      {/* Lay out at full size, then scale down for previews. */}
      <AbsoluteFill style={{ width: t.width, height: t.height, scale: String(scale), transformOrigin: "0 0" }}>
        {t.video.map((c, i) => (
          <Sequence key={`v${i}`} from={fr(c.atMs)} durationInFrames={Math.max(1, fr(c.durationMs))} name={`video ${i + 1}`}>
            <VideoLayer clip={c} base={mediaBase} fit={t.style.videoFit} />
          </Sequence>
        ))}
        {t.overlays.map((o, i) => (
          <Sequence key={`o${i}`} from={fr(o.atMs)} durationInFrames={Math.max(1, fr(o.durationMs))} name={`title ${i + 1}`}>
            <Title overlay={o} timeline={t} />
          </Sequence>
        ))}
        <Captions timeline={t} />
      </AbsoluteFill>

      {t.voice.map((a, i) => (
        <Sequence key={`a${i}`} from={fr(a.atMs)} durationInFrames={Math.max(1, fr(a.durationMs))} name={`voice ${i + 1}`}>
          <Audio src={url(mediaBase, a.src)} trimBefore={fr(a.trimStartMs)} volume={a.volume} />
        </Sequence>
      ))}
      {t.music.map((m, i) => (
        <Sequence key={`m${i}`} from={fr(m.atMs)} durationInFrames={Math.max(1, fr(m.durationMs))} name={`music ${i + 1}`}>
          <MusicLayer clip={m} timeline={t} base={mediaBase} />
        </Sequence>
      ))}
      {t.sfx.map((s, i) => (
        <Sequence key={`s${i}`} from={fr(s.atMs)} durationInFrames={fr(2000)} name={`sfx ${i + 1}`}>
          <Audio src={url(mediaBase, s.src)} volume={s.volume} />
        </Sequence>
      ))}
    </AbsoluteFill>
  );
};

const VideoLayer: React.FC<{ clip: VideoClip; base: string; fit: Timeline["style"]["videoFit"] }> = ({ clip, base, fit }) => {
  const { fps } = useVideoConfig();
  const src = url(base, clip.src);
  const trimBefore = Math.round((clip.trimStartMs / 1000) * fps);
  if (fit === "cover") {
    return <Video src={src} trimBefore={trimBefore} muted objectFit="cover" style={{ width: "100%", height: "100%" }} />;
  }
  return (
    <AbsoluteFill>
      <Video src={src} trimBefore={trimBefore} muted objectFit="cover"
        style={{ width: "100%", height: "100%", filter: "blur(40px) brightness(0.55)", scale: "1.15" }} />
      <AbsoluteFill style={{ justifyContent: "center" }}>
        <Video src={src} trimBefore={trimBefore} muted objectFit="contain" style={{ width: "100%", height: "100%" }} />
      </AbsoluteFill>
    </AbsoluteFill>
  );
};

/** Music with fades, lowered while the voice speaks (ducking). */
const MusicLayer: React.FC<{ clip: MusicClip; timeline: Timeline; base: string }> = ({ clip, timeline, base }) => {
  const { fps } = useVideoConfig();
  const speech = useMemo(() => speechRanges(timeline), [timeline]);
  const volume = (f: number) => {
    const local = (f / fps) * 1000;
    const at = clip.atMs + local;
    const fadeIn = clip.fadeInMs ? Math.min(1, local / clip.fadeInMs) : 1;
    const fadeOut = clip.fadeOutMs ? Math.min(1, (clip.durationMs - local) / clip.fadeOutMs) : 1;
    let level = clip.volume;
    if (clip.duck) {
      const d = distanceToSpeech(at, speech);
      level = interpolate(d, [0, 250], [timeline.style.musicDuckVolume, clip.volume], {
        extrapolateLeft: "clamp", extrapolateRight: "clamp",
      });
    }
    return Math.max(0, level * Math.max(0, fadeIn) * Math.max(0, fadeOut));
  };
  return (
    <Audio src={url(base, clip.src)} trimBefore={Math.round((clip.trimStartMs / 1000) * fps)} loop={clip.loop} volume={volume} />
  );
};

const Title: React.FC<{ overlay: TitleOverlay; timeline: Timeline }> = ({ overlay, timeline }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const s = timeline.style;
  const outStart = (overlay.durationMs / 1000) * fps - 6;
  return (
    <AbsoluteFill style={{ alignItems: "center" }}>
      <div
        style={{
          position: "absolute",
          top: "20%",
          width: "84%",
          textAlign: "center",
          fontFamily: fontStack(s),
          fontWeight: 900,
          fontSize: s.titleSizePx,
          lineHeight: 1.05,
          color: s.captionColor,
          textTransform: s.captionUppercase ? "uppercase" : "none",
          WebkitTextStroke: `${Math.round(s.titleSizePx / 10)}px ${s.captionStroke}`,
          paintOrder: "stroke fill",
          scale: String(interpolate(frame, [0, 8], [0.6, 1], {
            extrapolateLeft: "clamp", extrapolateRight: "clamp", easing: Easing.out(Easing.back(2)),
          })),
          opacity: interpolate(frame, [0, 4, outStart, outStart + 6], [0, 1, 1, 0], {
            extrapolateLeft: "clamp", extrapolateRight: "clamp",
          }),
        }}
      >
        {overlay.text}
      </div>
    </AbsoluteFill>
  );
};

type Span = { startMs: number; endMs: number };

/** Words merged into spans of continuous speech. */
const speechRanges = (t: Timeline): Span[] => {
  const out: Span[] = [];
  for (const w of t.captions) {
    const last = out.at(-1);
    if (last && w.startMs - last.endMs < 400) last.endMs = Math.max(last.endMs, w.endMs);
    else out.push({ startMs: w.startMs, endMs: w.endMs });
  }
  return out;
};

const distanceToSpeech = (ms: number, spans: Span[]): number => {
  let best = Infinity;
  for (const s of spans) {
    if (ms >= s.startMs && ms <= s.endMs) return 0;
    best = Math.min(best, Math.abs(ms - s.startMs), Math.abs(ms - s.endMs));
  }
  return best;
};
