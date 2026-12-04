# Library

Shared by every brand, account and agent. Each media file has a YAML sidecar next to it
(`track.mp3` + `track.mp3.meta.yaml`) holding tags, mood, licence and measured facts.
The sidecars are the source of truth; `studio lib reindex` rebuilds the search index from them.

Media files are git-ignored (see `.gitignore`); sidecars and Remotion components are versioned.

Add files:

    npm run studio -- lib add "D:\Music\Flow exports" --tag synthwave --license ok --license-type generated-by-owner --source google-flow --proof "Google Flow, prompt in file name"

Every asset needs a licence record before agents may use it in published content
(`--publishable` in search filters to `ok` and `attribution`).
