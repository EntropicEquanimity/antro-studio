// Builds the ASS subtitle file that draws the captions and title cards (libass renders it inside ffmpeg).
import { pageCaptions } from "./captions.js";
import { pickFace } from "./fonts.js";
import type { Timeline } from "../timeline/types.js";

/** "#fff" or "#ffcc00" to ASS's &HBBGGRR (alpha 0). Anything else is white. */
export function assColor(hex: string): string {
  let h = hex.trim().replace(/^#/, "");
  if (h.length === 3) h = [...h].map((c) => c + c).join("");
  if (!/^[0-9a-f]{6}/i.test(h)) h = "ffffff";
  const [r, g, b] = [h.slice(0, 2), h.slice(2, 4), h.slice(4, 6)];
  return `&H00${b}${g}${r}`.toUpperCase();
}

/** 1:23:45.67 style time, in centiseconds. */
export function assTime(ms: number): string {
  const cs = Math.max(0, Math.round(ms / 10));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const c = cs % 100;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${h}:${p(m)}:${p(s)}.${p(c)}`;
}

const esc = (t: string) => t.replace(/\\/g, "＼").replace(/[{}]/g, "").replace(/\r?\n/g, " ");
const num = (n: number) => String(Math.round(n * 100) / 100);

/** The font to draw with: the style's font, or the language's own font for Chinese (Montserrat has no Chinese glyphs). */
function faceFor(t: Timeline) {
  const s = t.style;
  const cjkFont = s.language?.startsWith("zh") ? s.fontFallbacks?.[0] : undefined;
  return cjkFont ? pickFace(cjkFont, 700) : pickFace(s.fontFamily, s.fontWeight);
}

/** `scale` shrinks everything for previews; w and h are the (already scaled) frame size. */
export function buildAss(t: Timeline, w: number, h: number, scale: number): string {
  const s = t.style;
  const face = faceFor(t);
  const cjk = !!s.language?.startsWith("zh");
  const capSize = s.captionSizePx * scale * face.lineRatio;
  const titleSize = s.titleSizePx * scale * face.lineRatio;
  const marginX = Math.round(w * 0.08);
  const styleLine = (name: string, size: number, outline: number) =>
    `Style: ${name},${face.assName},${num(size)},${assColor(s.captionColor)},${assColor(s.captionColor)},${assColor(s.captionStroke)},&H00000000,${face.bold ? -1 : 0},0,0,0,100,100,0,0,1,${num(outline)},0,5,${marginX},${marginX},0,1`;
  const lines: string[] = [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${w}`,
    `PlayResY: ${h}`,
    "WrapStyle: 0",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding",
    // Stroke: CSS drew a centred stroke of size/9 under the fill, so half of it showed outside.
    styleLine("Caption", capSize, (s.captionSizePx * scale) / 18),
    styleLine("Title", titleSize, (s.titleSizePx * scale) / 20),
    "",
    "[Events]",
    "Format: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text",
  ];
  const cased = (x: string) => (s.captionUppercase ? x.toUpperCase() : x);
  const hi = assColor(s.captionHighlight);
  const base = assColor(s.captionColor);

  for (const page of pageCaptions(t.captions, s.captionPageMs, cjk)) {
    // One event per stretch of time, so the spoken word can be coloured while it is said.
    const cuts = new Set<number>([page.startMs, page.endMs]);
    for (const k of page.tokens) {
      if (k.fromMs > page.startMs && k.fromMs < page.endMs) cuts.add(k.fromMs);
      if (k.toMs > page.startMs && k.toMs < page.endMs) cuts.add(k.toMs);
    }
    const times = [...cuts].sort((a, b) => a - b);
    for (let i = 0; i < times.length - 1; i++) {
      const [from, to] = [times[i], times[i + 1]];
      const body = page.tokens
        .map((k) => `{\\1c${k.fromMs <= from && k.toMs > from ? hi : base}}${esc(cased(k.text))}`)
        .join("");
      const pop = i === 0 ? "\\fscx85\\fscy85\\t(0,83,0.5,\\fscx100\\fscy100)" : "";
      lines.push(`Dialogue: 0,${assTime(from)},${assTime(to)},Caption,,0,0,0,,{\\an5\\pos(${Math.round(w / 2)},${Math.round(s.captionY * h)})${pop}}${body}`);
    }
  }

  for (const o of t.overlays) {
    const pos = `\\an8\\pos(${Math.round(w / 2)},${Math.round(h * 0.2)})`;
    const pop = "\\fscx60\\fscy60\\t(0,200,\\fscx108\\fscy108)\\t(200,300,\\fscx100\\fscy100)";
    lines.push(`Dialogue: 1,${assTime(o.atMs)},${assTime(o.atMs + o.durationMs)},Title,,${Math.round(w * 0.08)},${Math.round(w * 0.08)},0,,{${pos}${pop}\\fad(130,200)}${esc(cased(o.text))}`);
  }
  return lines.join("\n") + "\n";
}
