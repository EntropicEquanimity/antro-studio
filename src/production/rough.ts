import { languageInfo, type Language } from "../i18n/language.js";
import type { CaptionWord } from "../timeline/types.js";

/** Pause between two voiceover lines in the scratch track, matching the recorder's join gap. */
export const SCRATCH_GAP_MS = 350;
const MIN_LINE_MS = 1200;

export interface Scratch {
  words: CaptionWord[];
  /** Start and end of each line in the scratch voice, in the same order as the input lines. */
  lines: { startMs: number; endMs: number }[];
  totalMs: number;
}

const CJK = /[㐀-鿿豈-﫿぀-ヿ가-힯]/;

function pieces(text: string, cjk: boolean): string[] {
  if (!cjk) return text.split(/\s+/).filter(Boolean);
  // CJK has no spaces: keep Latin words whole and cut Chinese into pairs of characters so captions can wrap.
  const out: string[] = [];
  let buf = "";
  for (const ch of text.replace(/\s+/g, " ")) {
    if (CJK.test(ch)) {
      buf += ch;
      if ([...buf].length >= 2) { out.push(buf); buf = ""; }
    } else if (ch === " ") {
      if (buf) { out.push(buf); buf = ""; }
    } else buf += ch;
  }
  if (buf) out.push(buf);
  return out;
}

/**
 * A stand-in for the voice before it is recorded: every line gets a duration from the language's
 * speaking rate, words are spread evenly inside it. Gives the rough preview real timing for cuts and captions.
 * No speech is made; the track is silent.
 */
export function scratchTiming(lines: string[], language?: Language): Scratch {
  const info = languageInfo(language);
  const words: CaptionWord[] = [];
  const spans: Scratch["lines"] = [];
  let at = 0;
  for (const text of lines) {
    const parts = pieces(text, info.cjk);
    const units = Math.max(1, info.cjk ? [...text.replace(/\s/g, "")].length : parts.length);
    const dur = Math.max(MIN_LINE_MS, Math.round((units / info.unitsPerSecond) * 1000));
    const each = dur / Math.max(1, parts.length);
    parts.forEach((w, i) => {
      words.push({
        text: info.cjk && !CJK.test(w[0] ?? "") ? ` ${w}` : info.cjk ? w : ` ${w}`,
        startMs: Math.round(at + i * each),
        endMs: Math.round(at + (i + 1) * each),
        confidence: null,
      });
    });
    spans.push({ startMs: at, endMs: at + dur });
    at += dur + SCRATCH_GAP_MS;
  }
  return { words, lines: spans, totalMs: Math.max(0, at - SCRATCH_GAP_MS) };
}
