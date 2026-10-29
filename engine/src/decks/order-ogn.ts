/**
 * Collection cards: order-ogn. Order cards from Origins (OGN, and its starter
 * decks OGS). See runs/card-todo/order-ogn.json for the card list and
 * runs/card-todo/BRIEF.md for how this file is built; `tests/order-ogn.test.ts`
 * fires every triggered and activated ability here.
 */
import {
  activated,
  additionalCost,
  addPower,
  anthemMight,
  buff,
  channel,
  chosenCost,
  createToken,
  entersReady,
  exhaustSelf,
  ifThen,
  kill,
  mightPerUnit,
  modifyMight,
  onSource,
  passive,
  seq,
  stun,
} from "../builders.js";
import type { Effect } from "../abilities.js";
import type { TriggeredAbility } from "../triggers.js";
import type { CardInstance, Cost, Domain } from "../state.js";

export type { CardInstance };

const cost = (energy: number, domain?: Domain, power = 0): Cost => ({
  energy,
  power: domain !== undefined && power > 0 ? { [domain]: power } : {},
  anyPower: 0,
});

/** [Deathknell] — "When I die, [Effect]" (R808.1.c). */
const deathknell = (effect: Effect): TriggeredAbility => ({ kind: "triggered", trigger: { on: "permanentKilled", subject: "self" }, effect });

/** "When you play me" / "when you play this" (R383.4.a). */
const onPlay = (effect: Effect): TriggeredAbility => ({ kind: "triggered", trigger: { on: "unitPlayed", subject: "self" }, effect });

// ---------------------------------------------------------------------------
// Units with keywords only, or no text at all.
// ---------------------------------------------------------------------------

export const daringPoro: CardInstance = {
  id: "daring-poro",
  name: "Daring Poro",
  tags: ["Poro"],
  text: "[Assault] (+1 [M] while I'm an attacker.)",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["order"],
  keywords: ["assault"],
  abilities: [],
};

export const pettyOfficer: CardInstance = {
  id: "petty-officer",
  name: "Petty Officer",
  tags: ["Pirate", "Bilgewater"],
  text: "[Assault] (+1 [M] while I'm an attacker.)",
  type: "unit",
  cost: cost(5),
  might: 5,
  domains: ["order"],
  keywords: ["assault"],
  abilities: [],
};

export const vanguardSergeant: CardInstance = {
  id: "vanguard-sergeant",
  name: "Vanguard Sergeant",
  tags: ["Elite", "Demacia"],
  text: "",
  type: "unit",
  cost: cost(4),
  might: 4,
  domains: ["order"],
  keywords: [],
  abilities: [],
};

export const vanguardAttendant: CardInstance = {
  id: "vanguard-attendant",
  name: "Vanguard Attendant",
  tags: ["Elite", "Demacia"],
  text: "I enter ready.",
  type: "unit",
  cost: cost(6, "order", 1),
  might: 5,
  domains: ["order"],
  keywords: [],
  abilities: [entersReady()],
};

export const shenKinkou: CardInstance = {
  id: "shen-kinkou",
  name: "Shen, Kinkou",
  supertypes: ["champion"],
  tags: ["Shen", "Ionia"],
  text: "[Reaction] (Play any time, even before spells and abilities resolve, including to a battlefield you control.) [Shield 2] (+2 [M] while I'm a defender.) [Tank] (I must be assigned combat damage first.)",
  type: "unit",
  cost: cost(3, "order", 1),
  might: 3,
  shield: 2,
  domains: ["order"],
  keywords: ["reaction", "shield", "tank"],
  abilities: [],
};

// ---------------------------------------------------------------------------
// Passives.
// ---------------------------------------------------------------------------

export const fioraVictorious: CardInstance = {
  id: "fiora-victorious",
  name: "Fiora, Victorious",
  supertypes: ["champion"],
  tags: ["Fiora", "Demacia"],
  text: "While I'm [Mighty], I have [Deflect], [Ganking], and [Shield]. (I'm Mighty while I have 5+ [M].)",
  type: "unit",
  cost: cost(4),
  might: 4,
  domains: ["order"],
  keywords: [],
  // R708 — Mighty is read off the current pass, so a pump that takes her to
  // 5 switches all three on (R476.2's dependency loop settles it).
  abilities: (["deflect", "ganking", "shield"] as const).map((keyword) =>
    passive({ target: "self" }, { layer: "ability", op: "grantKeyword", keyword }, { when: "mighty" }),
  ),
};

export const garenCommander: CardInstance = {
  id: "garen-commander",
  name: "Garen, Commander",
  supertypes: ["champion"],
  tags: ["Elite", "Garen", "Demacia"],
  text: "Other friendly units have +1 [M] here.",
  type: "unit",
  cost: cost(6, "order", 1),
  might: 5,
  domains: ["order"],
  keywords: [],
  abilities: [anthemMight(1)],
};

export const settKingpin: CardInstance = {
  id: "sett-kingpin",
  name: "Sett, Kingpin",
  supertypes: ["champion"],
  tags: ["Sett", "Ionia"],
  text: "[Tank] (I must be assigned combat damage first.) I get +1 [M] for each buffed friendly unit at my battlefield.",
  type: "unit",
  cost: cost(4, "order", 1),
  might: 5,
  domains: ["order"],
  keywords: ["tank"],
  // Sett himself counts when he is buffed: he is a friendly unit there too.
  abilities: [mightPerUnit(1, { controller: "friendly", buffed: true, here: true })],
};

export const karthusEternal: CardInstance = {
  id: "karthus-eternal",
  name: "Karthus, Eternal",
  supertypes: ["champion"],
  tags: ["Spirit", "Karthus", "Shadow Isles"],
  text: "Your [Deathknell] effects trigger an additional time.",
  type: "unit",
  cost: cost(3, "order", 1),
  might: 3,
  domains: ["order"],
  keywords: [],
  // R808.1.c — read where death triggers are harvested (triggers.ts).
  abilities: [{ kind: "triggerEcho", on: "deathknell" }],
};

export const symbolOfTheSolari: CardInstance = {
  id: "symbol-of-the-solari",
  name: "Symbol of the Solari",
  text: "If a combat where you are the attacker ends in a tie, recall ALL units instead. (Send them to base. This isn't a move. Ties are calculated after combat damage is dealt.)",
  type: "gear",
  cost: cost(1),
  domains: ["order"],
  keywords: [],
  // R466.1.a.2's "recall attackers if defenders are still present" becomes
  // recall everyone; read by the combat cleanup (combat.ts).
  abilities: [passive({ target: "self" }, { layer: "ability", op: "tieRecallsAll" })],
};

// ---------------------------------------------------------------------------
// Additional costs.
// ---------------------------------------------------------------------------

export const cruelPatron: CardInstance = {
  id: "cruel-patron",
  name: "Cruel Patron",
  tags: ["Noxus"],
  text: "As an additional cost to play me, kill a friendly unit.",
  type: "unit",
  cost: cost(4),
  might: 6,
  domains: ["order"],
  keywords: [],
  // R356.2.a.1 — no "may", so mandatory.
  abilities: [additionalCost(chosenCost("kill", { type: "unit", controller: "friendly" }), false)],
};

export const commanderLedros: CardInstance = {
  id: "commander-ledros",
  name: "Commander Ledros",
  tags: ["Spirit", "Shadow Isles"],
  text: "As you play me, you may kill any number of friendly units as an additional cost. Reduce my cost by [Order] for each killed this way. [Deflect] (Opponents must pay [A] to choose me with a spell or ability.) [Ganking] (I can move from battlefield to battlefield.)",
  type: "unit",
  cost: cost(6, "order", 4),
  might: 8,
  domains: ["order"],
  keywords: ["deflect", "ganking"],
  abilities: [
    // R355.8 — "any number" includes none. Each unit named takes [Order] off
    // the play (R356.4), the way Kraken Hunter's buffs do.
    additionalCost({
      kind: "chosen",
      does: "kill",
      from: { type: "unit", controller: "friendly" },
      count: "any",
      reducePlayCost: { power: { order: 1 } },
    }),
  ],
};

export const callToGlory: CardInstance = {
  id: "call-to-glory",
  name: "Call to Glory",
  text: "[Reaction] (Play any time, even before spells and abilities resolve.) As you play this, you may spend a buff as an additional cost. If you do, ignore this spell's cost. Give a unit +3 [M] this turn.",
  type: "spell",
  cost: cost(3),
  domains: ["order"],
  keywords: ["reaction"],
  abilities: [
    // R356.1.b.1 — paying the buff zeroes the base cost; increases (Deflect)
    // still apply on top.
    { ...additionalCost(chosenCost("spendBuff", { type: "unit", controller: "friendly" })), ignoresBaseCost: true },
    { ...activated([], modifyMight(3, "thisTurn"), "reaction"), targeting: { filters: [{ type: "unit" }] } },
  ],
};

// ---------------------------------------------------------------------------
// Play effects.
// ---------------------------------------------------------------------------

export const albusFerros: CardInstance = {
  id: "albus-ferros",
  name: "Albus Ferros",
  tags: ["Piltover"],
  text: "When you play me, spend any number of buffs. For each buff spent, channel 1 rune exhausted.",
  type: "unit",
  cost: cost(4),
  might: 3,
  domains: ["order"],
  keywords: [],
  abilities: [onPlay({ op: "spendBuffsFor", each: channel(1, { exhausted: true }) })],
};

export const faithfulManufactor: CardInstance = {
  id: "faithful-manufactor",
  name: "Faithful Manufactor",
  tags: ["Piltover"],
  text: "When you play me, play a 1 [M] Recruit unit token here.",
  type: "unit",
  cost: cost(3),
  might: 2,
  domains: ["order"],
  keywords: [],
  abilities: [onPlay(createToken("recruit", 1, { to: "sourceLocation" }))],
};

export const harnessedDragon: CardInstance = {
  id: "harnessed-dragon",
  name: "Harnessed Dragon",
  tags: ["Dragon", "Demacia"],
  text: "When you play me, kill an enemy unit.",
  type: "unit",
  cost: cost(8, "order", 2),
  might: 6,
  domains: ["order"],
  keywords: [],
  abilities: [{ ...onPlay(kill(0)), targeting: { filters: [{ type: "unit", controller: "enemy" }] } }],
};

export const peakGuardian: CardInstance = {
  id: "peak-guardian",
  name: "Peak Guardian",
  tags: ["Mount Targon"],
  text: "When you play me, buff me. Then, if I am at a battlefield, buff all other friendly units there. (To buff a unit, give it a +1 [M] buff if it doesn't already have one.)",
  type: "unit",
  cost: cost(6, "order", 1),
  might: 5,
  domains: ["order"],
  keywords: [],
  abilities: [
    onPlay(
      seq(
        onSource(buff(0)),
        // "Other": Peak Guardian already has its buff, and R426.1.c makes a
        // second one do nothing, so buffing every friendly unit there is the
        // same as buffing the others.
        ifThen({ kind: "sourceAtBattlefield" }, { op: "eachUnitHere", controller: "friendly", effect: buff(0) }),
      ),
    ),
  ],
};

export const solariChief: CardInstance = {
  id: "solari-chief",
  name: "Solari Chief",
  tags: ["Mount Targon"],
  text: "When you play me, choose an enemy unit. If it is stunned, kill it. Otherwise, stun it. (It doesn't deal combat damage this turn.)",
  type: "unit",
  cost: cost(5, "order", 1),
  might: 4,
  domains: ["order"],
  keywords: [],
  abilities: [
    {
      ...onPlay(ifThen({ kind: "targetStunned", targetIndex: 0 }, kill(0), stun(0))),
      targeting: { filters: [{ type: "unit", controller: "enemy" }] },
    },
  ],
};

export const spectralMatron: CardInstance = {
  id: "spectral-matron",
  name: "Spectral Matron",
  tags: ["Spirit", "Shadow Isles"],
  text: "When you play me, you may play a unit costing no more than [3] and no more than [A] from your trash, ignoring its cost.",
  type: "unit",
  cost: cost(4, "order", 2),
  might: 4,
  domains: ["order"],
  keywords: [],
  abilities: [
    {
      ...onPlay({ op: "playFromTrash", maxEnergy: 3, maxPower: 1, ignore: "all" }),
      optional: true,
    },
  ],
};

export const trifarianGloryseeker: CardInstance = {
  id: "trifarian-gloryseeker",
  name: "Trifarian Gloryseeker",
  tags: ["Trifarian", "Noxus"],
  text: "[Legion] — When you play me, buff me. (If I don't have a buff, I get a +1 [M] buff. Get the effect if you've played another card this turn.)",
  type: "unit",
  cost: cost(2),
  might: 2,
  domains: ["order"],
  keywords: [],
  // R812.1.b.1 — [Legion] is the condition on the dependent play effect.
  abilities: [{ ...onPlay(onSource(buff(0))), requires: { kind: "legion" } }],
};

export const vanguardCaptain: CardInstance = {
  id: "vanguard-captain",
  name: "Vanguard Captain",
  tags: ["Elite", "Demacia"],
  text: "[Legion] — When you play me, play two 1 [M] Recruit unit tokens here. (Get the effect if you've played another card this turn.)",
  type: "unit",
  cost: cost(3, "order", 1),
  might: 3,
  domains: ["order"],
  keywords: [],
  abilities: [{ ...onPlay(createToken("recruit", 2, { to: "sourceLocation" })), requires: { kind: "legion" } }],
};

// ---------------------------------------------------------------------------
// Other triggers.
// ---------------------------------------------------------------------------

export const machineEvangel: CardInstance = {
  id: "machine-evangel",
  name: "Machine Evangel",
  tags: ["Piltover"],
  text: "[Deathknell] — Play three 1 [M] Recruit unit tokens into your base. (When I die, get the effect.)",
  type: "unit",
  cost: cost(5, "order", 1),
  might: 4,
  domains: ["order"],
  keywords: [],
  abilities: [deathknell(createToken("recruit", 3, { to: "base" }))],
};

export const soaringScout: CardInstance = {
  id: "soaring-scout",
  name: "Soaring Scout",
  tags: ["Bird", "Freljord"],
  text: "[Deathknell] — Channel 1 rune exhausted. (When I die, get the effect.)",
  type: "unit",
  cost: cost(2),
  might: 1,
  domains: ["order"],
  keywords: [],
  abilities: [deathknell(channel(1, { exhausted: true }))],
};

export const noxianDrummer: CardInstance = {
  id: "noxian-drummer",
  name: "Noxian Drummer",
  tags: ["Trifarian", "Noxus"],
  text: "When I move to a battlefield, play a 1 [M] Recruit unit token here. (It is also at the battlefield.)",
  type: "unit",
  cost: cost(3),
  might: 3,
  domains: ["order"],
  keywords: [],
  abilities: [
    {
      // "Here" is the battlefield the move went to (R359.3.f.3 notes it).
      kind: "triggered",
      trigger: { on: "unitMoved", subject: "self", to: "battlefield" },
      effect: createToken("recruit", 1, { to: "eventLocation" }),
    },
  ],
};

export const viktorLeader: CardInstance = {
  id: "viktor-leader",
  name: "Viktor, Leader",
  supertypes: ["champion"],
  tags: ["Viktor", "Zaun"],
  text: "When another non-Recruit unit you control dies, play a 1 [M] Recruit unit token into your base.",
  type: "unit",
  cost: cost(4, "order", 1),
  might: 4,
  domains: ["order"],
  keywords: [],
  abilities: [
    {
      kind: "triggered",
      trigger: { on: "permanentKilled", subject: "friendly", other: true, cardType: "unit", notTag: "Recruit" },
      effect: createToken("recruit", 1, { to: "base" }),
    },
  ],
};

export const vanguardHelm: CardInstance = {
  id: "vanguard-helm",
  name: "Vanguard Helm",
  text: "When a buffed friendly unit dies, buff another friendly unit. (If it doesn't have a buff, it gets a +1 [M] buff.)",
  type: "gear",
  cost: cost(2),
  domains: ["order"],
  keywords: [],
  abilities: [
    {
      // "Another": the one that died is gone by the time this chooses.
      kind: "triggered",
      trigger: { on: "permanentKilled", subject: "friendly", cardType: "unit", buffed: true },
      targeting: { filters: [{ type: "unit", controller: "friendly" }] },
      effect: buff(0),
    },
  ],
};

// ---------------------------------------------------------------------------
// Gear with abilities.
// ---------------------------------------------------------------------------

export const sealOfUnity: CardInstance = {
  id: "seal-of-unity",
  name: "Seal of Unity",
  text: "Exhaust: [Reaction] — [Add] [Order]. (Abilities that add resources can't be reacted to.)",
  type: "gear",
  cost: cost(0, "order", 1),
  domains: ["order"],
  keywords: [],
  abilities: [activated([exhaustSelf], addPower("order", 1), "reaction")],
};

export const forgeOfTheFuture: CardInstance = {
  id: "forge-of-the-future",
  name: "Forge of the Future",
  text: "When you play this, play a 1 [M] Recruit unit token at your base. Kill this: Recycle up to 4 cards from trashes.",
  type: "gear",
  cost: cost(2),
  domains: ["order"],
  keywords: [],
  abilities: [
    onPlay(createToken("recruit", 1, { to: "base" })),
    // R416.1 — each to the bottom of its owner's Main Deck; "up to" lets the
    // player stop at any point (R355.13).
    activated([{ kind: "killSelf" }], { op: "recycleFromOpponentTrashes", count: 4, anyTrash: true }),
  ],
};

export const baitedHook: CardInstance = {
  id: "baited-hook",
  name: "Baited Hook",
  text: "[1][Order], Exhaust: Kill a friendly unit. Look at the top 5 cards of your Main Deck. You may banish a unit from among them that has Might up to 1 more than the killed unit and play it, ignoring its cost. Then recycle the rest.",
  type: "gear",
  cost: cost(3),
  domains: ["order"],
  keywords: [],
  abilities: [
    {
      ...activated(
        [{ kind: "pay", cost: cost(1, "order", 1) }, exhaustSelf],
        { op: "killThenRevealBanishPlay", targetIndex: 0, count: 5, plusMight: 1 },
      ),
      targeting: { filters: [{ type: "unit", controller: "friendly" }] },
    },
  ],
};

// ---------------------------------------------------------------------------
// Spells.
// ---------------------------------------------------------------------------

export const backToBack: CardInstance = {
  id: "back-to-back",
  name: "Back to Back",
  text: "[Reaction] (Play any time, even before spells and abilities resolve.) Give two friendly units each +2 [M] this turn.",
  type: "spell",
  cost: cost(3),
  domains: ["order"],
  keywords: ["reaction"],
  abilities: [
    {
      ...activated([], seq(modifyMight(2, "thisTurn", {}, 0), modifyMight(2, "thisTurn", {}, 1)), "reaction"),
      targeting: { filters: [{ type: "unit", controller: "friendly" }, { type: "unit", controller: "friendly" }] },
    },
  ],
};

export const blastOfPower: CardInstance = {
  id: "blast-of-power",
  name: "Blast of Power",
  text: "[Action] (Play on your turn or in showdowns.) Kill a unit at a battlefield.",
  type: "spell",
  cost: cost(6, "order", 1),
  domains: ["order"],
  keywords: ["action"],
  abilities: [{ ...activated([], kill(0), "action"), targeting: { filters: [{ type: "unit", location: "battlefield" }] } }],
};

export const cullTheWeak: CardInstance = {
  id: "cull-the-weak",
  name: "Cull the Weak",
  text: "Each player kills one of their units.",
  type: "spell",
  cost: cost(2, "order", 1),
  domains: ["order"],
  keywords: [],
  abilities: [activated([], { op: "forEachPlayer", who: "each", each: { op: "killOwnChosen", cardType: "unit", playerIndex: 0 } })],
};

export const divineJudgment: CardInstance = {
  id: "divine-judgment",
  name: "Divine Judgment",
  text: "Each player chooses 2 units, 2 gear, 2 runes, and 2 cards in their hands. Recycle the rest.",
  type: "spell",
  cost: cost(7, "order", 2),
  domains: ["order"],
  keywords: [],
  abilities: [activated([], { op: "forEachPlayer", who: "each", each: { op: "keepChosenRecycleRest", playerIndex: 0, keep: 2 } })],
};

export const facebreaker: CardInstance = {
  id: "facebreaker",
  name: "Facebreaker",
  text: "[Hidden] (Hide now for [A] to react with later for [0].) [Action] (Play on your turn or in showdowns.) Stun a friendly unit and an enemy unit at the same battlefield. (They don't deal combat damage this turn.)",
  type: "spell",
  cost: cost(2),
  domains: ["order"],
  keywords: ["hidden", "action"],
  abilities: [
    {
      ...activated([], seq(stun(0), stun(1)), "action"),
      targeting: {
        filters: [
          { type: "unit", controller: "friendly", location: "battlefield" },
          { type: "unit", controller: "enemy", location: "battlefield", sameLocationAs: 0 },
        ],
      },
    },
  ],
};

export const grandStrategem: CardInstance = {
  id: "grand-strategem",
  name: "Grand Strategem",
  text: "[Action] (Play on your turn or in showdowns.) Give friendly units +5 [M] this turn.",
  type: "spell",
  cost: cost(6, "order", 3),
  domains: ["order"],
  keywords: ["action"],
  // R355.5.a — every friendly unit by criteria, so nothing is chosen.
  abilities: [activated([], { op: "modifyMightEach", who: "friendly", amount: 5, duration: "thisTurn" }, "action")],
};

export const hiddenBlade: CardInstance = {
  id: "hidden-blade",
  name: "Hidden Blade",
  text: "[Hidden] (Hide now for [A] to react with later for [0].) [Action] (Play on your turn or in showdowns.) Kill a unit at a battlefield. Its controller draws 2.",
  type: "spell",
  cost: cost(2, "order", 1),
  domains: ["order"],
  keywords: ["hidden", "action"],
  abilities: [
    {
      ...activated([], { op: "kill", targetIndex: 0, controllerDraws: 2 }, "action"),
      targeting: { filters: [{ type: "unit", location: "battlefield" }] },
    },
  ],
};

export const imperialDecree: CardInstance = {
  id: "imperial-decree",
  name: "Imperial Decree",
  text: "[Action] (Play on your turn or in showdowns.) When any unit takes damage this turn, kill it.",
  type: "spell",
  cost: cost(5, "order", 2),
  domains: ["order"],
  keywords: ["action"],
  abilities: [
    activated(
      [],
      {
        // A trigger the spell leaves on its caster until the turn ends
        // (R317.2.c), once for every unit damaged, combat damage included.
        op: "grantPlayerTrigger",
        duration: "thisTurn",
        ability: {
          kind: "triggered",
          trigger: { on: "damaged", subject: "any" },
          eachEvent: true,
          targetsSubject: true,
          effect: kill(0),
        },
      },
      "action",
    ),
  ],
};

export const kingsEdict: CardInstance = {
  id: "kings-edict",
  name: "King's Edict",
  text: "Starting with the next player, each other player chooses a unit you don't control that hasn't been chosen for this spell. Kill those units.",
  type: "spell",
  cost: cost(6, "order", 2),
  domains: ["order"],
  keywords: [],
  abilities: [
    activated([], { op: "forEachPlayer", who: "eachOpponent", startNext: true, each: { op: "killChosenNotYours", playerIndex: 0 } }),
  ],
};

export const recruitTheVanguard: CardInstance = {
  id: "recruit-the-vanguard",
  name: "Recruit the Vanguard",
  text: "[Action] (Play on your turn or in showdowns.) Play four 1 [M] Recruit unit tokens. (They can be played to your base or to battlefields you control.)",
  type: "spell",
  cost: cost(6),
  domains: ["order"],
  keywords: ["action"],
  // R185.2.a — each token goes where a played unit may: asked one at a time.
  abilities: [activated([], { op: "createTokensAtChosen", token: "recruit", count: 4 }, "action")],
};

export const vengeance: CardInstance = {
  id: "vengeance",
  name: "Vengeance",
  text: "Kill a unit.",
  type: "spell",
  cost: cost(4, "order", 2),
  domains: ["order"],
  keywords: [],
  abilities: [{ ...activated([], kill(0)), targeting: { filters: [{ type: "unit" }] } }],
};
