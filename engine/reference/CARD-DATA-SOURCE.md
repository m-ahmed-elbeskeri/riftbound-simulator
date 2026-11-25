# Card Data Provenance

`riftbound-cards-full.json` — 1180 cards across 5 sets (Origins, Unleashed,
Spiritforged, Vendetta, Proving Grounds), covering all card types: unit,
spell, gear, battlefield, legend, rune, plus a couple of token cards.

## Source

Fetched via the open-source fetcher at
https://github.com/vikkumar2021/RiftboundCardDatabase (`fetch_cards.py --full`),
run locally on 2026-08-08.

That script hits `https://riftbound.leagueoflegends.com/_next/data/{BUILD_ID}/en-us/card-gallery.json`
— the public data payload behind the official Riftbound card gallery
website. It requires no API key or authentication; it is not the gated
Riot Developer API. This keeps the project off any Riot API key per the
project's data-sourcing constraint (Riot's developer terms prohibit
gameplay-simulation use of the official API).

## Radiance (added 2026-10-13)

The file now holds 1408 printings across 6 sets: the 1180 above, 219 Radiance
(RAD) printings and nine Vendetta alternate arts added since August. Radiance
is 167 new cards, six rune reprints and
new art for five older cards (Aphelios, Exalted; Ezreal, Dashing; Kayn,
Unleashed; Sett, Kingpin; Yone, Blademaster).

Built by `runs/card-todo/radiance/build-radiance.mjs` from two public pages,
neither of them the Riot Developer API. Card RAD-044, Hunting Blind, was in
neither source when the set was built; it was added on 2026-10-29 from the
gallery (now at playriftbound.com/en-us/card-gallery/), its type corrected to
gear as for the others:

- **Wording and numbers: the official card gallery**, read from the card list
  embedded in https://riftbound.leagueoflegends.com/en-us/card-gallery/ (the
  `_next/data` endpoint the August fetch used timed out). Its records now split
  a champion's name into `name` and `subtitle`; the Radiance records here are
  written with the two joined ("Ekko, Revolutionary"), as the older ones are.
- **Type, domain and tags: piltoverarchive.com** (`/api/external/v1/cards?sets=RAD`,
  the list its own card browser loads; trimmed copy in
  `radiance-piltoverarchive.json`). The gallery's type, domain and tag fields
  are wrong or empty on about sixty Radiance cards (An Offer You Can't Refuse
  is marked gear, Amateur Demolitionist Chaos). piltoverarchive agrees with the
  set's number blocks (Fury 1-23, Calm 24-46, Mind 47-69, Body 70-92, Chaos
  93-115, Order 116-138) on all of them, and with each card's text and stats.
  The gallery's "Device" tag on gear is kept; piltoverarchive leaves it out.
  Its wording is hand-typed and has typos, so it is not used for text.
- **Errata:** the four official changes of 2026-10-09 (Elnuk Herd, Last Caress,
  Forbidden Technique, Neeko, Blending In) are applied; the gallery still shows
  the printed wording. See `radiance-rules-update.md`.
- **Slips in the gallery text:** Rousing Display ends in a stray "disa", and
  Runeblade Anvil's kill cost shows a Chaos rune where the printed card (the
  gallery's own card image, RAD-012) has the Fury rune. Both are corrected.

`radiance-overrides.json` lists every field that does not come from the
gallery: the card, the field, the gallery's value, the value used and why.
Three older cards were refreshed to the gallery's current wording at the same
time: Chem-Baroness (capitalisation only), Gemhand Hunter (a stray word
removed) and Unforgiven ("to or from your base", was "its base").

Rules for the set: `riftbound-core-rules-2026-10-09.md` (the Radiance Core
Rules) and `radiance-rules-update.md` (official rulings and errata).

## Older-set errata (applied 2026-10-15)

The gallery shows printed wording, not errata, so the file disagreed with the
official errata for Origins, Spiritforged, Unleashed and Vendetta. Every card
in `errata.md` (55) now carries its erratad wording, in every printing, in both
`text.richText.body` (gallery markup and `:rb_...:` symbols kept, reminder text
kept) and `cardImage.accessibilityText`. Only those two fields changed.

- 45 cards (59 printings) were rewritten. Unforgiven's OGN-259 is back to "to
  or from its base" (the August refresh above had taken the printed "your
  base"); Sona, Harmonious (OGN-073), Void Burrower (SFD-187) and Yone,
  Blademaster (the three SFD printings) now match their later printings.
- 10 cards already showed the erratad wording in the gallery and were left as
  they were: Baited Hook, Blind Fury, Convergent Mutation, Dune Drake, Kinkou
  Monk, Ravenborn Tome, The Dreaming Tree, Falling Star, Icathian Rain and
  Reinforce.
- 2026-10-31: the eight cards of the Unleashed Errata Updates post (2026-04-03),
  missing until then, carry their wording too. Patched Porobot is typed `unit` in
  the gallery and here; the code adds `alsoType: "gear"` from the Vendetta FAQ.
- Re-fetching from the gallery (or re-running the Radiance build's "older cards
  refreshed" step) brings the printed wording back. Apply `errata.md` again
  afterwards: it wins over the gallery.

## Notes for later parsing

- Rules text per card lives at `text.richText.body` as an HTML string
  (e.g. `<p>[Reaction] (Play any time...)<br />Counter a spell...</p>`),
  with keyword reminder text inline in `[Brackets] (parenthetical
  reminder)` form.
- `cardImage.accessibilityText` duplicates the same rules text as plain
  text (useful if HTML stripping is annoying later).
- Card type lives at `cardType.type[0].id` (`unit`, `spell`, `gear`,
  `battlefield`, `legend`, `rune`).
- **Supertype lives at `cardType.superType[*].id`** — a *sibling* of `type`,
  easy to miss. Values: `champion` (303), `signature` (51), `basic` (18 runes),
  `token` (14). R133.7's two real supertypes are the first pair, and they are
  what R103.2.a.2 and R103.2.d turn on: Tibbers is `signature`, Jinx, Rebel is
  `champion`. The engine models those two; `basic` and `token` are already
  expressed by `type` and `isToken`.
- Tags live at `tags.tags` — not `tags.value`, which is the shape the sibling
  `rarity`, `set` and `domain` fields use.
- Not affiliated with or endorsed by Riot Games. Card data, names, and
  images are Riot's property. The data is kept here as the reference the
  engine is checked against, in a free, non-commercial fan project under
  Riot's "Legal Jibber Jabber" policy (the notice is in the README); no card
  image is stored in the repository.
