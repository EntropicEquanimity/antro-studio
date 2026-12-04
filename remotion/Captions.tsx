import React, { useMemo } from "react";
import { AbsoluteFill, Easing, interpolate, Sequence, useCurrentFrame, useVideoConfig } from "remotion";
import { createTikTokStyleCaptions, type TikTokPage } from "@remotion/captions";
import { fontStack, type Timeline } from "../src/timeline/types";

const isCjk = (t: Timeline) => !!t.style.language?.startsWith("zh");

/** Word-by-word captions in pages, the spoken word highlighted (style "word-pop"). */
export const Captions: React.FC<{ timeline: Timeline }> = ({ timeline }) => {
  const { fps } = useVideoConfig();
  const pageMs = timeline.style.captionPageMs;
  const cjk = isCjk(timeline);
  const { pages } = useMemo(
    () =>
      createTikTokStyleCaptions({
        // Pages break only before a token that starts with a space. Chinese has no spaces, so give
        // every token one for paging; Page strips it again when drawing.
        captions: timeline.captions.map((w) => ({ ...w, text: cjk ? ` ${w.text.trim()}` : w.text, timestampMs: null })),
        combineTokensWithinMilliseconds: pageMs,
      }),
    [timeline.captions, pageMs, cjk],
  );

  return (
    <AbsoluteFill>
      {pages.map((page, i) => {
        const next = pages[i + 1];
        const start = Math.round((page.startMs / 1000) * fps);
        const lastToken = page.tokens.at(-1);
        const endMs = Math.min(next ? next.startMs : Infinity, (lastToken?.toMs ?? page.startMs) + 400);
        const dur = Math.round((endMs / 1000) * fps) - start;
        if (dur <= 0) return null;
        return (
          <Sequence key={i} from={start} durationInFrames={dur} name={`caption ${i + 1}`}>
            <Page page={page} timeline={timeline} />
          </Sequence>
        );
      })}
    </AbsoluteFill>
  );
};

const Page: React.FC<{ page: TikTokPage; timeline: Timeline }> = ({ page, timeline }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const s = timeline.style;
  const now = page.startMs + (frame / fps) * 1000;
  return (
    <div
      style={{
        position: "absolute",
        left: "8%",
        width: "84%",
        top: `${s.captionY * 100}%`,
        translate: "0 -50%",
        textAlign: "center",
        fontFamily: fontStack(s),
        fontWeight: s.fontWeight,
        fontSize: s.captionSizePx,
        lineHeight: 1.1,
        whiteSpace: "pre-wrap",
        textTransform: s.captionUppercase ? "uppercase" : "none",
        WebkitTextStroke: `${Math.round(s.captionSizePx / 9)}px ${s.captionStroke}`,
        paintOrder: "stroke fill",
        scale: String(interpolate(frame, [0, 5], [0.85, 1], {
          extrapolateLeft: "clamp", extrapolateRight: "clamp", easing: Easing.out(Easing.quad),
        })),
      }}
    >
      {page.tokens.map((tok, i) => {
        const active = tok.fromMs <= now && tok.toMs > now;
        return (
          <span key={`${tok.fromMs}-${i}`} style={{ color: active ? s.captionHighlight : s.captionColor }}>
            {isCjk(timeline) ? tok.text.trim() : tok.text}
          </span>
        );
      })}
    </div>
  );
};
