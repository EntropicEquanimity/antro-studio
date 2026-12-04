---
name: studio-lessons
description: Turn the person's taste signals (hand edits, A/B picks, judge disagreements) into the antro-studio lessons file for a brand, and propose rubric changes. Use when asked to update lessons, after several reviews, or when taste_stats flags a brand.
---

# Lessons (spec 5.1 layer 5)

1. `taste_signals` for the brand. Read every hand edit: open the `before` and `after` files and work out what the person changed and why. Read the A/B picks and their reasons, and the disagreements (the judge said pass and the person sent it back, or the reverse).
2. Rewrite `library/lessons/<brand>.md` with `lessons_write`. Keep it short:
   - At most 15 rules, each one line, specific and testable. Good: "Hooks name the game mechanic; no generic 'this changed everything'." Bad: "Make better hooks."
   - Under each rule, give the evidence: which project, edit or pick it came from.
   - Keep rules that still hold. Drop ones newer signals contradict.
3. If a lesson shows the rubric itself is wrong (a weight, an anchor, a missing criterion), use `rubric_propose` to leave the change and its evidence for the person. Never edit a rubric file.
4. `taste_stats`: if a brand is flagged (the judge agreed with the person under 70% of the time over the last 10), say so and propose the rubric change that would have fixed the disagreements.

The judge reads the lessons file in every review pack, so the lessons shape the next review.
