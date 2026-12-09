# Preview rail

Open `/tests/fixtures/preview-rail.html` on the desktop Vite server
(`bin/pnpm exec vite`). Filters are in the URL too, such as `?show=Plugins&theme=dark`.

Each case draws today's real message row next to a prototype rail. The rail puts
a message's attachments, then its link cards, in one `ScrollRow`. It is large
when every item is a photo or video and small otherwise, and decides that from
what the message names, so it never changes size after the first frame. Photos
and videos open a stand-in for Media Review with every media item in the
message.

The rail is a prototype in this fixture, not product code. It reuses the
product's file card, voice note, audio player, link card and hiding rule.
Plugin cards are fictional, one for each sizing behavior real attachment and
link-preview plugins show: fixed, loads then grows, taller than the rail, wraps
the file card and expands, wider than a link card, and claims a link but draws
nothing.

**Plugin slots** compares ways to fit plugin cards. *declared*: a registration
may set `size: "large"`, and a rail holding it is large from the first frame.
*animate*: a card that overflows grows the rail to large once. *fixed*: cards
clip and offer Show more. *grow*: no limit, as today. **Replay loading** loads
the growing card again. Playing a video inline grows a small rail to large. The
composer always uses the small rail.

**Outside the rail** shows what stays out of it: message accessories, which sit
with the reactions and the thread summary below the rail; plugins that draw the
whole message in place of the bubble, whose unclaimed attachments still go to
the rail; and link chips drawn inside the text.

Check types with:

```sh
bin/pnpm exec tsc --project tests/fixtures/preview-rail/tsconfig.json --noEmit
```
