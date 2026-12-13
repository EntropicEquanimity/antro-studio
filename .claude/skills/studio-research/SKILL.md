---
name: studio-research
description: Write research.md for an antro-studio project (stage 3) so every claim in the script has a source. Use when a project is at the research stage.
---

# Research (stage 3)

Every claim the script makes must be traceable. Write `research.md` with `doc_write`, then call `project_advance`.

- **EMG (devlog):** the sources are the person's commits (`game_activity`, with commit hashes) and their notes in `idea.md`. List the facts the video will state (what changed, numbers, how long it took), each with the commit it comes from. If a fact is unclear, write it as a question for the person. Don't guess.
- **BLS (topics):** run the `video-research` skill. It finds the current debate, each side's case and the spread behind every average, and tags every fact as primary, secondary or disputed. Note a surprising detail the hook could use.

```markdown
# Research: <title>

## Facts
1. <fact> (source: <commit abc1234 | URL>)

## Open questions for the person
- ...
```

A short devlog with a clear source can have a very short research file. Don't pad it.
