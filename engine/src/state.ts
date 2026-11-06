import type { Ability } from "./abilities.js";
import { controllerOf } from "./layers.js";
import type { ChainItem } from "./chain.js";
import type { PendingDecision } from "./decisions.js";
import type { ShowdownState } from "./showdown.js";
import type { DelayedEffect, Duration, Modifier } from "./layers.js";
import type { Task } from "./tasks.js";
import type { ModeId } from "./modes-of-play.js";
import type { TurnState } from "./turn.js";

/**
 * R483.1 — a Mode of Play says how many people are playing, and four is the
 * most any sanctioned mode seats (R488 War, R489 Magma Chamber). So the ids
 * are a closed set rather than an open string: the compiler catches a
 * misspelled seat, and `PlayerId` stays structurally a `CardId`, which is
 * what lets a player be targeted at all.
 *
 * Which of these are *in* a given game is `GameState.turnOrder`, never this
 * type. A Duel seats two of them.
 */
export type PlayerId = "p1" | "p2" | "p3" | "p4";

/** Every seat a game could use, in the order a mode fills them. */
export const SEATS: readonly PlayerId[] = ["p1", "p2", "p3", "p4"];
export type CardId = string;
export type CardType = "unit" | "spell" | "gear" | "battlefield" | "legend" | "rune";

/** R133.7 — the two supertypes, both of which matter only at deck building. */
export type Supertype = "champion" | "signature";

export type Domain = "fury" | "calm" | "mind" | "body" | "chaos" | "order";

export const DOMAINS: readonly Domain[] = [
  "fury",
  "calm",
  "mind",
  "body",
  "chaos",
  "order",
];

export type PowerCount = Partial<Record<Domain, number>>;

/** `anyPower` is the [A] / rainbow requirement: satisfied by Power of any domain. */
export interface Cost {
  energy: number;
  power: PowerCount;
  anyPower: number;
}

/**
 * What a bucket of resources may be spent on. Several cards add resources with
 * a usage restriction — Lux, Crownguard adds Energy "only to play spells".
 *
 * Only the card-type restriction is modelled so far. Others exist and need the
 * ability system first: Scorn of the Moon restricts by timing ("only during
 * showdowns"), and Butcher of the Sands restricts by a compound of card type
 * and ability source ("units or activated abilities of units").
 */
/**
 * "Use only to play spells", "only to play gear **or use gear abilities**",
 * "spend this Energy only during showdowns". Five cards add resources that
 * are not fully general, and they restrict along two axes: what the resources
 * may buy, and when they may be spent.
 */
export type PaymentRestriction =
  | {
      kind: "onlyCardType";
      cardType: CardType;
      /**
       * Fire Below the Mountain — "…or use gear abilities"; Butcher of the
       * Sands — "…or activated abilities of units". The card type is the same;
       * what widens is whether an ability *of* that type counts.
       */
      orItsAbilities?: true;
      /**
       * Iron Revenant — "Spend this Power only to play units **or gear**": a
       * second card type the same bucket may buy.
       */
      orCardType?: CardType;
    }
  /** Scorn of the Moon — "Spend this Energy only during showdowns" (R323). */
  | { kind: "onlyDuringShowdown" };

/** What the resources are being spent on, checked against a bucket's restriction. */
export type PaymentPurpose = (
  | { kind: "playCard"; cardType: CardType }
  /** The source's type, for a restriction that names a type's own abilities. */
  | { kind: "activateAbility"; sourceType?: CardType }
  /** R421.2 — Hide is a Discretionary Action, neither playing nor activating. */
  | { kind: "hide" }
) & {
  /**
   * Whether a showdown is open right now (R323). A property of the moment
   * rather than of the payment, but it rides here because that is where every
   * caller already assembles what it knows about the payment.
   */
  inShowdown?: boolean;
};

/**
 * A pool of resources sharing one restriction. `universalPower` is Power that
 * satisfies a requirement of any domain (R163.2.b — the community calls it
 * Wild Power). A null restriction means the bucket can be spent on anything.
 */
export interface ResourceBucket {
  restriction: PaymentRestriction | null;
  energy: number;
  power: PowerCount;
  universalPower: number;
}

export interface RunePool {
  buckets: ResourceBucket[];
}

export interface CardInstance {
  id: CardId;
  name: string;
  type: CardType;
  cost: Cost;
  /** Only runes carry this — the domain of Power they produce when recycled. */
  domain?: Domain;
  /**
   * R135 — the card's own domains, which is what the `[C]` shorthand in a cost
   * resolves against (R135.2.e.6.c). Distinct from `domain` above, which is
   * about what a rune *produces*.
   */
  domains?: Domain[];
  /**
   * R133.7 — supertypes. Two of them, and both exist only to constrain deck
   * building (R103.2.a.2, R103.2.d): **Champion** "applies exclusively to
   * units", **Signature** "may apply to game objects of any card type".
   *
   * Distinct from tags, which are R133.8 and carry no rules meaning at all,
   * and from `isToken`, which R185.1 makes an intrinsic category rather than a
   * supertype. The card data marks runes `basic` and tokens `token` in the
   * same field; both are already expressed here by `type` and `isToken`.
   */
  supertypes?: Supertype[];
  /**
   * R178 — a second printed type. Patched Porobot is a unit and a gear (Vendetta
   * FAQ, 2026-08-14): R178.1.a.1 has it enter exhausted and move as a unit, and
   * R178.3 lets anything that reads either type see it. Read through
   * `cardIsType`, never by comparing `type`.
   */
  alsoType?: CardType;
  /**
   * "Your deck can have any number of cards named Spiderling": a card that
   * sets aside R103.2.b's three-copy limit for its own name. Deck building
   * reads it; nothing in play does.
   */
  anyNumberInDeck?: true;
  /**
   * R103.1 (2026-10-09) — "Cards in a player's deck ... may indicate
   * additional choices to be made while building the deck." Neeko, Blending
   * In: "If Neeko is in your deck, choose up to 3 different legends in
   * addition to your starting legend": the most legends a deck holding this
   * card may choose (`Deck.extraLegends`). Deck building reads it; in play the
   * card's own effect reads what was chosen (`PlayerState.chosenLegends`).
   */
  legendChoices?: number;
  /**
   * R133.8 — "Categories that may apply to game objects of multiple types.
   * They are listed after a card's type." R133.8.a: they have no innate rules
   * meaning at all; they exist to be *referenced* — by R103.2.a.2's
   * Champion/Legend link (R133.8.b calls those Champion Tags), by R150's
   * Equipment tag, and by any card that says "your Mechs".
   *
   * Plain strings, because the set is open: 40-odd of them across regions,
   * species, factions and champion names.
   */
  tags?: string[];
  /**
   * R133.8.b — "Tags used to link Legends, Champion Units, and Signature
   * cards are known as Champion Tags", and R103.2.a.2 / R103.2.d.2 link by
   * those alone. Most Legends print only their champion's tag, so their
   * `tags` are their Champion Tags and this is omitted. Heart of the Tempest
   * prints Yordle beside Kennen: a Yordle is not thereby its champion, so it
   * names Kennen here.
   */
  championTags?: string[];
  abilities: Ability[];
  /**
   * The card's printed rules text, verbatim. The engine never reads it — the
   * `abilities` above are what it runs — but a player needs to see what a card
   * claims to do, and having both here means an authoring slip shows up as a
   * disagreement rather than staying invisible.
   */
  text?: string;
  keywords: Keyword[];
  /** Units only. Absent elsewhere; treated as 0. */
  might?: number;
  /**
   * R807.1.b / R814.1.b — the X in "Assault [X]" / "Shield [X]". Only read when
   * the matching keyword is present; a bare [Assault] is worth 1.
   */
  assault?: number;
  shield?: number;
  /** R809.1.b.2 — the Deflect Value. Omitted means 1 (R809.1.b.3). */
  deflect?: number;
  /** R823.1.c.3 — the Hunt Value. Omitted means 1 (R823.1.c.2). */
  hunt?: number;
  /** R831.1.c.2 (2026-10-09) — the Disarm Value. Omitted means 1 (R831.1.c.3). */
  disarm?: number;
  /**
   * R185.1 — "token" is an intrinsic category: a token can never stop being
   * one, and a card can never become one. R186.1 is what it buys us — a token
   * leaving the board ceases to exist rather than going to a trash.
   */
  isToken?: true;
  /**
   * R718.3/R718.4 — a gear's Effect Text and Might Bonus, which are what an
   * Attached card contributes to its Top-Most Card. Separate from `abilities`
   * because R718.2 makes the printed Rules Text Inactive while attached: the
   * two texts are never both live.
   */
  attachment?: {
    mightBonus?: number;
    keywords?: Keyword[];
    abilities?: Ability[];
    /** Brutalizer — "If this was attached to me this turn, I have an additional +2 [M]." */
    bonusIfAttachedThisTurn?: number;
    /** Rabadon's Deathcrown — "Your spells and abilities deal 3 Bonus Damage" (R712). */
    bonusDamage?: number;
    /**
     * Svellsongur — "copy that unit's text to this Equipment's effect text for
     * as long as this is attached to it": the unit's own abilities, again.
     */
    copiesHostText?: true;
    /**
     * Skyfall of Areion — "My hold effects are also conquer effects, and vice
     * versa." The unit's "when I hold" and "when I conquer" each answer both.
     */
    holdIsConquer?: true;
    /**
     * Shady Spectacles — the host becomes a copy of the unit chosen as this
     * was attached (`PermanentState.linkedCopy`), while it stays attached.
     */
    copiesLinkedUnit?: true;
  };
}

export interface RuneState {
  cardId: CardId;
  domain: Domain;
  exhausted: boolean;
}

/** Keywords the engine actually checks. Others exist; they get added as needed. */
/**
 * Keywords the engine checks. [Action] and [Reaction] are genuine keywords
 * (R806, R813) rather than a separate timing field.
 */
export type Keyword =
  | "ganking"
  | "tank"
  | "backline"
  | "action"
  | "reaction"
  /** R807 / R814 — passive keywords carrying a value; see `Characteristics`. */
  | "assault"
  | "shield"
  /** R816 — "at the start of my controller's Beginning Phase, kill this." */
  | "temporary"
  /**
   * R822 — a play permission plus a timing grant, not a combat keyword.
   * R822.4 makes having it a characteristic other cards can check, which is
   * why it lives here rather than as a bare ability.
   */
  | "ambush"
  /**
   * R811 — the prerequisite for the Hide action (R421), plus [Reaction] and a
   * free play once the card is facedown. R811.5.a (2026-10-09): "A facedown
   * card is not a card with Hidden", so the keyword is read off a card in a
   * hand, a trash, a deck or on the board, never off a facedown one.
   */
  | "hidden"
  /**
   * R805 — "As you play me, you may pay [1][C] as an additional cost. If you
   * do, I enter ready." A keyword rather than a written-out ability so that
   * granting it works.
   */
  | "accelerate"
  /** R809 — "Deflect [X]": a mandatory additional cost on opposing targeting. */
  | "deflect"
  /**
   * R823 — "when I Conquer or Hold, my controller gains X XP". A value
   * keyword like Assault and Shield: R823.2 sums granted Hunt Values rather
   * than making duplicates redundant.
   */
  | "hunt"
  /**
   * R831 (2026-10-09) — "Disarm X": "When I attack, give an enemy unit here
   * -X [M] this turn." A value keyword like Assault: R831.2 sums every
   * instance into one Disarm Value, and R831.1.d.1 has the unit trigger once
   * with that total (expanded in `abilitiesOf`, layers.ts).
   */
  | "disarm"
  /**
   * R821 — a Triggered Ability keyword on units. A Play Effect that equips one
   * of your Equipment to the unit for [A] less, ignoring the Equip ability's
   * usual timing. R821.2: it does nothing at all once the unit is on the board.
   */
  | "weaponmaster"
  /**
   * R819 — on Gear with Equip abilities. R819.1.d makes it short for two
   * things at once: "[Reaction]", and "when you play this, attach it to a Unit
   * you control". Both are derived rather than written per card.
   */
  | "quickDraw"
  /**
   * R817 — "When this is played, Predict 1." A Triggered Ability keyword on
   * permanents, expanded in `abilitiesOf` rather than written out per card so
   * that Forecaster's "your Mechs have [Vision]" grants the whole thing.
   */
  | "vision"
  /**
   * R825 — a Deck Constraint Permission, and the only keyword here that does
   * nothing at all during play (R825.4). It narrows R103.2.b's three copies to
   * one, so it is checked in `validateDeck` and nowhere else. It lives in this
   * union rather than as a deck-list flag because R825.5 makes having it a
   * characteristic other cards may check.
   */
  | "unique"
  /**
   * "This can't be countered" / "your spells and abilities can't be
   * countered." Read off the printed card rather than through the layers,
   * because a spell on the chain is not a permanent (R711).
   */
  | "uncounterable"
  /**
   * R830 (2026-10-09) — on Gear. R830.1.b makes it short for four things:
   * "This may be played or created to any battlefield" and "Play or create
   * this only to a battlefield" (`gearPlayLocations`, play.ts), "If this is
   * not a unit, it is not recalled in cleanups" (`runCleanup`, showdown.ts),
   * and "When an opponent holds here, kill this" (expanded in `abilitiesOf`,
   * layers.ts). R830.3: having it is a characteristic other cards check.
   */
  | "deploy";

/** R198 — the places permanents can be: each player's base, and each battlefield. */
export type Location =
  | { kind: "base"; player: PlayerId }
  | { kind: "battlefield"; id: CardId };

export function sameLocation(a: Location, b: Location): boolean {
  if (a.kind === "base" && b.kind === "base") return a.player === b.player;
  if (a.kind === "battlefield" && b.kind === "battlefield") return a.id === b.id;
  return false;
}

/**
 * R190 — control is binary and belongs to at most one player. Contested is a
 * temporary status applied when a unit arrives whose controller doesn't already
 * control the battlefield (R190.3.a).
 */
export interface BattlefieldState {
  cardId: CardId;
  controller: PlayerId | null;
  /** Who applied Contested — they gain Focus (R345) and are the Attacker (R464.2.c.1). */
  contestedBy: PlayerId | null;
  /**
   * R485.4.a — who brought it. Distinct from `controller`, which changes hands
   * all game: this never does. R652.2 is what needs it — a player leaving the
   * game takes the battlefield they contributed with them, and nothing else
   * records whose it was.
   */
  owner?: PlayerId;
  /**
   * R438 — the card this battlefield was before a token replaced it (Green
   * Father's Brush). R438.1.a keeps it the same Game Object, so the id stays
   * and only the card behind it changes; the Brush can swap it back.
   */
  replaced?: CardInstance;
}

/**
 * The three zones a card can be played from. R811.1.b and R108.3.d add the
 * last two to the obvious one, and cards ask which it was: Back Off's "if you
 * played this from your hand", Evelynn's "when you play me from face down".
 */
/** "banished": Void Burrower's "banish one, then play it" (see `playFromBanishment`). */
export type PlaySource = "hand" | "champion" | "facedown" | "trash" | "banished" | "mainDeck";

/**
 * R369 — a replacement waiting to intercede in damage. R437.1.b describes the
 * shape: "an amount of damage and the source of the damage it will affect, as
 * well as the timespan it will be relevant for."
 */
export interface DamageReplacement {
  id: string;
  /**
   * The card that made it. R372 lists the choices by their source, and no
   * printed card puts two damage replacements on one unit — two from the same
   * source would apply in creation order relative to each other.
   */
  sourceId: CardId;
  /** The unit it watches. Absent means every unit (Unyielding Spirit's "all"). */
  targetId?: CardId;
  /** R437.1.b.1's "[source]" — which damage qualifies. */
  from: "any" | "spellOrAbility";
  op:
    | { kind: "scale"; factor: number }
    /** R437.1.b.1.a's Prevent Value; "all" is R437.1.b.1.b's infinite. */
    | { kind: "prevent"; amount: number | "all" };
  duration: Duration;
  /** Counter Strike — "**The next time** that unit would be dealt damage": one use. */
  once?: true;
}

/** R464.2.c.3 — which side of a combat a unit is on. */
export type Designation = "attacker" | "defender";

/** Runtime state a card only has once it's a permanent on the board — doesn't exist while the card is in hand/deck. */
export interface PermanentState {
  cardId: CardId;
  controller: PlayerId;
  /**
   * R56 — a killed card goes to its *owner's* trash, which is not always its
   * controller. R183 defines a token's owner as whoever controlled the effect
   * that created it. Absent means owner and controller are the same.
   */
  owner?: PlayerId;
  exhausted: boolean;
  location: Location;
  /** R142 — marked damage, cleared by healing. Lethal at or above Might. */
  damage: number;
  /**
   * R323.2 — Attacker/Defender, assigned while a combat is in progress at this
   * unit's battlefield and removed when combat ends (R466.7.a). Assault and
   * Shield key off this rather than off "is a combat happening".
   */
  designation?: Designation;
  /**
   * R356.2.b — whether an optional additional cost was paid to play this.
   * R205 is why it is recorded rather than re-derived: a later "if you paid
   * the additional cost" clause checks whether the game action happened.
   */
  paidAdditionalCost?: true;
  /**
   * R355.1 — what the costs of playing this named (a "kill a friendly unit"
   * or "return a friendly gear to its owner's hand" additional cost), in the
   * order they were paid. Spirit of the Forge reads the Energy cost of the
   * gear it returned from its play effect; those objects are off the board by
   * then, so only their ids are kept (R711: read as printed).
   */
  paidWith?: CardId[];
  /** Which zone this was played from — see `PlaySource`. */
  playedFrom?: PlaySource;
  /** R718 — the Top-Most Card this is Attached to, if any (R434). */
  attachedTo?: CardId;
  /**
   * R719.5 — the unit this was attached to when that unit died. The Zero
   * Drive's "[Deathknell] — Banish me" banishes the unit *with this*, and by
   * the time the Deathknell resolves the two are no longer attached.
   */
  detachedFrom?: CardId;
  /**
   * R426.1.b / R702.3 — a unit has at most one Buff counter, worth +1 Might
   * (R703). Buffing an already-buffed unit does nothing at all (R426.1.c).
   */
  buffed?: true;
  /**
   * Brutalizer — attached to something this turn (R434). Cleared in the
   * Expiration Step with the other "this turn" state.
   */
  attachedThisTurn?: true;
  /**
   * Kayn, Unleashed and Yasuo, Windrider — how many times this unit has moved
   * this turn. Counted as the events are scanned (tasks.ts), cleared in the
   * Expiration Step.
   */
  movesThisTurn?: number;
  /** The List — the tag named as it was played. */
  namedTag?: string;
  /** Cursed Sarcophagus — the cards banished with this. */
  banishedWith?: CardId[];
  /**
   * Affectionate Poro — "if I haven't been dealt damage this turn". Combat
   * heals its survivors, so the marked damage alone cannot answer it.
   */
  damagedThisTurn?: true;
  /**
   * R142.4.c — whose damage is marked on this unit. Elder Dragon's "Any
   * amount of your damage is enough to kill enemy units" alters Lethal Damage
   * only "for enemy units that have damage marked by you". Cleared with the
   * damage itself.
   */
  damagedBy?: PlayerId[];
  /**
   * Immortal Phoenix — "When you kill a unit with a spell". Who controlled
   * the spell that made this unit's damage lethal (or killed it outright), and
   * the damage it carried then; the kill reports it only while that still
   * matches, so later healing or other damage voids it.
   */
  spellLethal?: { player: PlayerId; damage: number };
  /**
   * Buffs beyond the first, for a unit that "can have any number of buffs"
   * (Lee Sin, Ascetic — the card overrides R426.1.b). Each is worth what the
   * first is (R703); spending a buff spends one of these first.
   */
  extraBuffs?: number;
  /**
   * R423 — binary, and cleared in the end-of-turn cleanup (R423.1.a.2). A
   * stunned unit contributes no Might to combat damage (R423.1.b) but still
   * needs its full Might in damage to die (R423.1.c).
   */
  stunned?: true;
  /**
   * R441.1.a — "Empowered is a binary state. A Game Object is Empowered or it
   * isn't." R441.1.b forbids Empowering one that already is, which is what
   * R827.1.c.1's "play only if not Empowered" enforces at the ability.
   *
   * A status on the permanent rather than a modifier with a duration: R441.2
   * calls it "a state for Game Objects on the board", and nothing expires it.
   */
  empowered?: true;
  /**
   * Kayle, Justified — "I can be [Empowered] up to three times." The card
   * overrides R441.1.a's binary status, so how many times is counted here.
   * Absent with `empowered` set reads as once; Disempowering (R442) clears it.
   */
  empowerCount?: number;
  /** Fallen Feline — the spell named as it was played. */
  namedSpell?: string;
  /**
   * Shady Spectacles — "As this is attached to a unit, choose another friendly
   * unit. The equipped unit becomes a copy of that unit for as long as this is
   * attached to it." On the gear: the unit it went onto, and the one chosen.
   */
  linkedCopy?: { host: CardId; of: CardId };
  /**
   * R832.1.c (2026-10-09) — what was shown off as this was played, noted as
   * it entered (R205: a later "if you showed off" asks whether the game
   * action happened). Its "When you play me" trigger carries a copy on the
   * chain, so the answer outlives the permanent.
   */
  shownOff?: ShownOff;
}

/**
 * R832.1.d.1 (2026-10-09) — "The information referenced in this way is
 * checked when the card/s in question are shown off during finalization. Any
 * later changes to the shown off objects will not be considered." So what a
 * [Show Off] showed is kept as a snapshot of its characteristics at that
 * moment, not as a pointer to the object: Primordial Roar deals the Might the
 * unit had then, whatever became of it since.
 */
export interface ShownOff {
  cardId: CardId;
  /** Revealed from the hand (R425), or picked among friendly objects on the board. */
  from: "hand" | "board";
  name: string;
  type: CardType;
  /** Might as it stood (R710 on the board, printed in hand); absent for a non-unit. */
  might?: number;
  /** Energy cost, and Power cost as a count of pips of any Domain, [A] included. */
  energy: number;
  power: number;
  tags: string[];
  keywords: Keyword[];
}

export interface PlayerState {
  id: PlayerId;
  /** Index 0 is the top of the deck (the next card drawn). */
  mainDeck: CardId[];
  hand: CardId[];
  trash: CardId[];
  /** R108.6 — removed from play in a harder-to-recover way than the trash. */
  banished: CardId[];
  /** Index 0 is the top of the rune deck (the next rune channeled). */
  runeDeck: CardId[];
  /** Runes on the board, in the order they were channeled (oldest first). */
  runes: CardId[];
  runePool: RunePool;
  points: number;
  /** R470 — a battlefield may only be scored once per turn per player. */
  scoredThisTurn: CardId[];
  /**
   * R728–733 — XP. A plain number on the player: gained and spent (R730),
   * public (R729.2), unbounded (R733), and explicitly not a Game Object
   * (R731), so nothing can target or exhaust it.
   */
  xp: number;
  /** Sivir, Mercenary — Power spent on costs this turn (pips of any domain). */
  powerSpentThisTurn?: number;
  /** Frigid Jewel — the cards drawn this turn, in draw order. */
  drawnThisTurn?: CardId[];
  /**
   * Jhin, Meticulous Killer — "if you've spent [4] or more to play a spell
   * this turn": the most Energy paid to play any one spell this turn.
   */
  spellEnergyPeakThisTurn?: number;
  /**
   * R107.4 — the Champion Legend, which cannot be removed or moved from its
   * zone (R107.4.d). Null only in hand-built test boards.
   */
  legend: CardId | null;
  /**
   * R107.4.c makes the Champion Legend a Game Object, and a Legend's abilities
   * are commonly paid for by exhausting it (Gloomist: "you may exhaust me to
   * draw 1"). It is not a permanent, so the flag lives on the player.
   */
  legendExhausted?: boolean;
  /**
   * R441 — the Empowered status, when it is the Legend wearing it. Rogue
   * Assassin prints [Empower], and R107.4.c makes the Champion Legend a Game
   * Object like any other — but it has no permanent, so the status lives here
   * for the same reason `legendExhausted` does.
   */
  legendEmpowered?: boolean;
  /**
   * R108.3 — the Chosen Champion. It starts here and is *playable from here*
   * (R108.3.d), which makes it a permanently available extra card rather than
   * an inert marker. Null once played, or in hand-built test boards.
   */
  champion: CardId | null;
  /**
   * R108.3 — which card was set aside as the Chosen Champion, kept after it
   * leaves the zone: Hallowed Tomb returns "your Chosen Champion" from the
   * trash, and once played `champion` no longer says which card that was.
   */
  chosenChampion?: CardId;
  /**
   * R103.1 (2026-10-09) — the legends this player chose while building their
   * deck, for a card that asks for the choice (Neeko, Blending In: "choose up
   * to 3 different legends in addition to your starting legend"). One list
   * for the deck, whatever the number of copies (radiance-rules-update.md).
   * They are in no zone: "they don't exist at all" until an effect adds one
   * to the Legend Zone (`addedLegends`), so this is only the list of what may
   * be created (R440.3.c, 2026-10-09). Private to their owner until added (view.ts).
   */
  chosenLegends?: CardId[];
  /**
   * R107.4.d.1 (2026-10-09) — "Some effects may add a legend card or token to
   * the Legend Zone. These legends are not Champion Legends." Each stands in
   * the Legend Zone beside `legend` and is a legend in every respect; read
   * them all with `legendsOf`.
   */
  addedLegends?: AddedLegend[];
}

/**
 * R107.4.d.1 (2026-10-09) — a legend an effect added to a Legend Zone. Like
 * the Champion Legend it is no permanent (R175), so its statuses are kept
 * here the way `legendExhausted` and `legendEmpowered` keep the Champion
 * Legend's on the player.
 */
export interface AddedLegend {
  cardId: CardId;
  /**
   * R440.3.b (2026-10-09) — "If the effect specifies a Game Object is Created for a
   * specific duration, it exists while that duration is ongoing, and ceases
   * to exist once that duration ends." Neeko's "while I'm on the board": the
   * permanent whose leaving ends it (`forgetObjects`, leave.ts).
   */
  whileOnBoard: CardId;
  /** R174.2.b (2026-10-09) — "They will be Created ready unless the effect specifies otherwise." */
  exhausted: boolean;
  /** R441 — the Empowered status, as `legendEmpowered` is for the Champion Legend. */
  empowered: boolean;
}

/**
 * R107.3 — a card in a battlefield's Facedown Zone. R421.3 makes the *effect
 * that put it there* define what may be done with it; everything here is
 * [Hidden]'s version of that (R811.1.b).
 */
export interface FacedownCard {
  cardId: CardId;
  /** R107.3.c — must also control the associated battlefield. */
  controller: PlayerId;
  /** R811.1.b — playable "beginning on the next turn", so which one this was. */
  hiddenOnTurn: number;
}

/**
 * R107.3.b — "Each Facedown Zone has a maximum occupancy of one card."
 * R107.3.b.1 (2026-10-09): "The maximum occupancy of a Facedown Zone can
 * increase or decrease" (Bushwhack Trap); `facedownCapacity` in hidden.ts is
 * the number as it stands for one battlefield, and this is where it starts.
 */
export const FACEDOWN_CAPACITY = 1;

export interface GameState {
  turn: TurnState;
  /**
   * R483 — which Mode of Play this is. It fixes the Victory Score (R483.3) and
   * the First Turn Process (R483.7), both of which the engine has to read
   * during a game rather than only at setup.
   */
  mode: ModeId;
  /**
   * R194.3.a — "Some game modes or card effects may alter the Victory Score."
   * The mode sets the number; this is what cards have added to it. Aspirant's
   * Climb is the one that does: "Increase the points needed to win the game
   * by 1."
   */
  victoryScoreBonus?: number;
  /**
   * R115.1 — "Turn Order is established as a repeating set of the players."
   * This is the authority on who is in the game and in what sequence; the
   * `PlayerId` type only says who could be. Everything that used to iterate
   * `["p1", "p2"]` iterates this instead, so a mode with three or four seats
   * needs no further permission.
   */
  turnOrder: PlayerId[];
  /**
   * Partial because a Duel has no p3. An unseated id is absent rather than
   * empty: a blank `PlayerState` would be a lie that `viewOf` would then ship
   * to the client. Read through `seatOf`, which says so out loud.
   */
  players: Partial<Record<PlayerId, PlayerState>>;
  cards: Record<CardId, CardInstance>;
  permanents: Record<CardId, PermanentState>;
  runes: Record<CardId, RuneState>;
  battlefields: Record<CardId, BattlefieldState>;
  /** Battlefields in play, in a stable display order. */
  battlefieldOrder: CardId[];
  /**
   * R107.3 — the Facedown Zone of each battlefield, keyed by battlefield id.
   * A zone of its own rather than a field on BattlefieldState: R107.3.e says a
   * Facedown Zone is not a location, and R107.3.f makes it a public zone whose
   * contents are private.
   */
  facedown: Record<CardId, FacedownCard>;
  /**
   * R107.3.b.1 (2026-10-09) — the cards in a Facedown Zone past its first,
   * keyed by battlefield id, in the order they were hidden. Bushwhack Trap's
   * "that player may hide an additional card here" is the one thing that
   * raises a zone's maximum occupancy, so this is absent in every game
   * without one and `facedown` keeps its one-card shape for everything that
   * only asks whether a zone is occupied. A battlefield is listed here only
   * while it also has a card in `facedown` (taking the first card out moves
   * the next one up, see `clearFacedown`), and R107.3.c gives every card in
   * one zone the same controller. Walk both with `everyFacedown` (hidden.ts).
   */
  facedownExtra?: Record<CardId, FacedownCard[]>;
  /**
   * R812.1.c — which cards each player has *finalized* this turn. [Legion] asks
   * whether "a card different than the one with the Legion ability has been
   * Finalized by you on the same turn", so it is the list, not a count, that
   * answers it. Cleared as each turn opens.
   */
  playedThisTurn: Partial<Record<PlayerId, CardId[]>>;
  /**
   * R383.3.e — "Some Triggered Abilities will trigger 'once each turn'."
   * R383.3.e.1: once it has fired that many times, it does not trigger at all,
   * so the count has to be kept. Keyed by source and the ability's position in
   * its own rules text; cleared as each turn opens.
   */
  triggeredThisTurn: Record<string, number>;
  /**
   * Astral Heron — "your **next** card costs [2][A][A] less". A discount with
   * a lifetime of its own rather than a passive on the card being reduced, so
   * it waits here until the next card that player plays consumes it.
   */
  /** `cardType`: Raging Firebrand's "the next **spell**" waits for one of that type. */
  pendingDiscounts: { player: PlayerId; reduce: Cost; cardType?: CardType }[];
  /**
   * R424.1.a — "Revealed is a temporary state and is not a zone." The cards
   * stay where they are (R424.1.a.2); this is only the note that everyone has
   * seen them, and R424.1.a.3 makes it last "until the resolution of that
   * spell or ability finishes", which is where it is cleared.
   */
  revealed: CardId[];
  /**
   * R369.2 — "Preventing Damage is a replacement effect." These are the ones
   * with a lifetime, made by a spell rather than printed on a permanent:
   * Lotus Trap's "double all damage that would be dealt to it this turn",
   * Unyielding Spirit's "prevent all spell and ability damage this turn".
   */
  damageReplacements: DamageReplacement[];
  showdown: ShowdownState | null;
  winner: PlayerId | null;
  /** R327 — LIFO; last entry resolves first. Empty means an Open State. */
  chain: ChainItem[];
  /** Who may act while the chain is up. Null outside a chain. */
  priority: PlayerId | null;
  /** R339 — the chain resolves once every player has passed in sequence. */
  priorityPasses: number;
  /** A choice the engine is waiting on; blocks everything else while set. */
  pending: PendingDecision | null;
  /**
   * R319/R334 — outstanding work, drained before priority is awarded or any
   * chain item resolves. Empty whenever the game is waiting on a player.
   */
  tasks: Task[];
  /**
   * Continuous effects with a lifetime of their own, rather than ones read live
   * off a permanent. Amounts here are already snapshotted (R477.3.b).
   */
  modifiers: Modifier[];
  /** Bumped for each token created, so minted ids stay deterministic. */
  tokensCreated: number;
  /**
   * R317.1.a — effects scheduled to fire at a later moment, as opposed to
   * modifiers, which merely stop applying at one.
   */
  delayed: DelayedEffect[];
  /**
   * Piltover Enforcer — "if you assigned 3 or more excess damage": the damage
   * each player assigned past lethal (R142.4.b) in the last combat here,
   * noted as it is assigned and cleared when the turn changes.
   */
  lastCombatExcess?: { battlefieldId: CardId; byPlayer: Record<string, number> } | undefined;
  /** Virtuoso — the spells banished "with" each source (R395's linked abilities). */
  banishedWith?: Record<CardId, CardId[]>;
  /**
   * Blind Fury — a spell one player holds and plays that another owns: when
   * it leaves the chain it goes to its owner's trash (R359.3.d), not its
   * controller's. Absent for every card played by its owner.
   */
  spellOwners?: Record<CardId, PlayerId>;
  /**
   * R734-738 — Additional Turns ("take a turn after this one", Time Warp),
   * the next one first. R737: they do not change the Turn Order; R738's
   * second example has a later insertion go ahead of an earlier one.
   */
  extraTurns?: PlayerId[];
  /**
   * R737 — "after that turn is completed … the queue will proceed with its
   * previously queued turns": whose regular turn comes once the Additional
   * Turns are done. Noted as the first one starts.
   */
  resumeAfterExtraTurns?: PlayerId;
  /**
   * R709 — the Might each unit on the board was last seen with, so that a
   * unit "becoming Mighty" (or Renekton, Brute reaching 10) is found by
   * comparing, whatever changed the number. Kept by `observeMight`
   * (mighty.ts); absent until a state is first looked at.
   */
  mightSeen?: Record<CardId, number>;
  /**
   * Ahri, Confident — what each player's static passives were last seen
   * taking off each unit's Might, so that one *beginning* to (a unit stunned
   * beside Leona, Zealot) is found by comparing. Kept by `observeMight`
   * beside `mightSeen`; absent while no passive is reducing anything.
   */
  reductionsSeen?: Record<CardId, Partial<Record<PlayerId, number>>>;
}

/**
 * The `PlayerState` for a seated player. Throws for one who is not in this
 * game, which is a programming error rather than a game state: `turnOrder`
 * is the list of who can be asked for.
 */
export function seatOf(state: GameState, playerId: PlayerId): PlayerState {
  const player = state.players[playerId];
  if (player === undefined) {
    throw new Error(`no player ${playerId} in this game`);
  }
  return player;
}

/**
 * Every legend in a player's Legend Zone: their Champion Legend first, then
 * any an effect has added (R107.4.d.1, 2026-10-09). The one way to ask "which
 * legends does this player have", so a legend Neeko added is read wherever
 * the Champion Legend is.
 */
export function legendsOf(state: GameState, playerId: PlayerId): CardId[] {
  const seat = state.players[playerId];
  return seat === undefined ? [] : legendsIn(seat);
}

/** `legendsOf`, for a caller that already holds the seat. */
export function legendsIn(seat: PlayerState): CardId[] {
  const added = seat.addedLegends ?? [];
  if (added.length === 0) return seat.legend === null ? [] : [seat.legend];
  return [...(seat.legend === null ? [] : [seat.legend]), ...added.map((legend) => legend.cardId)];
}

/**
 * Whose Legend Zone `cardId` stands in, if it is a legend in one. That player
 * controls it (R191.1; R440.4.a for a legend that was Created).
 */
export function legendSeat(state: GameState, cardId: CardId | undefined): PlayerId | undefined {
  if (cardId === undefined) return undefined;
  return state.turnOrder.find((id) => {
    const seat = state.players[id];
    return seat !== undefined && (seat.legend === cardId || (seat.addedLegends ?? []).some((legend) => legend.cardId === cardId));
  });
}

/** Whether the legend `cardId` is exhausted (R414). False for anything that is no legend in a Legend Zone. */
export function legendExhausted(state: GameState, cardId: CardId): boolean {
  const owner = legendSeat(state, cardId);
  const seat = owner === undefined ? undefined : state.players[owner];
  if (seat === undefined) return false;
  if (seat.legend === cardId) return seat.legendExhausted === true;
  return (seat.addedLegends ?? []).some((legend) => legend.cardId === cardId && legend.exhausted);
}

/** Whether the legend `cardId` is Empowered (R441). */
export function legendEmpowered(state: GameState, cardId: CardId): boolean {
  const owner = legendSeat(state, cardId);
  const seat = owner === undefined ? undefined : state.players[owner];
  if (seat === undefined) return false;
  if (seat.legend === cardId) return seat.legendEmpowered === true;
  return (seat.addedLegends ?? []).some((legend) => legend.cardId === cardId && legend.empowered);
}

/**
 * The state with the legend `cardId` exhausted or readied, Empowered or not.
 * The Champion Legend keeps its statuses on the player (R107.4.c); an added
 * legend keeps its own. Returns the same state for anything that is no legend.
 */
export function withLegendStatus(
  state: GameState,
  cardId: CardId,
  status: { exhausted?: boolean; empowered?: boolean },
): GameState {
  const owner = legendSeat(state, cardId);
  const seat = owner === undefined ? undefined : state.players[owner];
  if (owner === undefined || seat === undefined) return state;
  const next: PlayerState =
    seat.legend === cardId
      ? {
          ...seat,
          ...(status.exhausted !== undefined ? { legendExhausted: status.exhausted } : {}),
          ...(status.empowered !== undefined ? { legendEmpowered: status.empowered } : {}),
        }
      : {
          ...seat,
          addedLegends: (seat.addedLegends ?? []).map((legend) =>
            legend.cardId === cardId
              ? {
                  ...legend,
                  exhausted: status.exhausted ?? legend.exhausted,
                  empowered: status.empowered ?? legend.empowered,
                }
              : legend,
          ),
        };
  return { ...state, players: { ...state.players, [owner]: next } };
}

/**
 * Narrows a chosen id to a player who is actually in this game.
 *
 * `PlayerId` is structurally a `CardId`, which is what lets a card target a
 * player at all (ROADMAP §6c) — so an effect that reads a target back has to
 * ask whether it named a seat. This used to be written inline as
 * `id !== "p1" && id !== "p2"`, which stopped being a narrowing and started
 * being a silent two-player restriction the moment a third seat existed: a
 * discard aimed at p3 did nothing at all, and the compiler had no way to say
 * so, because it is a comparison rather than a type.
 */
export function isSeated(
  state: GameState,
  id: CardId | undefined,
): id is PlayerId {
  return state.turnOrder.some((seat) => seat === id);
}

/** R812.1.c — what this player has finalized this turn; nothing, by default. */
export function playedBy(state: GameState, playerId: PlayerId): CardId[] {
  return state.playedThisTurn[playerId] ?? [];
}

/**
 * R115.1.c — "The Turn Order generates a looping queue of turns", so the next
 * player wraps around the end. In a Duel this is the opponent; with three
 * seats it is not, which is the whole reason this is not a flip.
 */
export function nextInTurnOrder(
  state: GameState,
  playerId: PlayerId,
): PlayerId {
  const at = state.turnOrder.indexOf(playerId);
  if (at === -1) throw new Error(`no player ${playerId} in this game`);
  return state.turnOrder[(at + 1) % state.turnOrder.length]!;
}

/**
 * R483.2.b — a mode defines "the number of opponents", and only a Duel makes
 * that one. Everyone seated who is not this player, in turn order.
 */
export function opponentsOf(state: GameState, playerId: PlayerId): PlayerId[] {
  return state.turnOrder.filter((id) => id !== playerId);
}

/**
 * Turn order rotated to start at `playerId` — R303.2.a sequences everything
 * simultaneous this way, "starting with the current Turn Player".
 */
export function turnOrderFrom(
  state: GameState,
  playerId: PlayerId,
): PlayerId[] {
  const at = state.turnOrder.indexOf(playerId);
  if (at === -1) return [...state.turnOrder];
  return [...state.turnOrder.slice(at), ...state.turnOrder.slice(0, at)];
}

/** R56 / R183 — where a card goes when it leaves the board. */
/** R178.3 — whether a card is of this type, as either of its types. */
export function cardIsType(card: CardInstance | undefined, type: CardType | undefined): boolean {
  return card !== undefined && type !== undefined && (card.type === type || card.alsoType === type);
}

export function ownerOf(permanent: PermanentState): PlayerId {
  return permanent.owner ?? permanent.controller;
}

/** Every permanent at a location, in insertion order. */
export function permanentsAt(
  state: GameState,
  location: Location,
): PermanentState[] {
  return Object.values(state.permanents).filter((permanent) =>
    sameLocation(permanent.location, location),
  );
}

export function permanentsControlledBy(
  state: GameState,
  playerId: PlayerId,
): PermanentState[] {
  return Object.values(state.permanents).filter(
    (permanent) => controllerOf(state, permanent.cardId) === playerId,
  );
}
