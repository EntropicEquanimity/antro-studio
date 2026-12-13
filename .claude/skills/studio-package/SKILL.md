---
name: studio-package
description: Package an antro-studio video and hand it off to antro (stages 9 and 10). Writes package.md, renders the final, and submits the draft to antro. Use when a project is at the package or handoff stage.
---

# Package and hand off (stages 9 and 10)

The person already approved the edit at Review. Now get it into antro as a draft. antro's release rules take over from there: for EMG the person confirms in antro, and for BLS there is a veto window. You can't approve, and nothing here tries to.

## Package (stage 9)

Make the title, thumbnail and description match the brand's identity in `brands/<brand>/BRAND.md`, including the tag it puts in descriptions.

1. Read `script.md`, the latest review (`review_get`), any hook or title A/B pick (`ab_list`), and the brand's lessons (`taste_signals`).
2. Render the final if `renders/final.mp4` is missing or older than the timeline: `render` with `quality: final`. It must pass the hard checks.
3. Write `package.md` with `doc_write` (doc `package`):

```markdown
---
title: I spent 3 days on one jump        # the picked hook, or the script's hook; 100 characters max
description: |
  Wall jumps finally feel right. Two lines on what changed and why it matters to a player.
tags: [gamedev, indiedev, unity, devlog, madewithunity]
thumbnail: review/pack/frames/f03.jpg    # optional: the clearest frame of the payoff, relative to the project
instagram: { caption: "..." }            # optional per-platform override (youtube can override title too)
---
One or two sentences on why this title and caption, shown to the person next to each post in antro.
```

- Instagram, TikTok and Facebook get the title, then the description, then the tags as hashtags. Instagram takes at most 5 hashtags, so put the best 5 first. YouTube gets the title and the description. X gets the title only, unless you give an `x` override.
- Write in the project's language (`project_status` shows it). For Chinese, use the project's script (Traditional or Simplified).
- Don't add an AI-music note yourself. The studio adds "Music: AI-generated with Google Flow." whenever the edit uses a Flow track.
- Don't set a release time. antro's default applies (the person chose this).

4. Check it: `handoff` with `dry_run: true`. It lists each account and the exact text it gets, plus the checks: lengths, hashtags, final render, antro brand and accounts. Fix package.md until every check passes. Then `project_advance`.

## Hand off (stage 10)

1. `handoff`. This creates the draft in antro (or updates the same one if it was handed off before), with one post per brand account that takes the format, and submits them.
2. Report to the person, one line per account: EMG posts are "waiting for you to approve in antro", BLS posts "auto-approve at <time> unless you veto".
3. If a check fails or antro can't be reached, say what failed and stop. Don't retry in a loop.

## Afterwards

`antro_sync` (it also runs by itself every 30 minutes) brings back what happened:
- **Published:** the permalink is saved, and the project is done.
- **Vetoed:** the project returns to Review with the person's note. Read the note in `project_status` and fix the right stage before anything else.
- **The person edited the title or caption in antro:** the edit is saved into package.md as their version. `studio-lessons` learns from it.
- **Failed:** tell the person antro's error.
