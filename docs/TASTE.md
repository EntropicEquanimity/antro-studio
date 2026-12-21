# Taste (S3)

A preview has to pass the hard checks, then the judge, before it reaches you. This page covers what the judge sees, how it decides, and how it learns from you.

## Rubric

`library/rubrics/EMG-short.yaml` and `BLS-short.yaml`: 9 criteria, each with a weight and a written description of a 1, a 3 and a 5. Edit them like any file, and bump `version` when you change one. Agents never edit rubrics; they leave proposals in `library/rubrics/proposals/` for you to accept or delete.

| Criterion | Weight | Must reach |
| --- | --- | --- |
| hook (first 2 s) | 3 | 3 |
| payoff | 2.5 | 3 |
| promise, pacing | 2 each | |
| visual, audio | 1.5 each | |
| brand fit (A) / accuracy (B, must reach 3, weight 1.5) | 1 | |
| originality | 1 | |
| call to action | 0.5 | |

A video passes at a weighted 3.6 out of 5, with every must-pass criterion met and the hard checks passing. `studio taste rubric A` prints the current one.

## The judge

- `studio review pack <id>` (MCP `review_pack`) turns the preview into what Claude can read: a frame just after every cut and every 1.5 s (each labelled with the clip, title and words on screen), a contact sheet, a waveform, the RMS level every 0.5 s with quiet stretches marked, the timed transcript, the timeline, the script, and the rubric. It also adds the 3 closest references **that you have rated** (`studio ref verdict`), your recent A/B picks and the brand's lessons file.
- The **studio-judge** subagent (`.claude/agents/studio-judge.md`) is a fresh agent that never made the edit. It looks at every frame, scores each criterion with timed evidence, compares the video with the references, and submits fixes and a verdict.
- The studio checks the review: a `pass` that misses the pass mark, a must-pass minimum or a hard check becomes `revise`.
- **revise** sends the project back to the stage the fixes name (usually Assemble), with the fixes as notes. The editor applies them, re-renders, and the judge looks again.
- After **3 rounds** (`maxReviseRounds`) it stops and asks you. A pass moves on to the Review gate, which pauses for you.
- `studio review show <id> --all` shows every round's scores, evidence and fixes. Each one is saved in `projects/<id>/review/` and the latest in `review.json`.

### External previews

If a video was edited outside the studio (for example in Remotion), run `studio preview adopt <id> --file <mp4> [--script <file>]` (MCP `render_adopt`). It copies the MP4 to `renders/preview.mp4`, runs the output hard checks (skipping timeline checks), and moves a project at Preview on to Review if the checks pass. Pass `--script` (`scriptFile` in MCP) when the spoken words differ from `script.md`; the judge reads that file instead, and the review pack samples frames every 1.5 s with no timeline section.

### The video judge (Gemini through Antigravity)

`studio review watch <id>` (or "Ask the video judge to watch it" on the video page) builds the same review pack, then has Gemini watch and hear the real preview through the Antigravity CLI (`agy`). Its review goes through the same checks as any other (scores, must-pass, hard checks, rounds), so the verdict rules don't change. If `agy` is missing, signed out, too slow or answers badly, nothing changes and the stills judge above can still review the video. Settings in `studio.yaml`: `videoJudge: { enabled, bin, model, timeoutMinutes }` (defaults: on, `agy`, `gemini-4-neon-high`, 10 minutes).

## How it learns from you

- **A/B picks**: for the hook (and later music and thumbnails), the agent offers options. `studio ab list <id>`, then `studio ab pick <id> 1 B --reason "shows the result"`. A picked hook becomes the title text. Every pick is logged in `library/lessons/picks.jsonl` and shown to the judge.
- **Agreement**: when you approve or send back a project the judge reviewed, the studio logs whether you agreed (`library/lessons/agreement.jsonl`). `studio taste stats` shows the rate per brand. If the judge agreed less than 70% of the time over your last 10 decisions, it flags the rubric for review.
- **Lessons**: the `studio-lessons` skill reads your hand edits (from each project's `history/`), your picks and the disagreements. It writes `library/lessons/<brand>.md`, which the judge reads every time, and proposes rubric changes when the lessons show the rubric is wrong.

## Calibrating in the web UI

The **Taste** page shows how often the judge agreed with you, lets you change the pass mark, weights, must-reach scores and wording of each rubric (each save makes a new version and keeps the old file in `library/rubrics/history/`), lists the changes agents suggested with a button to remove each one, and shows your recent A/B picks.

## Not yet

- Antro's vetoes, retention and views feed in at S4.
- A/B picks for music and thumbnails.
