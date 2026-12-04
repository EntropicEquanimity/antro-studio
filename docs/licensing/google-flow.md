# Google Flow Music: licence notes

Checked 2026-12-04 (spec Q3). Re-check before monetizing at scale; these pages change.

## What the official pages say

- **Ownership.** Flow Music's FAQ on its [pricing page](https://www.flowmusic.app/pricing): use of songs you create, download or publish "is subject to the Google Terms of Service and the Generative AI Prohibited Use Policy", and "Google doesn't claim ownership of original content you create, and you are responsible for ensuring your inputs and use of generated outputs comply with applicable laws and third-party rights."
- **Commercial use.** No Google or Flow Music page we read lists commercial use for any plan (Free $0, Starter, Plus, Member). The plans list "Downloads" and "Publishing" without defining what publishing permits. A secondary blog ([Jack Righteous, Nov 2026](https://jackrighteous.com/blogs/music-creation-process-guide/google-flow-music-rights-commercial-use-2026)) says paid plans include commercial-use rights; we could not confirm that on Google's pages.
- **Disclosure.** The [Google Terms of Service](https://policies.google.com/terms) forbid "misleading others into thinking that generative AI content was created by a human". No Flow-specific labelling rule was found.
- **Content ID.** Nothing official on registering Flow tracks with Content ID. Assume they cannot be registered as exclusive.
- **API route.** Lyria through the Gemini API falls under different terms (Gemini API Additional Terms and Google APIs Terms 5(e)); an open forum question about monetized YouTube use has no Google answer. The studio does not use the API route.

## How the studio records Flow tracks

Every Flow track's sidecar gets:

```yaml
license:
  status: ok
  type: generated-by-owner
  source: google-flow
  url: https://www.flowmusic.app/pricing
  proof: "Google Flow Music, <plan>, <date>, prompt: <prompt>"
  notes: Google claims no ownership; no explicit commercial grant found (checked 2026-12-04).
```

**Decided 2026-12-04:** the person chose `status: ok`, so agents may use Flow tracks in published, monetized content. If Google later publishes restrictive terms, switch existing tracks to `restricted` with `studio lib tag <id> --license restricted`.

When a video uses Flow music, the package stage adds an AI-music note to the description so nothing implies a human composer.
