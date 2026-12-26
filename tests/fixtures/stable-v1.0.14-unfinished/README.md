# Stable v1.0.14 unfinished-setup snapshot

`unfinished.ts` copies Stable's unfinished-setup reader and writer from `src/features/agents/store.ts` at tag `v1.0.14` (commit `0920b7b29addbaefa1a961c2d3220c69a4dd80e1`): line 198 (`PUBKEY`) and lines 692–750 (`Unfinished` through `writeUnfinished`), plus an import of the current `AgentStore` type, which is unchanged from that tag. Do not edit the copied lines.

Tests use it to rewrite the unfinished list as Stable does, which drops fields Stable doesn't know, as the Beta → Stable rule in `AGENTS.md` requires. Replace it with the next Stable tag's copy when Stable ships a newer reader.

Check the copy with:

```sh
diff <(git show v1.0.14:src/features/agents/store.ts | sed -n '198p;692,750p') <(sed -n '3p;5,$p' tests/fixtures/stable-v1.0.14-unfinished/unfinished.ts)
```
