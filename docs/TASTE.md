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

## Offline eval

Measure how often the AI judge agrees with you on a fixed set of short clips without creating projects or publishing anything.

- **Why blind**: you label each clip without seeing any judge score or verdict, and the **studio-eval-judge** subagent (`.claude/agents/studio-eval-judge.md`) judges each review pack without access to `labels.jsonl`. Neither side can anchor on the other.
- **Commands**:
  - `studio eval add <file|url> --brand <B> [--source own|public] [--note "..."]` — copy an `.mp4` (or download a supported URL) into the eval set.
  - `studio eval variant <item> --kind cut-hook|quiet|frozen|placeholder` — generate a deliberately flawed copy (`cut-hook` drops the first 3 s, `quiet` drops audio −25 dB, `frozen` freezes a frame over the middle 40%, `placeholder` puts a grey `FOOTAGE NEEDED` card over the middle 30%).
  - `studio eval list` — list items with booleans only (`pack`, `label`, `judge`; no verdicts).
  - `studio eval pack <item|--all>` — build review packs (no timeline; uses the brand rubric, references, picks, lessons, and non-blocking output checks).
  - `studio eval label <item> pass|send-back [--reason "..."]` — record your verdict from the CLI (person only), or use the **Eval** page (`#/eval`) in the web UI to watch clips in a shuffled blind queue that asks "Would you publish this today, as it is?" with **Yes, publish it**, **No, send it back**, Skip and Undo last. (The first version said "Pass", which reads as "I'll pass on it"; labels from it were set aside.)
  - `studio eval status` — show counts only (total, packed, labelled, judged, unmatched).
- **Where data lives**: `<studio home>/library/eval/` (`items/<id>/clip.mp4`, `item.json`, `pack/`, `labels.jsonl`, `judge.jsonl`). It is git-ignored (`/library/eval/`) and stays local only because it holds other creators' clips and your taste labels.
- **Report**: `npm run taste-report` (`tools/taste-report`) loads `library/eval/` and prints an **Offline eval (blind)** section right after **Agreement**, with agreement rate, 95% Wilson interval, Cohen's kappa, the 2×2 breakdown (both pass, both send back, too lenient, too strict) overall, per brand, per source, and by rubric version, plus unmatched counts.

## Not yet

- Antro's vetoes, retention and views feed in at S4.
- A/B picks for music and thumbnails.
