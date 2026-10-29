/**
 * Collection cards: neutral (colourless). See runs/card-todo/neutral.json for
 * the card list and runs/card-todo/BRIEF.md for how this file is built.
 *
 * Almost all of these are battlefields. The colourless tokens on the list are
 * already modelled by the engine and are not repeated here:
 *
 * - Recruit (all three printings), Sprite, Gold, Bird and Reflection are
 *   `TokenKind`s in `src/tokens.ts` (R187), made by `createToken`.
 * - Baron Pit and Brush are the battlefield tokens `baronPitCard` and
 *   `brushCard` in `src/tokens.ts` (R187.8, R187.9).
 * - Buff is the `buffed` status on a permanent (R426, R701-705), and the XP
 *   Tracker is the `xp` number on a player (R728-733). Neither is a card the
 *   engine needs to build.
 *
 * R190.6.d — "you" on a battlefield is its controller, and with no controller
 * the instructions that need one are ignored. The battlefields here whose text
 * names no "you" (Frozen Fortress, Obelisk of Power, The Arena's Greatest,
 * Valley of Idols, Ripper's Bay, The Dreaming Tree, and the static ones) work
 * uncontrolled too, which is R190.6.b and R190.6.c; the triggered ones carry
 * `uncontrolled` for that.
 */
import {
  activated,
  buff,
  channel,
  chosenCost,
  costAura,
  createToken,
  detach,
  draw,
  exhaustSelf,
  forEachPlayer,
  gainXP,
  grantKeywordFor,
  ifThen,
  moveUnit,
  passive,
  predict,
  ready,
  restrict,
  restrictionAura,
  scorePoint,
  seq,
  ifYouDo,
} from "../builders.js";
import { FREE } from "../cost.js";
import type { CardInstance, Cost } from "../state.js";

const energy = (amount: number): Cost => ({ energy: amount, power: {}, anyPower: 0 });
const anyPower = (amount: number): Cost => ({ energy: 0, power: {}, anyPower: amount });

/** Every battlefield is a free, keywordless card; only its rules text differs. */
function battlefield(
  id: string,
  name: string,
  text: string,
  abilities: CardInstance["abilities"],
): CardInstance {
  return { id, name, text, type: "battlefield", cost: FREE, keywords: [], abilities };
}

// ---------------------------------------------------------------------------
// Static battlefields: passives over the units here, and board-wide rules.
// ---------------------------------------------------------------------------

export const aspirantsClimb = battlefield(
  "aspirants-climb",
  "Aspirant's Climb",
  "Increase the points needed to win the game by 1.",
  // R194.3.a — "Some … card effects may alter the Victory Score." Read off the
  // battlefield while it is on the board (`victoryScore`), so it names no
  // controller and needs none (R190.6.b).
  [passive({ target: "self" }, { layer: "ability", op: "victoryScoreBonus", amount: 1 })],
);

export const forgottenMonument = battlefield(
  "forgotten-monument",
  "Forgotten Monument",
  "Players can't score here until their third turn.",
  [restrictionAura("score", "any", { here: true, untilTurn: 3 })],
);

export const kinkouTemple = battlefield(
  "kinkou-temple",
  "Kinkou Temple",
  "Units here with [Tank] have +1 [M].",
  [passive({ target: "allUnits", here: true, keyword: "tank" }, { layer: "arithmetic", op: "addMight", amount: 1 })],
);

export const trifarianWarCamp = battlefield(
  "trifarian-war-camp",
  "Trifarian War Camp",
  "Units here have +1 [M]. (This includes attackers.)",
  [passive({ target: "allUnits", here: true }, { layer: "arithmetic", op: "addMight", amount: 1 })],
);

export const windsweptHillock = battlefield(
  "windswept-hillock",
  "Windswept Hillock",
  "Units here have [Ganking]. (They can move from battlefield to battlefield.)",
  [passive({ target: "allUnits", here: true }, { layer: "ability", op: "grantKeyword", keyword: "ganking" })],
);

export const vilemawsLair = battlefield(
  "vilemaws-lair",
  "Vilemaw's Lair",
  "Units can't move from here to base.",
  [restrict({ what: "move", to: "base" }, { target: "allUnits", here: true })],
);

export const voidGate = battlefield(
  "void-gate",
  "Void Gate",
  "Spells and abilities deal 1 Bonus Damage to units here. (Each instance of damage the spell deals is increased by 1.)",
  // R712 — Bonus Damage, here keyed to where the damaged unit stands rather
  // than to whose spell it is: `dealDamage` adds it for a unit at this
  // battlefield, whoever's spell or ability is dealing it. That is the
  // Origins errata's wording (2025-10-28), "to units here": a spell that hits
  // a unit here and one elsewhere adds it to the first only.
  [passive({ target: "allUnits", here: true }, { layer: "ability", op: "bonusDamage", amount: 1 })],
);

export const heishoShellOfTheWorld = battlefield(
  "heisho-shell-of-the-world",
  "Heisho, Shell of the World",
  "Players ignore [Deflect] while paying for spells and abilities choosing something here.",
  // R809 — Deflect is only ever a cost on choosing, so ignoring it while paying
  // is a Deflect value of zero for the units here.
  [passive({ target: "allUnits", here: true }, { layer: "ability", op: "ignoreDeflect" })],
);

export const gardensOfBecoming = battlefield(
  "gardens-of-becoming",
  "Gardens of Becoming",
  "Units here have \"Exhaust: Gain 1 XP.\"",
  [
    passive(
      { target: "allUnits", here: true },
      { layer: "ability", op: "grantAbility", ability: activated([exhaustSelf], gainXP(1)) },
    ),
  ],
);

export const forgeOfTheFluft = battlefield(
  "forge-of-the-fluft",
  "Forge of the Fluft",
  "While you control this battlefield, friendly legends have \"Exhaust: Attach an Equipment you control to a unit you control.\"",
  [
    passive(
      { target: "self" },
      {
        layer: "ability",
        op: "grantLegendAbility",
        ability: {
          ...activated([exhaustSelf], { op: "attachGear", gearIndex: 0, unitIndex: 1 }),
          targeting: {
            filters: [
              { type: "gear", controller: "friendly", tag: "Equipment" },
              { type: "unit", controller: "friendly" },
            ],
          },
        },
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// Battlefields that change what things cost.
// ---------------------------------------------------------------------------

export const maraiSpire = battlefield(
  "marai-spire",
  "Marai Spire",
  "While you control this battlefield, friendly [Repeat] costs cost [1] less.",
  // R356.4.c — a component discount on one optional additional cost, the same
  // shape as Ezreal, Prodigy's, narrowed to [Repeat] (R820.1).
  [{ kind: "optionalCostDiscount", energy: 1, anyPower: 0, onlyRepeat: true }],
);

export const ornnsForge = battlefield(
  "ornns-forge",
  "Ornn's Forge",
  "While you control this battlefield, the first friendly non-token gear played each turn costs [1] less.",
  [costAura({ affects: "friendly", match: { type: "gear", nonToken: true, firstEachTurn: true }, reduce: { energy: 1 } })],
);

export const piltovanForge = battlefield(
  "piltovan-forge",
  "Piltovan Forge",
  "While you control this battlefield, the first friendly gear activated ability played each turn costs [1] less.",
  [costAura({ affects: "friendly", match: { abilityOf: "gear", firstEachTurn: true }, reduce: { energy: 1 } })],
);

export const risenAltar = battlefield(
  "risen-altar",
  "Risen Altar",
  "[Empower] costs of your units here cost [1] or [A] less.",
  // "[1] or [A]" — the Energy whenever the cost has any, the [A] otherwise,
  // which is how Ezreal, Prodigy's same wording is read (mechanic-survey.md).
  [costAura({ affects: "friendly", match: { abilityOf: "empowerHere" }, reduce: { energy: 1, anyPower: 1 } })],
);

export const sandsweptTomb = battlefield(
  "sandswept-tomb",
  "Sandswept Tomb",
  "Each spell that chooses one or more units here that are friendly to it costs [A] less.",
  // It names no "you", so it holds with nobody in control (R190.6.b).
  [costAura({ affects: "any", match: { type: "spell", choosingFriendlyHere: true }, reduce: { anyPower: 1 }, uncontrolled: true })],
);

export const mysticVortex = battlefield(
  "mystic-vortex",
  "Mystic Vortex",
  "During showdowns here, cards with [Reaction] cost [A] more to play. (Hidden cards have [Reaction].)",
  [
    costAura({
      affects: "any",
      match: { keyword: "reaction" },
      increase: { anyPower: 1 },
      when: { kind: "inShowdown", here: true },
      // No "you" in it, so it holds with nobody in control (R190.6.b).
      uncontrolled: true,
    }),
  ],
);

export const dragonRoost = battlefield(
  "dragon-roost",
  "Dragon Roost",
  "Any player may pay [A][A] as an additional cost to play a Dragon. If they do, they play it to this battlefield.",
  // R355.2.b — a permission to play a Dragon here, priced by R356.2: the
  // [A][A] is owed exactly when this battlefield is where the Dragon goes and
  // the permission is what makes it a valid place.
  [{ kind: "playPermission", permission: { kind: "taggedHere", tag: "Dragon", cost: anyPower(2) } }],
);

// ---------------------------------------------------------------------------
// Hold and conquer.
// ---------------------------------------------------------------------------

const hold = { on: "battlefieldScored", subject: "here", method: "hold" } as const;
const conquer = { on: "battlefieldScored", subject: "here", method: "conquer" } as const;

export const hallowedTomb = battlefield(
  "hallowed-tomb",
  "Hallowed Tomb",
  "When you hold here, you may return your Chosen Champion from your trash to your Champion Zone if it is empty.",
  [{ kind: "triggered", trigger: hold, optional: true, effect: { op: "returnChosenChampion" } }],
);

export const monasteryOfHirana = battlefield(
  "monastery-of-hirana",
  "Monastery of Hirana",
  "When you conquer here, you may spend a buff to draw 1.",
  [
    {
      kind: "triggered",
      trigger: conquer,
      optional: true,
      // R383.3.b — "spend a buff to" is the base cost, paid as the trigger
      // finalizes (R701-705: off a unit that has one; R355.10.c.1: chosen,
      // not targeted). With no buff to spend the ability is declined
      // (R383.3.b.1), as Wildclaw Shaman.
      costs: [chosenCost("spendBuff", { type: "unit", controller: "friendly" }, 1)],
      effect: draw(1),
    },
  ],
);

export const navoriFightingPit = battlefield(
  "navori-fighting-pit",
  "Navori Fighting Pit",
  "When you hold here, buff a unit here. (If it doesn't have a buff, it gets a +1 [M] buff.)",
  [
    {
      kind: "triggered",
      trigger: hold,
      targeting: { filters: [{ type: "unit", atSource: true }] },
      effect: buff(0),
    },
  ],
);

export const powerNexus = battlefield(
  "power-nexus",
  "Power Nexus",
  "When you hold here, you may pay [A][A][A][A] to score 1 point.",
  [{ kind: "triggered", trigger: hold, optional: true, costs: [{ kind: "pay", cost: anyPower(4) }], effect: scorePoint(1) }],
);

export const protectiveSands = battlefield(
  "protective-sands",
  "Protective Sands",
  "When you conquer here, if you control 4 or fewer runes, you may pay [1] to draw 1.",
  [
    {
      kind: "triggered",
      trigger: conquer,
      // R383.2.a.1 — the "if" straight after the condition is part of it.
      requires: { kind: "runesAtMost", count: 4 },
      optional: true,
      costs: [{ kind: "pay", cost: energy(1) }],
      effect: draw(1),
    },
  ],
);

export const reckonersArena = battlefield(
  "reckoners-arena",
  "Reckoner's Arena",
  "When you hold here, activate the conquer effects of units here.",
  [{ kind: "triggered", trigger: hold, effect: { op: "activateConquerHere" } }],
);

export const sigilOfTheStorm = battlefield(
  "sigil-of-the-storm",
  "Sigil of the Storm",
  "When you conquer here, you must recycle one of your runes. (This doesn't choose anything.)",
  // Origins errata (2025-10-28): mandatory, and not a choice of target. The
  // rune is picked as this resolves (`recycleRune`), not as it is finalized.
  [{ kind: "triggered", trigger: conquer, effect: { op: "recycleRune" } }],
);

export const theAcademy = battlefield(
  "the-academy",
  "The Academy",
  "When you hold here, give your next spell this turn [Repeat] equal to its base cost. (You may pay the additional cost to repeat the spell's effect.)",
  [
    {
      kind: "triggered",
      trigger: hold,
      // The same grant as Temporal Portal's: R820's [Repeat] on the player's
      // next spell this turn, priced at that spell's own cost.
      effect: { op: "nextSpellRepeat" },
    },
  ],
);

export const theCandlelitSanctum = battlefield(
  "the-candlelit-sanctum",
  "The Candlelit Sanctum",
  "When you conquer here, look at the top two cards of your Main Deck. You may recycle one or both of them. Put those you don't back in any order.",
  // R436 — this is a Predict 2 written out in full.
  [{ kind: "triggered", trigger: conquer, effect: predict(2) }],
);

export const theGrandPlaza = battlefield(
  "the-grand-plaza",
  "The Grand Plaza",
  "When you hold here, if you have 7+ units here, you win the game.",
  [
    {
      kind: "triggered",
      trigger: hold,
      requires: { kind: "friendlyUnitsAtEvent", atLeast: 7 },
      effect: { op: "winGame" },
    },
  ],
);

export const thePapertree = battlefield(
  "the-papertree",
  "The Papertree",
  "When you hold here, each player channels 1 rune exhausted.",
  [{ kind: "triggered", trigger: hold, effect: forEachPlayer({ op: "channel", count: 1, exhausted: true, targetIndex: 0 }) }],
);

export const trappingGrounds = battlefield(
  "trapping-grounds",
  "Trapping Grounds",
  "When you conquer here, if you assigned 3 or more excess damage, play a 1 [M] Bird unit token with [Deflect].",
  [
    {
      kind: "triggered",
      trigger: conquer,
      requires: { kind: "excessDamageAtEvent", atLeast: 3 },
      // R187.7's Bird. "Play" with no place named is R184.2's default, the base.
      effect: createToken("bird", 1),
    },
  ],
);

export const treasureHoard = battlefield(
  "treasure-hoard",
  "Treasure Hoard",
  "When you conquer here, you may pay [1] to play a Gold gear token exhausted.",
  // R187.5's Gold; `createToken` makes it exhausted unless told otherwise.
  [{ kind: "triggered", trigger: conquer, optional: true, costs: [{ kind: "pay", cost: energy(1) }], effect: createToken("gold", 1) }],
);

export const vaultsOfHelia = battlefield(
  "vaults-of-helia",
  "Vaults of Helia",
  "When you hold here, your non-token units cost [1] more to play this turn.",
  [
    {
      kind: "triggered",
      trigger: hold,
      effect: {
        op: "modifyPlayer",
        modification: { layer: "ability", op: "playerCostIncrease", match: { type: "unit", nonToken: true }, increase: { energy: 1 } },
        duration: "thisTurn",
      },
    },
  ],
);

export const veiledTemple = battlefield(
  "veiled-temple",
  "Veiled Temple",
  "When you conquer here, you may ready a friendly gear. If it's an Equipment, you may detach it.",
  [
    {
      kind: "triggered",
      trigger: conquer,
      optional: true,
      targeting: { filters: [{ type: "gear", controller: "friendly" }] },
      // The second "you may" is decided as it resolves (R383.3.a is only the
      // first clause), and only asked of an Equipment that is attached.
      effect: seq(ready(0), ifThen({ kind: "targetAttached", targetIndex: 0 }, { op: "youMay", name: "Detach it", effect: detach(0) })),
    },
  ],
);

// ---------------------------------------------------------------------------
// Defend here.
// ---------------------------------------------------------------------------

const defendHere = { on: "designated", subject: "friendly", designation: "defender", here: true } as const;

export const fortifiedPosition = battlefield(
  "fortified-position",
  "Fortified Position",
  "When you defend here, choose a unit. It gains [Shield 2] this combat. (+2 [M] while it's a defender.)",
  [
    {
      kind: "triggered",
      trigger: defendHere,
      targeting: { filters: [{ type: "unit" }] },
      effect: grantKeywordFor("shield", "thisCombat", 2),
    },
  ],
);

export const ravenbloomConservatory = battlefield(
  "ravenbloom-conservatory",
  "Ravenbloom Conservatory",
  "When you defend here, reveal the top card of your Main Deck. If it's a spell, put it in your hand. Otherwise, recycle it.",
  [{ kind: "triggered", trigger: defendHere, effect: { op: "revealTopDrawIf", cardType: "spell" } }],
);

export const reaversRow = battlefield(
  "reavers-row",
  "Reaver's Row",
  "When you defend here, you may move a friendly unit here to base.",
  [
    {
      kind: "triggered",
      trigger: defendHere,
      optional: true,
      targeting: { filters: [{ type: "unit", controller: "friendly", atSource: true }] },
      effect: moveUnit("base", 0),
    },
  ],
);

// ---------------------------------------------------------------------------
// Beginning Phase.
// ---------------------------------------------------------------------------

export const duskRoseLab = battlefield(
  "dusk-rose-lab",
  "Dusk Rose Lab",
  "At the start of your Beginning Phase, you may kill a unit you control here to draw 1. (This happens before scoring.)",
  [
    {
      kind: "triggered",
      // R315.2.a.1 — the start of the Beginning Phase, before its Scoring Step.
      trigger: { on: "phaseBegan", phase: "beginning", subject: "controller" },
      optional: true,
      // R383.3.b — "kill a unit you control here to" is the base cost, paid
      // as the trigger finalizes. R355.10.c.1 gives this very shape: "When I
      // hold, you may kill another friendly unit here to draw 1" does not
      // target anything. R357.2.a: a death a replacement turns into
      // something else is still a cost paid, so the card is drawn.
      costs: [chosenCost("kill", { type: "unit", controller: "friendly", atSource: true }, 1)],
      effect: draw(1),
    },
  ],
);

export const frozenFortress = battlefield(
  "frozen-fortress",
  "Frozen Fortress",
  "At the start of each player's Beginning Phase, deal 1 to each unit here. (This happens before scoring.)",
  [
    {
      kind: "triggered",
      trigger: { on: "phaseBegan", phase: "beginning", subject: "any" },
      uncontrolled: true,
      effect: { op: "eachUnitHere", effect: { op: "dealDamage", amount: 1, targetIndex: 0 } },
    },
  ],
);

export const obeliskOfPower = battlefield(
  "obelisk-of-power",
  "Obelisk of Power",
  "At the start of each player's first Beginning Phase, that player channels 1 rune.",
  [
    {
      kind: "triggered",
      trigger: { on: "phaseBegan", phase: "beginning", subject: "any", firstTurn: true },
      uncontrolled: true,
      // "That player" — the one whose Beginning Phase it is (R190.6.c).
      controllerIsEventPlayer: true,
      effect: channel(1),
    },
  ],
);

export const theArenasGreatest = battlefield(
  "the-arenas-greatest",
  "The Arena's Greatest",
  "At the start of each player's first Beginning Phase, that player gains 1 point.",
  [
    {
      kind: "triggered",
      // R190.6.b's own example: usually triggers with no controller, and the
      // Turn Player puts it on the chain.
      trigger: { on: "phaseBegan", phase: "beginning", subject: "any", firstTurn: true },
      uncontrolled: true,
      controllerIsEventPlayer: true,
      effect: scorePoint(1),
    },
  ],
);

// ---------------------------------------------------------------------------
// Watching what other players do here.
// ---------------------------------------------------------------------------

export const valleyOfIdols = battlefield(
  "valley-of-idols",
  "Valley of Idols",
  "When a player plays a unit here, they may pay [1] to [Buff] it. (Give it a +1 [M] buff if it doesn't have one.)",
  [
    {
      kind: "triggered",
      trigger: { on: "unitPlayed", subject: "any", here: true, cardType: "unit" },
      uncontrolled: true,
      // R190.6.c — "they" makes the choice, so they control the ability.
      controllerIsEventPlayer: true,
      optional: true,
      costs: [{ kind: "pay", cost: energy(1) }],
      targetsSubject: true,
      effect: buff(0),
    },
  ],
);

export const rippersBay = battlefield(
  "rippers-bay",
  "Ripper's Bay",
  "When a unit here is returned to a player's hand, that player may pay [1] to channel 1 rune exhausted.",
  [
    {
      kind: "triggered",
      trigger: { on: "returnedToHand", subject: "any", here: true },
      uncontrolled: true,
      controllerIsEventPlayer: true,
      optional: true,
      costs: [{ kind: "pay", cost: energy(1) }],
      effect: channel(1, { exhausted: true }),
    },
  ],
);

export const theDreamingTree = battlefield(
  "the-dreaming-tree",
  "The Dreaming Tree",
  "When a player chooses a friendly unit here with a spell for the first time each turn, they draw 1.",
  [
    {
      kind: "triggered",
      trigger: { on: "unitChosen", subject: "friendly", bySpell: true, anyPlayer: true, here: true },
      uncontrolled: true,
      controllerIsEventPlayer: true,
      // R383.3.e — "the first time … each turn", counted for each player.
      oncePerTurn: true,
      effect: draw(1),
    },
  ],
);

export const forgottenLibrary = battlefield(
  "forgotten-library",
  "Forgotten Library",
  "While you control this battlefield, when you play a spell, if you spent [4] or more, [Predict]. (Look at the top card of your Main Deck. You may recycle it.)",
  [{ kind: "triggered", trigger: { on: "spellPlayed", subject: "friendly", minEnergySpent: 4 }, effect: predict(1) }],
);

// ---------------------------------------------------------------------------
// A replacement.
// ---------------------------------------------------------------------------

export const altarOfBlood = battlefield(
  "altar-of-blood",
  "Altar of Blood",
  "If a unit here would die during combat, its controller may pay [A][A][A] to heal it, exhaust it, and recall it instead.",
  [
    {
      kind: "replacement",
      on: "dies",
      scope: { target: "allUnits", here: true },
      // R369 — "its controller may pay": the dying unit's controller pays and
      // decides (R190.6.c), and declining lets it die.
      duringCombat: true,
      unitControllerPays: anyPower(3),
      instead: seq({ op: "heal", targetIndex: 0 }, { op: "exhaust", targetIndex: 0 }, { op: "recall", targetIndex: 0 }),
    },
  ],
);
