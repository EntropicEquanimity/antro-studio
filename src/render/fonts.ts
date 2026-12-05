// The fonts shipped in assets/fonts (all SIL Open Font Licence) and how captions refer to them.
// libass finds a font by the name inside the file, so each weight we ship has its own name here.
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface FontFace {
  /** The style's fontFamily. */
  family: string;
  weight: number;
  /** Font name as stored in the file (what ASS asks for). */
  assName: string;
  bold: boolean;
  /**
   * libass sizes text by the font's full line height, CSS by the em. This is that line height
   * divided by the em, so a style's pixel size looks the same as it did in the browser.
   */
  lineRatio: number;
}

export const FACES: FontFace[] = [
  { family: "Anton", weight: 400, assName: "Anton", bold: false, lineRatio: 1.733 },
  { family: "Montserrat", weight: 700, assName: "Montserrat", bold: true, lineRatio: 1.562 },
  { family: "Montserrat", weight: 800, assName: "Montserrat ExtraBold", bold: false, lineRatio: 1.562 },
  { family: "Montserrat", weight: 900, assName: "Montserrat Black", bold: false, lineRatio: 1.562 },
  { family: "Noto Sans TC", weight: 700, assName: "Noto Sans TC", bold: true, lineRatio: 1.448 },
  { family: "Noto Sans SC", weight: 700, assName: "Noto Sans SC", bold: true, lineRatio: 1.448 },
];

/** Closest shipped weight of the family; an unknown family is used by name (it may be installed on the PC). */
export function pickFace(family: string, weight: number): FontFace {
  const mine = FACES.filter((f) => f.family.toLowerCase() === family.toLowerCase());
  if (!mine.length) return { family, weight, assName: family, bold: weight >= 700, lineRatio: 1.2 };
  return mine.reduce((a, b) => (Math.abs(b.weight - weight) < Math.abs(a.weight - weight) ? b : a));
}

export const fontsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "assets", "fonts");
