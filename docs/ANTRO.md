# The antro link (S4)

The studio hands finished videos to **antro**, the publishing app on the same PC, as drafts.
From there antro's own release rules decide what happens. The studio, its agents and antro's
agents can never approve, confirm or veto. Only you, or a rule you set in antro, release
anything.

## One-time setup

1. In antro, open **Agents** and create a token named `studio`. It's shown once.
2. Save it in the studio: `studio antro token <token>`. It's stored in your Windows user
   profile, not in the studio folder. The `ANTRO_TOKEN` environment variable also works.
3. Check it: `studio antro status`. You should see each studio brand and the antro accounts it
   hands off to.
   - The studio matches its brands to antro brands by name: `EMG` matches an antro brand called
     "EMG" or "Brand EMG".
   - If the names differ, set `brands.EMG.antro: <antro brand name>` in `studio.local.yaml`.
   - To hand off to only some accounts, set `brands.EMG.accounts: [youtube:entromakethgameth, ...]`.
   - If antro isn't on `http://127.0.0.1:7373`, set `antro.url`.

## What happens

1. **Package (stage 9).** The agent writes `package.md` with the title, description, tags,
   optional thumbnail, and optional per-platform captions. It renders the final version, which
   must pass the hard checks. `studio handoff <project> --dry-run` (or the agents' `handoff`
   with `dry_run`) shows exactly what each account gets and checks it:
   - YouTube titles 100 characters, descriptions 5000.
   - Instagram captions 2200 characters and 5 hashtags at most.
   - X 280 characters, TikTok 4000.
   - When the edit uses a Google Flow track, the studio adds "Music: AI-generated with Google
     Flow." to the description and captions (`antro.aiMusicNote`).
2. **Hand off (stage 10).** `studio handoff <project>` (or the agent) creates one content item
   in antro: the final render, the thumbnail, and `source_ref: studio:<project id>`. It has one
   post for every account of the brand that takes the format, and the release time is left to
   antro's default. Then it submits the posts:
   - **EMG ("Ask me"):** the posts wait in antro for you to approve. You also approved the
     edit at the studio's Review gate. That double check is on purpose for now, while the judge
     learns your taste.
   - **BLS ("Auto unless I veto"):** the posts get antro's veto window (12 h) and then go
     out by themselves unless you veto.
   - An account set to "Agents off" in antro is skipped and reported. You release it by hand.
3. **Sync.** Every 30 minutes (`antro.syncMinutes`), and whenever an agent or `studio antro sync`
   asks, the studio reads its posts back from antro:
   - **Published** (or logged by hand): the link is saved and the project is done.
   - **Vetoed:** the project goes back to **Review** with your note, for example "Vetoed in
     antro (x @EntropyMakes): too clickbaity". The veto also counts against the judge's
     agreement score.
   - **You changed a title or caption in antro:** the studio saves it into `package.md` as your
     version. That's the same signal as editing a script, and the lessons learn from it.
   - **Failed:** antro's error is shown in the project.

Handing off again, for example after fixing a vetoed video, updates the same antro item. It
never makes a second one. Posts you already approved stay exactly as you approved them.

## For developers

- The studio talks to antro only through `src/antro/types.ts` (`Antro`). `HttpAntro` implements
  antro's HTTP API (antro docs/SPEC.md §11), and `FakeAntro` implements antro's rules in memory
  for tests.
- `projects/<id>/antro.json` records the content id, each post, and the text that was sent.
- Written against antro's spec before antro's agent API (M6) existed. The first live test runs
  when M6 lands. Two things to confirm then: the response shapes, and how a new render is
  attached to an existing item.
