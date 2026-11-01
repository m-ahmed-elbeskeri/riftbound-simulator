# Errata audit (2026-10-31)

Every card in every official errata post on playriftbound.com, compared with its
data in `engine/src/decks/` (abilities, not only text). 67 cards checked: 52
already right, 15 changed or fixed by this audit or a FAQ ruling. A third-party
count says 56 corrected cards; the official posts hold 67 (Origins 31, Spiritforged
16, Unleashed 8, Vendetta 8, Radiance 4). The Unleashed post was missing from
`errata.md`, and the third-party count is low by about that much.

"What changed" is a short description in my words, not Riot's wording. "Survey"
means the reading is written down in `mechanic-survey.md`. "Inline" means a
"do this" reflexive trigger runs as the next step of the same resolution, with no
window to respond (see the survey's older-set errata entry).

## Origins (2025-10-28): 31 cards

| Card | What changed | Code | Test (`engine/tests/`) |
|---|---|---|---|
| Ava Achiever | the free play is not tied to "here" unless it is a unit | already right | `errata-audit`, `mind-ogn` |
| Baited Hook | banish, then play | already right | `order-ogn` |
| Blind Fury | banish, then play | already right | `fury-ogn` |
| Clockwork Keeper | additional cost, then a play trigger | already right | `calm-ogn` |
| Convergent Mutation | "this turn" added | already right | `mind-ogn` |
| Dark Child (printed "Dark Child, Starter") | "up to" 2 runes | already right | `legends`, `neutral-rad` |
| Dazzling Aurora | banish, then play | already right | `body-ogn` |
| Disintegrate | "do this" before the draw | right; "do this" runs inline (survey) | `fury-ogn`, `fury-rad` |
| Dragon's Rage | "Then do this": second unit chosen after the move | right; inline (survey) | `calm-ogn`, `move-destination` |
| Dune Drake | "this turn" added | already right | `body-ogn` |
| Highlander | heal, exhaust, recall | already right | `calm-ogn` |
| Karma, Channeler | "to your Main Deck": runes do not count | already right | `errata-audit`, `card-data-tags` |
| Kinkou Monk | "up to" two | already right | `body-ogn` |
| Nocturne, Horrifying | banish as seen, then may play for [A] | right; a trigger, not a replacement (survey) | `chaos-ogn` |
| Pack of Wonders | "facedown card" | **fixed**: facedown cards could not be chosen | `errata-audit`, `chaos-ogn` |
| Portal Rescue | its owner plays it to their base | already right | `mind-ogn` |
| Promising Future | banish one, then play | already right | `mind-ogn` |
| Ravenborn Tome | "this turn" added | already right | `fixes-b`, `fury-ogn` |
| Salvage | "up to one" gear | already right | `kennen` |
| Sigil of the Storm | "must"; chooses nothing | already right | `neutral` |
| Sona, Harmonious | conditional moved, "up to" 4 | already right | `calm-ven` |
| Targon's Peak | "up to" 2 | already right | `contested-trigger` |
| Teemo, Strategist | defend only; the enemy unit is chosen | **fixed**: the choice was optional, so he could reveal with no target | `teemo`, `unreached` |
| The Boss | pay, exhaust, spend the buff; heal, exhaust, recall | already right | `legends` |
| The Dreaming Tree | "a player", they draw (banned) | already right | `deck`, `neutral` |
| The Syren | "its base" | already right | `errata-audit` |
| Tideturner | a unit you control at another location | already right | `chaos-rad`, `kennen` |
| Unforgiven | "its base" | already right | `calm-ogn` |
| Unlicensed Armory | may pay; heal, exhaust, recall | already right | `fury-ogn` |
| Void Gate | bonus damage to units here | already right | `neutral` |
| Zhonya's Hourglass | "If" for "the next time" | right; keeps a once-each-turn allowance (survey) | `death-replacement`, `faq-vendetta` |

## Spiritforged (2026-01-14): 16 cards

| Card | What changed | Code | Test (`engine/tests/`) |
|---|---|---|---|
| Falling Star | two lines, both chosen up front | already right | `match-fixes`, `unreached` |
| Icathian Rain | six lines, all chosen up front; Deflect per choice | **fixed**: it chose each target as it resolved | `errata-audit`, `multi` |
| Reinforce | banish, then play | already right | `calm-ogn`, `neutral-rad` |
| Arise! | "Then do this", "up to" two | right; inline (survey) | `calm-sfd`, `order-rad` |
| Blood Rush | "this turn" added | already right | `fury-sfd`, `gate-round2-bugs` |
| Deathgrip | target, "If you do", draw regardless | already right | `errata-audit`, `fury-rad` |
| Edge of Night | "(here)" as reminder | already right | `teemo`, `unreached` |
| Janna, Savior | "up to one" enemy unit | already right | `calm-sfd` |
| Jax, Unmatched | Equipment everywhere | already right | `calm-sfd`, `fixes-a` |
| Kato the Arm | "another" friendly unit | already right | `body-sfd` |
| Rek'Sai, Swarm Queen | banish, then play; unit may go here | already right | `champions`, `fixes-b` |
| Rell, Magnetic | "If you do, then do this" | right; inline, and plays nothing if she has left (survey) | `fury-sfd` |
| Tianna Crownguard | "gain" points | already right | `calm-sfd`, `fixes-b` |
| Void Burrower | banish, then play | already right | `gate-round2-bugs`, `legends` |
| Void Rush | banish, then play; draw the rest | already right | `multi` |
| Yone, Blademaster | "that was uncontrolled" | right; **fixed** with Reckoner's Arena (Unleashed FAQ) | `body-sfd`, `faq-older` |

## Unleashed (2026-04-03), never recorded here before: 8 cards

| Card | What changed | Code | Test (`engine/tests/`) |
|---|---|---|---|
| Guards! | "Then do this" before the payment | **text fixed**; behaviour right, inline | `order-sfd` |
| Relentless Pursuit | "up to one" Equipment | **text fixed**; behaviour right | `multi` |
| Death from Below | "do this" before the replay | **text fixed**; behaviour right, inline | `chaos-unl` |
| Bone Skewer | "If they do, then do this" for "When they do" | **text fixed**; behaviour right, inline | `chaos-unl` |
| Deceiver (LeBlanc) | "Then do this" before the copy | **text fixed**; copy target chosen as the trigger finalizes (survey) | `deceiver`, `faq-older` |
| Mirror Image | "Then do this" before the copy | **text fixed**; behaviour right, inline | `match-fixes`, `order-rad` |
| Keeper of Masks | "Then do this" before the copies | **text fixed**; behaviour right, inline | `tokens` |
| Rengar, Trophy Hunter | "can [Ambush]" for "can be played" | **card data fixed**; behaviour and code text were already right | `errata-audit`, `masteryi` |

## Vendetta (2026-07-23): 8 cards

| Card | What changed | Code | Test (`engine/tests/`) |
|---|---|---|---|
| Draven, Vanquisher | cost within instructions (banned) | already right | `champions`, `deck` |
| Emperor's Dais | the return is a cost | already right | `contested-trigger`, `masteryi` |
| Fizz, Trickster | "Then recycle it" | right; **fixed** with Abandon (Vendetta FAQ) | `faq-vendetta`, `kennen` |
| Diana, Lunari | pay as a cost | already right | `match-fixes`, `unreached` |
| Stalking Wolf | [Ambush] to its battlefield | already right | `errata-audit`, `order-unl` |
| Astral Heron | "the next card you play this turn" | **fixed**: it also fired on a later card when she arrived second | `errata-audit`, `fixes-b` |
| Gangplank, Naval | +3 "this turn" | right; **fixed** with Moonfall and Switcheroo (Vendetta FAQ) | `body-ven`, `chaos-rad` |
| Resonating Strike | reminder text only: punctuation-level, no behaviour | already right | `calm-ven` |

## Radiance (2026-10-09): 4 cards

| Card | What changed | Code | Test (`engine/tests/`) |
|---|---|---|---|
| Elnuk Herd | "a friendly unit" (may be itself) | already right | `body-rad` |
| Last Caress | punctuation only: no behaviour | already right | `multi-rad` |
| Forbidden Technique | "Then banish this": punctuation-level | already right | `fury-rad` |
| Neeko, Blending In | "up to" 3 legends | already right | `faq-radiance`, `neutral-rad` |
