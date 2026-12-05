---
name: studio-niche-research
description: Research what is working right now in a channel's niche (trending topics, common hooks, formats) and save a sourced "What's working" report to antro-studio. Use when asked for niche research, trends, or "what's working", or before a big brainstorm.
---

# Niche research ("What's working")

Goal: one short, sourced report per brand that makes the next brainstorm better. The person reads it at a glance in Ideas > What's working, so be specific and brief.

## Rules

- **Only public pages.** Use your own web search and fetch. Do not log in to any account, do not use a site's internal endpoints, do not scrape. If a page will not open, skip it.
- **Every claim cites a source.** Collect sources first (title and full link), then refer to them by number (1 = the first source). A topic, hook or format with no source does not go in.
- **Say what you saw, not what you guess.** Heat 5 means it showed up in many places; 1 means one faint sign.
- **The person decides what becomes a reference.** You only flag standouts.

## Steps

1. `niche_get` for the brand: stay inside its niche, audience, tone and languages. `research_list` for earlier reports, so you say what changed rather than repeating.
2. `ref_list` for the references the person saved and liked: what do they have in common? Note the ids in `fromReferences`. Add `idea_feedback` if you want to lean toward what they kept.
3. Search the web: what is trending in this niche this month, which hooks and formats come up again and again, which videos stand out. Aim for 6 to 12 sources, not 40. For a Chinese or Spanish brand, search in that language too.
4. `lib_search` with `kind: hook` so a hook pattern can point at a library hook (`hookAsset`) it resembles.
5. `research_set` with:
   - `summary`: two or three sentences, the most important things.
   - `topics` (3 to 6): name, one-line why, `heat` 1 to 5, `sources`.
   - `hooks` (3 to 6): pattern name, one real or typical example line (12 words or fewer), `hookAsset` when one fits, `sources`.
   - `formats` (2 to 4): name, one-line note, typical `seconds`, `sources`.
   - `standouts` (0 to 3): link, title, why it stands out. Only posts worth a deep look.
   - `sources` and `fromReferences`.
6. Tell the person the report is ready under Ideas > What's working. Do not start any videos.

The studio-ideate skill reads the newest report: ideas should reuse its topics, hooks and formats, and say so in the card's `source` ("research").
