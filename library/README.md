# Library

Shared by every brand, account and agent. Each media file has a YAML sidecar next to it
(`track.mp3` + `track.mp3.meta.yaml`) holding tags, mood, licence and measured facts.
The sidecars are the source of truth; `studio lib reindex` rebuilds the search index from them.

Media files are git-ignored (see `.gitignore`); sidecars and Remotion components are versioned.

Add files:

    npm run studio -- lib add "D:\Music\Flow exports" --tag synthwave --license ok --license-type generated-by-owner --source google-flow --proof "Google Flow, prompt in file name"

Every asset needs a licence record before agents may use it in published content
(`--publishable` in search filters to `ok` and `attribution`).

## References, hooks and styles

Videos the person likes are broken down into **references** (`library/references/<slug>.meta.yaml`,
with kept stills in `library/references/<slug>/`), grouped into **styles**, with reusable
**hooks** pulled out. These are document assets: the sidecar is the whole asset. Their facets use the fixed
vocabulary in `taxonomy.yaml`.

    npm run studio -- ref list --by style                         # references grouped by style
    npm run studio -- ref list --where hook.type=anticipation --where fit=brand-a,either
    npm run studio -- ref list --kind hook                        # all hooks
    npm run studio -- ref add "D:\Downloads\clip.mp4" --url <link> # measure, keep stills, delete the video
    npm run studio -- ref verdict ref_ps2-interview-skit --rating 5 --why "tight joke structure"
    npm run studio -- ref check                                   # facets outside the vocabulary

Agents follow `.claude/skills/breakdown/SKILL.md`.
