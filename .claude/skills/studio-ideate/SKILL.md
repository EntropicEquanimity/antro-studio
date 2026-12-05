---
name: studio-ideate
description: Find and write video ideas for antro-studio (stage 1), from the person's game dev git history for Brand A or from topics for Brand B. Use when asked for ideas or to fill the idea backlog.
---

# Ideate (stage 1)

Goal: a few strong idea cards, not many weak ones. Each card is one video someone would stop scrolling for.

## Brand A: game dev

1. `game_activity` (default: the last 14 days). Active projects (C:\GameDev, including the Entro engine) come first, then the less active ones (D:\GameDev). Only read their history; never change anything in those folders.
2. Look for moments that show **visible change** a player would care about: a mechanic that now feels good, a bug with a funny or dramatic failure, a before/after, a system finally working, a number that moved a lot, a hard problem solved. Skip refactors and chores unless there is a story in them.
3. Call `niche_get` for the brand and keep ideas inside its niche, audience, tone and language. If `saved` is false, tell the person to fill in Settings > "What is each channel about?" and carry on with the starting point.
3. Group related commits into one idea. One short is one moment.
4. Run `idea_feedback` for the brand: lean toward ideas the person kept or asked "more like this" for, and away from what they dropped (their notes say why).
5. Run `research_list` for the brand and read the newest "What's working" report: lean on its topics, hooks and formats, and set `source` to `research` on ideas that came from it. If there is none and the person wants fresh trends, use the studio-niche-research skill first.
6. Run `idea_list` first so you don't repeat an idea that already exists, was promoted, or was dropped.

## Brand B: interesting topics

Pick topics with a clear surprise or tension that fits one question. Note two or three sources to check in research.

## Each card (`idea_add`)

- `title`: what the video is about, in plain words.
- `brand`, `format`: `short` unless the story needs more than 60 s.
- `language`: leave it out to use the brand's default. Set `zh` (Traditional), `zh-Hans` or `es` when the idea is for that audience. The person speaks Chinese fluently and Spanish passably, so keep Spanish ideas simple to say.
- `angle`: one line, the take that makes this different from the obvious video.
- `why`: one or two lines on why it should work for this audience. The person reads the card at a glance, so keep both short.
- `hooks`: **three** options, each from a different hook asset in the library (`lib_search` with `kind: hook`, then `lib_show` for its pattern). Each is 12 words or fewer and makes sense without the video.
- `hookAssets`: the library hook asset id behind each hook, same order. The card shows the pattern name next to each hook.
- `source`: `git:<repo>` (put the commit hashes in the notes), `research`, or `person`.
- `notes`: why now, what the viewer sees, and what footage exists or needs capturing.

Then tell the person which ideas you added, one line each. Don't promote ideas yourself unless asked. The person picks (`studio idea promote <id>`, or "make idea X").
