/**
 * The abilities `unreached.test.ts` exercises by building the board each one
 * names, rather than waiting for a random playthrough to assemble it.
 *
 * `coverage.test.ts` reads this to complete its account: the soak measures
 * what random play reaches, this covers what it cannot, and between them
 * nothing authored should go unexercised. Both ends are checked — the test
 * file asserts this list matches what it actually fired, and the soak asserts
 * the two together leave nothing out — so it cannot drift into a list of good
 * intentions.
 */
export const TARGETED: readonly string[] = [
  "Akali, Silent#1",
  "Alpha Strike#0",
  "Charm#0",
  "Astral Heron#0",
  "Diana, Lunari#0",
  "Edge of Night#1",
  "Ember Monk#0",
  "Ezreal, Prodigy#0",
  "Falling Star#0",
  "Ferrous Forerunner#0",
  "Grove of the God-Willow#0",
  "First Mate#0",
  "Fizz, Trickster#0",
  "Hard Bargain#0",
  "Hwei, Brooding Painter#0",
  "Jhin, Murderous Artist#0",
  "Kha'Zix, Mutating Horror#0",
  "Kinkou Initiate#0",
  "Lonely Poro#0",
  "Long Sword#0",
  "Vex, Apathetic#0",
  "Mirror Image#0",
  "Moonfall#0",
  "Nidalee, Cat Form#0",
  "Not So Fast#0",
  "Onslaught#0",
  "Perfect Execution#0",
  "Pyke, Dockside Butcher#1",
  "Rebuke#0",
  "Rogue Assassin#1",
  "Sprite Mother#0",
  "Stellacorn Herder#0",
  "Thousand-Tailed Watcher#0",
  "Thwonk!#0",
  "Vilemaw#1",
  "Existential Dread#0",
  "Kennen, Storm of Shuriken#0",
  "Kennen, Storm of Shuriken#1",
  "Shadows of the Past#0",
  "Tail-Cloaked Matriarch#1",
  "The Harrowing#0",
  "Teemo, Strategist#0",
  "Temporal Breach#0",
  "Brittle Steel#0",
  "Kai'Sa, Survivor#0",
  "Star-Crossed#0",
  "Grim Apothecary#0",
  "Evelynn, Entrancing#0",
  // Reached by the soak until the November 2026 bans changed the Akali and
  // Master Yi lists (Disarming Rake joined Yi's from its sideboard).
  "Akali, Deadly Weapon#1",
  "Disarming Rake#0",
];
