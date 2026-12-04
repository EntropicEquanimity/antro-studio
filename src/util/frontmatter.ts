import YAML from "yaml";

/** Split "---\n<yaml>\n---\n<body>" into data and body. No front matter gives {} and the whole text. */
export function parseFrontMatter<T = Record<string, unknown>>(text: string): { data: T; body: string } {
  const m = text.replace(/^﻿/, "").match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { data: {} as T, body: text };
  return { data: (YAML.parse(m[1]) ?? {}) as T, body: m[2] };
}

export function withFrontMatter(data: Record<string, unknown>, body: string): string {
  const clean = Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined));
  return `---\n${YAML.stringify(clean).trimEnd()}\n---\n\n${body.trim()}\n`;
}
