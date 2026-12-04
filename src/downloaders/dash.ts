import type { MediaFormat } from "./types.js";

/**
 * Reads the streams out of a DASH manifest (MPD) that lists each stream as one file with a
 * <BaseURL>, which is how Instagram and Facebook embed theirs. Segment-template manifests
 * are not supported; nothing we fetch uses them yet.
 */
export function parseMpd(xml: string, base = ""): MediaFormat[] {
  const out: MediaFormat[] = [];
  for (const set of xml.match(/<AdaptationSet\b[\s\S]*?<\/AdaptationSet>/g) ?? []) {
    const setTag = set.match(/<AdaptationSet\b[^>]*>/)![0];
    const setType = attr(setTag, "contentType") ?? attr(setTag, "mimeType")?.split("/")[0];
    for (const rep of set.match(/<Representation\b[\s\S]*?(?:<\/Representation>|\/>)/g) ?? []) {
      const tag = rep.match(/<Representation\b[^>]*>/)![0];
      const type = attr(tag, "contentType") ?? attr(tag, "mimeType")?.split("/")[0] ?? setType;
      const baseUrl = rep.match(/<BaseURL>([\s\S]*?)<\/BaseURL>/)?.[1];
      if (!baseUrl || (type !== "video" && type !== "audio")) continue;
      const url = new URL(unescapeXml(baseUrl.trim()), base || undefined).toString();
      const num = (n: string) => (attr(tag, n) != null ? Number(attr(tag, n)) : undefined);
      out.push({
        url,
        kind: type,
        width: num("width"),
        height: num("height"),
        bitrate: num("bandwidth"),
        vcodec: type === "video" ? attr(tag, "codecs") : undefined,
      });
    }
  }
  return out;
}

function attr(tag: string, name: string): string | undefined {
  const m = tag.match(new RegExp(`\\s${name}="([^"]*)"`));
  return m ? unescapeXml(m[1]) : undefined;
}

function unescapeXml(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}
