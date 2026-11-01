# Older FAQs against the engine (2026-10-31)

Each FAQ says a later Core Rules document replaces it where they differ, so a
ruling here counts only if the Radiance Core Rules (2026-10-09) did not change it.
Tests: `engine/tests/faq-vendetta.test.ts`, `engine/tests/faq-older.test.ts`.

## Vendetta Rules FAQ (2026-08-14): every question read

| Item | Ruling, in brief | Result |
|---|---|---|
| V1 | Abandon on a Flow or "then recycle it" spell: banished or recycled, not returned | **Fixed** |
| V2 | Iascylla: the battlefield she held. Azir, Sovereign: where he stands now | **Fixed** |
| V3 | Moonfall with Mel: chosen unit -3, others -2 | **Fixed** |
| V4 | Stupefy with Mel: -2, minimum 1 kept | Right |
| V5 | Abandon against Mel: only the Predict happens | Right |
| V6 | Rebuttal against Mel: control still changes; not paying does not counter | Right |
| V7 | Rebuttal's new choices | Replaced by the Radiance rule update; the engine still asks for the first choice only (open) |
| V8 | Shady Spectacles does not copy Empowered | Right |
| V9 | Svellsongur and Spectacles do not see their own attach | **Fixed** |
| V10 | A copied ability is a new instance on re-attach | Not tested |
| V11 | Ki Barrier and Lotus Trap order | Existing tests in `fixes-b`; shallow check only |
| V12, V19 | Patched Porobot is a unit and a gear (R178) | **Fixed**: new `alsoType` |
| V13 | Crumbling Sands reads "played" as finalized | Right |
| V14 | Fallen Feline's naming | Existing test; naming rules for tags not modelled |
| V15, V16 | Kayle loses one status; can activate at three | V16 **fixed** |
| V17 | Akali, Silent moved out of combat is mistargeted | Right |
| V18 | Ravenbloom Student sees a stolen spell resolve; countered spells do not trigger | **Fixed**: R420.4.a |
| V20 | Switcheroo on Gangplank: 2 to 6, 6 to 9 | **Fixed** |
| V21, V22 | Gangplank: no +3 without a real stun or -[M] | Right |
| V23 | Akali, Deadly Weapon's noted battlefield | Right |
| V24 | Heimerdinger has a dependent ability, gated by his own status | Right |
| V25 | Astral Heron's discount | Right, see `errata-audit.md` |
| V26 | Temporal Breach with Dragon Roost: choose either location | **Not built**: an effect's play is not offered Roost's cost (survey) |
| V27 | Perched Grimwyrm: "can't" beats Dragon Roost | Right |
| V28 | Profiteer on your own legend | Existing test |
| V29 | Dragon Form and Stupefy: no moment at 5 | Right |
| V30 | Temporal Breach on a stolen unit in a base: stays banished | **Fixed** |
| V31 | Renekton: "becomes" needs under 10 first | Right |
| V32 | Heisho: one target there waives all Deflect | **Fixed** |
| V33 | Imperial Decree's kill counts for Immortal Phoenix | Right |
| V34 | Negated is not ignored; four Hidden Blade examples | Smite example **fixed**, rest right |

## Unleashed Rules FAQ (2026-04-29): sampled

Fixed: "play" in a trigger means resolve (R420.4.a, also V18). R128.6: Rift Herald's
play can be declined. Reckoner's Arena does not fire Yone's "uncontrolled" conquer.

Right, tested: Turn to Dust on an attached Equipment, Singularity countered then
Jhin, Deceiver with Zilean.

Known to disagree, already written down as deviations and not changed: Elder Dragon
and Alpha Strike choose as they resolve, so Flash and Repulse answer them differently
from the FAQ's examples (survey).

Not re-checked: Brush and Aspirant's Climb (banned), Atakhan with Rek'Sai, the HOT FEPR
explanation.

## Spiritforged FAQ (2026-01-14): sampled

Fixed: Icathian Rain and per-choice Deflect (see `errata-audit.md`). Its Svellsongur and
Aphelios answer is reversed by the Vendetta FAQ.

Right, tested: Pickpocket and Gold, Rumble and a Mech token, Temporal Portal with Find
Your Center.

Not re-checked here: Forgotten Monument, Draven, Audacious, Ezreal, Prodigy, Hostile
Takeover's showdown, Weaponmaster being optional. Each has older tests of its own.

## Origins FAQ (2025-10-16): not covered

The page carries a notice that it may no longer reflect the rules, and it renders only
its questions: the answers are not in the page text, so they could not be read.
