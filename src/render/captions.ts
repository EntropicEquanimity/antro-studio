// Groups spoken words into caption pages (a few words on screen at once).
import type { CaptionWord } from "../timeline/types.js";

export interface CaptionToken {
  text: string;
  fromMs: number;
  toMs: number;
}
export interface CaptionPage {
  startMs: number;
  /** When the page leaves the screen: the next page starts, or a short hold after its last word. */
  endMs: number;
  tokens: CaptionToken[];
}

/**
 * A new page starts at a word that begins with a space once the current page has run for
 * `pageMs`. Chinese has no spaces between words, so every word may start a page there.
 */
export function pageCaptions(words: CaptionWord[], pageMs: number, cjk: boolean, holdMs = 400): CaptionPage[] {
  const pages: CaptionPage[] = [];
  for (const w of words) {
    const text = cjk ? w.text.trim() : w.text;
    if (!text.trim()) continue;
    const token = { text, fromMs: w.startMs, toMs: w.endMs };
    const last = pages.at(-1);
    const canBreak = cjk || text.startsWith(" ");
    if (!last || (canBreak && token.fromMs - last.startMs >= pageMs)) {
      pages.push({ startMs: token.fromMs, endMs: token.toMs, tokens: [{ ...token, text: text.trimStart() }] });
    } else {
      last.tokens.push(token);
    }
  }
  pages.forEach((p, i) => {
    const next = pages[i + 1];
    const lastWord = p.tokens.at(-1)!;
    p.endMs = Math.min(next ? next.startMs : Infinity, lastWord.toMs + holdMs);
  });
  return pages.filter((p) => p.endMs > p.startMs);
}
