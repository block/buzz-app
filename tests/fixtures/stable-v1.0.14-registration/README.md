# Stable v1.0.14 registration snapshot

`registration.ts` is a byte-identical copy of `src/bundled/builderlab/agents/registration.ts` at tag `v1.0.14` (commit `0920b7b29addbaefa1a961c2d3220c69a4dd80e1`). Do not edit it.

Tests import it to check that data written by the current build can still be replayed and cleared by the shipped Stable build, as the Beta → Stable rule in `AGENTS.md` requires. Replace it with the next Stable tag's copy when Stable ships a newer registration reader.

Check the copy with:

```sh
git diff --no-index <(git show v1.0.14:src/bundled/builderlab/agents/registration.ts) tests/fixtures/stable-v1.0.14-registration/registration.ts
```
