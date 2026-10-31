# Radiance Rules FAQ and Clarifications (official, 2026-10-26): digest

Source: https://playriftbound.com/en-us/news/organizedplay/radiance-rules-faq-and-clarifications/

A digest in our own words, not a copy of the article: read the source for Riot's
wording. The FAQ says it takes precedence over the Core Rules where they differ,
until a new Core Rules document ships. Rule numbers are the ones the FAQ cites.
Tests: `engine/tests/faq-radiance.test.ts`, numbered as here.

| # | Ruling | Rules | Engine before |
|---|---|---|---|
| 1 | Neeko played through Kharox from an opponent's trash: the player adds a legend they chose for their own deck, never its owner's. With no Neeko in their own deck, nothing is added. | | **Changed.** It read the owner's choices. |
| 2 | Mobilize or Catalyst of Aeons with Seraphic Wyvern: "couldn't channel" reads the spell's own count, not Wyvern's extra rune. One rune left for Mobilize, or two for Catalyst: no draw. | 359.3.e.14.c | Right. |
| 3 | Meticulous Restorationist's alternate cost replaces its base cost, and Iron Revenant's Power can pay it. | 356.1.a | Right. |
| 4 | Atakhan: Energy and Power are paid before the kill, so the killed unit cannot be banished to Iron Revenant to fund them. | 357.1, 357.2 | Right. |
| 5 | Runeblade Anvil: the permission ends as your next Ending Phase begins. Killed on an opponent's turn, it lasts until yours; killed on your turn, it is gone at that turn's; killed during your Ending Phase, it lasts until the next one. | | Right. |
| 6 | Hunters' Circle's reduction applies to Baron Nashor played there with no Pit: the cost is settled before he enters at the Pit. | 355.2 | Right. |
| 7 | Riven, the Exile: "battlefields you control" reads where he was played, so Baron Nashor enters ready at the Pit. | 355.2 | **Changed.** It read the Pit. |
| 8 | Riven, Broken Blade spends her buff as the ability resolves: "choose one" is the first part of the effect, so the spend is not the base cost. | 383.3.b | **Changed.** It was paid at finalization, and arms with no buff were not offered. |
| 9 | A Standard Move: exhaust triggers go on the chain before move triggers. | 203 | **Changed.** Triggers now follow event order in general. |
| 10 | A Standard Move whose cost (Gravity Field) cannot be paid is not performed, and the unit is not exhausted. | | Right. |
| 11 | Charm and Gravity Field: Charm's caster is the mover. Your own Gravity Field costs nobody; an opponent's costs you. | 412.2 | Right. |
| 12 | Angler Wyrm tells the opponent to move, so they pay Gravity Field's cost or the unit stays. | 412.2, 204.4 | Right. |
| 13 | Angler Wyrm and Hunker Down: the opponent must move a unit that can move; with none, the instruction is negated. | | Right. |
| 14 | Possession on Ekko, Revolutionary: you may activate him, and you control him when he comes back. | 378, 191.2 | **Changed.** He went to his owner. |

The article also says nothing about bans or errata. No text in it was addressed to
an agent.
