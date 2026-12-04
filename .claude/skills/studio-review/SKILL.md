---
name: studio-review
description: Run the antro-studio Review stage (stage 8). Build the review pack, have the studio-judge subagent score the preview, and handle the verdict through up to 3 revise rounds. Use when a project is at the review stage.
---

# Review (stage 8)

The judge must be a **separate agent with fresh context**. Never score a video you assembled yourself.

1. `review_pack` for the project. It writes `review/pack/pack.md` plus frames, a contact sheet and a waveform from the latest preview.
2. Start the **studio-judge** subagent (the Task/Agent tool, `subagent_type: studio-judge`) with: "Judge project `<id>`. The review pack is at `<pack.md path>`." Wait for it. It calls `review_submit` itself.
3. Read its result (`review_get`, or `project_status`) and act on the verdict:
   - **pass**: Review is done. With the default gate, the project now waits for the person. Tell them the preview is ready, with the judge's score and summary.
   - **revise**: the project is back at the stage the fixes named, and the fixes are in `notes`. For `assemble`, follow `studio-assemble`: apply every priority 1 fix (`timeline_get`/`timeline_put`, or `assemble` with different options), advance, render the preview, then come back here for the next round. For `script` or `record`, the person has to act, so tell them what and why.
   - **ask_person**: the judge used up its rounds (3 by default), or the call needs the person. Tell them the open question in one or two lines.
4. Never argue with the verdict by re-running the judge until you get a pass. A new round only comes after real changes.

The studio enforces the rubric: a `pass` below the pass mark, below a must-pass minimum, or with a failing hard check becomes `revise`. After the last round it becomes `ask_person`.

When the person approves or sends back after a judged review, the studio logs whether they agreed with the judge (`studio taste stats`).
