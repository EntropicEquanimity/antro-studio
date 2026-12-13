---
name: studio-script
description: Write script.md for an antro-studio project (stage 4), check it, and make the recording sheet. Use when a project is at the script stage.
---

# Script (stage 4)

Read `brief.md`, `research.md` and the `notes` in `project_status`. Look up hook patterns with `lib_search` (`kind: hook`). Use `lib_show` to see a hook's pattern, why it works, the EMG adaptation and the example references.

Start the script with the brand's signature intro and end it the way `brands/<brand>/BRAND.md` says. For BLS, follow the person's standing rules in `docs/CONTENT-RULES.md`: respect the viewer, show don't tell, numbers on screen rather than spoken, recent references, nuance over one average, real footage with a shot plan, and an ending that leaves a question.

## Format (the studio parses it)

```markdown
---
hook: I broke wall jumps for three days
hooks:
  - I broke wall jumps for three days
  - This one bug ate my whole week
  - "Wall jumps: before vs after"
targetSeconds: 40
style: devlog-punchy
---

## Hook
VO: I broke wall jumps for three days.
TEXT: 3 DAYS. ONE BUG.
SHOT: player slides off the wall instead of sticking, slowed down

## Problem
VO: ...
SHOT: ...
```

- `hook` is the chosen one. It becomes the title text in the first second. `hooks` lists the three variants you considered.
- `VO:` lines are what the person says. Write how people talk: short sentences, one idea per line, no stage directions.
- `SHOT:` lines become the shot list the person captures in Unity. Make them concrete: what is on screen, what moves, from which angle.
- `TEXT:` lines are ideas for on-screen text. For now only the hook is shown as text; captions come from the voice.

## Language

Write in the project's language (`project_status` → `project.language`): `en`, `es`, `zh-Hant` (Traditional Chinese) or `zh-Hans` (Simplified). Use that script throughout for Chinese. Write natural spoken language, not a translation of an English draft. `script_check` counts characters for Chinese (about 4.5 a second, hooks up to 20) and words otherwise.

## Craft for shorts

- Promise the payoff in the first 2 seconds and deliver it by the end. No "hey guys", no intro.
- One visual change every 2–4 seconds, so every beat needs a shot.
- Show the before/after or the failure; don't describe it.
- End on the payoff or a one-line call to action, not a summary.

## Finish

1. Run the `avoid-ai-writing` skill (rewrite mode, `casual` voice) on the `VO:` lines only; frontmatter, `SHOT:` and `TEXT:` lines are protected. Keep the brand's voice and every sourced fact as they are. Then `doc_write` the script.
2. `script_check`. Fix every FAIL. Fix the warnings too, unless you have a reason; give it in the advance note.
3. `recording_sheet`. This makes `recording.md` and the teleprompter `recording.html` for the person.
4. `ab_create` with topic `hook`: your two strongest hooks as options A and B (value = the hook text). The person picks at the gate, and the picked hook becomes the title text when the video is assembled.
5. `project_advance`. By default the Script gate pauses here for the person. Tell them the script, the recording sheet and the hook A/B are ready (`studio ab pick <id> 1 A --reason "..."`).

## Script options (when asked for options or a script finder)

When the person asks for options, or pastes the "3 script options" prompt, do not write `script.md`. Instead:

1. Read the brief or idea, `niche_get`, and `script_feedback` (what they picked before, and whether they edited it). Lean toward what they picked.
2. `lib_search` for the style group (`kind: style`) and hooks to use. Pass the style asset id as `style`.
3. Write 3 really different versions: a different hook, angle or pacing each, not rewordings. Each one is a whole script.md in the format above. Put `NEW` in any SHOT line the person would have to film, so they can see the filming cost at a glance. Keep to the format's length.
4. `script_options_set` with a 3 to 6 word `title` and a one-line `pitch` per option. `script_check` runs on each automatically and shows on the cards.
5. Stop. The person compares the cards in the Script tab and picks (or edits first). Picking writes `script.md`. Then carry on from "Finish" above.
