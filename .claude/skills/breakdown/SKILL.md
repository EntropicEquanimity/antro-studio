---
name: breakdown
description: Break a reference video (a link or a downloaded file) into sortable facets, attach it to a style group, and pull out reusable hooks for the antro-studio library. Use when the person shares videos they like or asks to analyze content style.
---

# Reference breakdown

Turns a video the person likes into library knowledge: one **reference**, a place in a
**style group**, and any reusable **hooks**. Everything is a document asset in the shared
library, so other agents can sort and filter it (`studio ref list --where ... --by ...`).

## Rules

- **Facet values come only from `library/taxonomy.yaml`** (`studio ref vocab`). If nothing fits,
  write the closest value and add a `proposedFacets` entry to `data` with your suggestion and why.
  Never edit the taxonomy yourself; the person accepts new values.
- **Styles group videos; a video never gets a style of its own.** First look for an existing style
  (`studio ref list --kind style`) and add the reference to its `members`. Create a new style
  (status `candidate`) only when nothing existing fits; say so to the person.
- **The verdict is the person's.** Leave `verdict` empty. Only confirmed references
  (rating + why, `studio ref verdict`) count for the judge.
- **Say what you could see.** Set `inputs` to `frames-only`, `caption-only` or `full-video`. You
  cannot hear audio. For a downloaded video, `ref add` turns it into text: `data.transcript`
  (any language, auto-detected), `data.audio` (BPM and beat confidence, beat times, share of cuts on
  a beat, loudness per second, silences). Base music, voice and pacing facets on those; trust the
  BPM only when `beatConfidence` is 0.3 or more. Without a download, leave audio facets out unless a
  caption, subtitle or audio title states it.
- **Languages.** References may be in English, Chinese, Spanish or anything else. Keep quotes in
  the original language and add an English gloss in `notes`.
- **Brand fit is a hint**, never a restriction.

## Getting the material

1. **View first, download rarely.** Open the post in the browser at human pace (a handful of posts,
   pauses between them). For Instagram use `https://www.instagram.com/p/<code>/`, not `/reel/`
   (the reels feed shows other videos). Read the caption, hashtags, audio name, date, counts and
   top comments from the page text; seek the `<video>` element to sample frames (0.3 s, 1.5 s, then
   spread). Do not call a site's internal data endpoints.
2. **Mark standouts for a deep dive.** Set `deepDive: {status: wanted, reason: ...}` on the few
   references where audio, exact cut timing or a transcript would teach something new. The person
   downloads those.
3. **Downloaded file:** `studio ref add <file> --url <link> --slug <name>` measures duration,
   aspect, cuts, average shot length and loudness, transcribes speech, measures beats, keeps a
   contact sheet and key stills, and deletes the video (pass `--keep-source` only if the person asks). Then look at the stills in
   `library/references/<slug>/` and fill the facets.

## Writing the breakdown

Set facets with `studio ref facet <id> tone=funny,chaotic hook.type=cold-open-deadpan ...` and
put the rest in the reference's `data` (edit the sidecar `library/references/<slug>.meta.yaml`):

- `source`: url, platform, creator, posted date, caption, hashtags, audio name, stats at capture.
- `notes`: what happens, beat by beat with timestamps, in plain words.
- `hooks`: ids of hook entries it demonstrates.
- `deepDive`: status and reason.

For a **hook**, write the pattern so it works on any topic, why it works, one Brand A adaptation,
and `examples` (reference ids). For a **style**, keep `recipe` (beat list), `why_it_works`,
`brand_notes`, `remotion_parts_needed` and a `licence_note` (what we must replace with our own or
licensed material to copy it).

Bulk work can be written as a folder (`references/`, `styles/`, `hooks/`, `media/<ref id>/`)
and loaded with `studio ref import <dir>`, which normalises ids and rewrites links.

Finish with `studio ref check` (must report no violations) and tell the person which style groups
changed and which references you marked for a deep dive.
