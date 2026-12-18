# taste-report

Measures how well the AI judge matches the person's taste, from a studio home's existing taste signals. Read-only: it writes no file and changes no studio data.

## What it reads

From the studio home (`--home`, else `STUDIO_HOME`, else the current folder):

- `library/lessons/agreement.jsonl`: every judge-versus-person decision.
- `library/lessons/lessons-updates.jsonl`: when each brand's lessons were rewritten (written by `writeLessons`). For older history it also asks `git log` for the commit times of `library/lessons/<brand>.md`, and as a last resort uses that file's modified time (then only the latest update is known, and the report says so).
- `library/lessons/picks.jsonl`, `scripts.jsonl`, `ideas.jsonl`: A/B picks, script signals, idea verdicts (counts only).
- `projects/<id>/project.json`, `review/NN.json`, `history/`: to classify each disagreement. Missing files are skipped.

## What it prints

Aggregate numbers only: coverage, agreement per brand with a Wilson 95% interval, agreement per month and in rolling windows, agreement before and after each lessons update, the kinds of disagreement (too lenient, too strict, escalated then approved) with the rubric criteria involved, and volumes of the other signals. Fewer than 20 judged reviews prints a plain warning.

It prints no project ids, titles, notes, reasons, scripts, hooks or pick values. Rubric criterion ids (such as `hook`) are printed.

## Run

```
npx tsx tools/taste-report/main.ts [--home <dir>] [--json] [--window <n>]
```

or `npm run taste-report -- --home <dir>`. Markdown is the default; `--json` prints the same report as JSON (rates are 0-1, rounded to 3 places, `null` when there is no data). `--window` sets the rolling window size in decisions (default 10).

Tests run on the fixture home in `test/fixtures/taste-home/`: `npx tsx --test test/taste-report.test.ts`.
