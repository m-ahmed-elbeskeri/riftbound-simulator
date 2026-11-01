import { controllerOf, isUnit, keywordsOf, mightOf, tagsOf } from "./layers.js";
import { legendEmpowered, legendSeat, opponentsOf, permanentsAt, playedBy, seatOf, cardIsType } from "./state.js";
import { victoryScore } from "./scoring.js";
import type {
  CardId,
  CardType,
  GameState,
  Keyword,
  Location,
  PlayerId,
  PlaySource,
  ShownOff,
} from "./state.js";

/**
 * A yes/no question a card asks about the board. Deliberately a short list of
 * concrete questions rather than an expression language: every entry here is
 * one a printed card actually asks, and the card is named beside it.
 */
export type Condition =
  /** Vex, Apathetic — "while I'm at a battlefield"; Sona, Harmonious — "if I'm at a battlefield". */
  | { kind: "sourceAtBattlefield" }
  /**
   * The negation of another condition. Loyal Poro — "If I **didn't** die
   * alone": R383.2.a.1's gate, written as the opposite of Lonely Poro's.
   */
  | { kind: "not"; of: Condition }
  /**
   * LeBlanc, Fragmented — "If it's your Beginning Phase"; Shard of Undoing —
   * "during your Beginning Phase" (R315.2). The turn player's own phase.
   */
  | { kind: "yourBeginningPhase" }
  /**
   * Undying Loyalty — "if you choose a Bird, Cat, Dog, or Poro": whether the
   * card chosen at `targetIndex` carries any of `tags` (printed, R711, since
   * the choice is a card in the trash).
   */
  | { kind: "targetTagged"; tags: string[]; targetIndex: number }
  /** Kinkou Initiate — "if your other units have total Might 5 or more". */
  | { kind: "totalMight"; of: "otherFriendlyUnits"; atLeast: number }
  /**
   * En Garde — "if it is the only unit you control there" (`target`,
   * `friendly`); Kha'Zix, Mutating Horror — "if an enemy unit is alone here"
   * (`source`, `enemy`).
   */
  | {
      kind: "aloneThere";
      subject: "source" | "target";
      units: "friendly" | "enemy";
      targetIndex?: number;
    }
  /**
   * R812.1.c — [Legion]: "as long as a card different than the one with the
   * Legion ability has been Finalized by you on the same turn". Noxus Hopeful.
   */
  | { kind: "legion" }
  /**
   * R205 — "the later instruction checks whether the game action was
   * performed, not whether a cost was paid". Pyke, Dockside Butcher's "if you
   * paid the additional cost"; Rampage's the same.
   */
  | { kind: "paidAdditionalCost" }
  /** R728 — "[Level N]" and anything else gated on a player's XP. */
  /** `below`: Master Yi, Unstoppable's tiers, each "instead" of the one before. */
  | { kind: "hasXP"; atLeast: number; below?: number }
  /**
   * R441.1.b / R827.1.c.1 — "an Empowered Game Object can not be Empowered",
   * which the [Empower] keyword spells out as "Play only if not Empowered".
   */
  | { kind: "notEmpowered" }
  /** Helm of Suppression — "if this is [Empowered], they cost [2] more instead". */
  | { kind: "empowered" }
  /** Mystic Vortex — "during showdowns here"; Vex, Cheerless — "while I'm in combat". */
  | { kind: "inShowdown"; here?: true }
  /**
   * R424.1.a.1 — "other cards … can reference the act of being Revealed".
   * "Then if you revealed a Bird, Cat, Dog, or Poro, do this: …" asks by tag;
   * "if it's a unit" asks by type. Both read the cards revealed so far by the
   * spell that is resolving (R424.1.a.3).
   */
  | { kind: "revealed"; type?: CardType; tag?: string }
  /**
   * Back Off — "If you played this from your hand, draw 1"; Evelynn,
   * Entrancing — "When you play me from face down". R811.3 is what makes the
   * question worth asking: a [Hidden] card may always be played normally
   * instead, so the same card arrives by two routes.
   */
  | { kind: "playedFrom"; zone: PlaySource }
  /** Evelynn, Entrancing — "…on your turn". */
  | { kind: "yourTurn" }
  /**
   * Evelynn, Entrancing — "when you play me from face down **on your turn**".
   * R383.2.a.1 allows a whole conditional statement, not just one clause.
   */
  | { kind: "all"; of: Condition[] }
  /** Xin Zhao, Vigilant — "if you have two or more other units in your base". */
  /** `tag`: Poro Herder — "if you control a Poro". */
  | {
      kind: "controlsOtherUnits";
      atLeast: number;
      tag?: string;
      /** Xin Zhao, Vigilant — "other units **in your base**". */
      inBase?: true;
    }
  /**
   * Blood Money — "If it was an **enemy** unit … If it was a **friendly**
   * unit …": whose the chosen unit is, asked before the effect removes it.
   */
  | { kind: "targetController"; who: "friendly" | "enemy"; targetIndex?: number }
  /**
   * Unsung Hero — "[Deathknell] — If I was [Mighty]": the source's Might as it
   * died (R323.4 notes it), or as it stands while it is still on the board.
   */
  | { kind: "sourceMightAtLeast"; amount: number }
  /**
   * R194.3 — "within X points of the Victory Score", printed on five cards as
   * a check on how close the game is to ending. `who` is which score is being
   * measured: Corrupted Dragon reads its controller's, Leona, Zealot and
   * Poppy, Paragon read whether *any* opponent is that close.
   */
  | { kind: "nearVictory"; who: "you" | "anyOpponent"; within: number }
  /**
   * Fiora, Peerless — "When I attack or defend **one on one**". R323.2 hands
   * every unit at the battlefield its designation at once, so by the time the
   * trigger is gated the combat is known: exactly one attacking unit and
   * exactly one defending unit there, the source being one of them.
   */
  | { kind: "oneOnOne" }
  /**
   * Existential Dread — "[Stun] an attacking enemy unit. **If it's already
   * stunned**, return it to its owner's hand instead." R423.1.a's binary
   * status, asked of the chosen unit as the spell resolves.
   */
  | { kind: "targetStunned"; targetIndex?: number }
  /**
   * Lacerate — "Then kill it **if it has 3 [M] or less**." Asked of the
   * chosen unit's Might as it stands on resolution (R710), after anything the
   * spell itself did first.
   */
  | { kind: "targetMight"; atMost: number; targetIndex?: number }
  /** Loose Cannon — "if you have one or fewer cards in your hand". */
  | { kind: "handSize"; atMost: number; atLeast?: number }
  /**
   * Might of Demacia — "if you have 4+ units **at that battlefield**": the
   * battlefield the triggering event happened at (`eventLocation`).
   */
  | { kind: "friendlyUnitsAtEvent"; atLeast: number }
  /** Sunken Temple — "When you conquer here **with one or more [Mighty] units**" (R708). */
  | { kind: "friendlyMightyAtEvent" }
  /** Emperor of the Sands — "Use only if you've played an Equipment this turn." */
  | { kind: "playedEquipmentThisTurn" }
  /** Monch — "If an opponent controls a stunned unit". */
  | { kind: "opponentControlsStunned" }
  /** Affectionate Poro — "if I haven't been dealt damage this turn". */
  | { kind: "sourceUndamaged" }
  /** Crumbling Sands — "if an opponent has played **another** spell this turn". */
  | { kind: "opponentPlayedOtherSpell"; targetIndex: number }
  /** Siphoning Strike, Tomb-Raider Barbara — "If you control 7 or more runes". */
  | { kind: "runesAtLeast"; count: number }
  /** Renekton, Rage Fueled — "if you control 4 or fewer runes". */
  | { kind: "runesAtMost"; count: number }
  /** Cosmic Vista — "if your Rune Deck is empty" (R103.4: the twelve not yet channeled). */
  | { kind: "runeDeckEmpty" }
  /** Forsaken Baccai, Oasis Raider — "If you control fewer runes than an opponent". */
  | { kind: "fewerRunesThanOpponent" }
  /** Shadow Assassin — "if you have a card with my name in your trash". */
  | { kind: "ownNameInTrash" }
  /** Vex, Cheerless — "While I'm in combat". */
  | { kind: "sourceInCombat" }
  /** Crescent Guardian — "If you've played a spell this turn". */
  | { kind: "playedSpellThisTurn" }
  /**
   * Jhin, Meticulous Killer — "If you've spent [4] or more to play a spell
   * this turn": on one spell, read off the player's tally.
   */
  | { kind: "spentOnSpellThisTurn"; atLeast: number }
  /** Gutter Palace — "exactly 4 units at battlefields": your units, at any battlefield. */
  | { kind: "friendlyUnitsAtBattlefields"; exactly: number }
  /** Smoke and Mirrors — "If at least one of them has [Temporary]". */
  | { kind: "anyTargetHasKeyword"; keyword: Keyword; indices: number[] }
  /** Yasuo, Windrider — "The third time I move in a turn": exactly this many moves. */
  | { kind: "sourceMovesThisTurn"; count: number }
  /** Viktor, Innovator — "When you play a card on an opponent's turn". */
  | { kind: "opponentsTurn" }
  /** Shen, Scourge of Shadows — "if there is exactly one other unit you control here". */
  | { kind: "friendlyOthersHere"; count: number }
  /**
   * Jarvan IV, Martial Paragon — "if there is a friendly gear with [Deploy]
   * here": permanents of `cardTypes` the controller controls where the source
   * stands (or stood, R323.4), the source itself never counted. `withKeyword`
   * is read through the layers (R830.3, 2026-10-09). `atLeast` defaults to 1.
   */
  | { kind: "friendlyHere"; cardTypes: CardType[]; atLeast?: number; withKeyword?: Keyword }
  /**
   * Resource Extractor — "At the end of your turn, **if you control this
   * battlefield**": the battlefield the source stands at (or the source, when
   * it is the battlefield) is controlled by this ability's controller (R190).
   * A gear with [Deploy] stays put through control changes, so the two can
   * differ.
   */
  | { kind: "controlsSourceBattlefield" }
  /** Tomb-Raider Barbara — "If it's [Empowered]". */
  | { kind: "targetEmpowered"; targetIndex: number }
  /**
   * Shock Blast — "if you control something that's [Empowered]". R441.2's
   * status on any permanent you control, or on your Champion Legend (R107.4.c).
   */
  | { kind: "controlsEmpowered" }
  /**
   * Swain, Visionary — "if you've played a non-token unit … this turn";
   * Jayce, Brilliant Inventor — "the **first** time you play a non-token gear
   * each turn" (`exactly: 1`, asked as that gear's play triggers, when it is
   * already on the list). Counts R812.1.c's finalized cards by printed type.
   */
  | { kind: "playedTypeThisTurn"; cardType: CardType; nonToken?: true; atLeast?: number; exactly?: number }
  /** Ol' Poro — "on your first, second, or third turns": your own turns, counted. */
  | { kind: "ownTurnAtMost"; count: number }
  /** Kayle, Justified — the source has been [Empowered] fewer than `count` times. */
  | { kind: "empoweredFewerThan"; count: number }
  /**
   * Keeper of Law — "if you control a battlefield with exactly two units
   * there": units of either side, at a battlefield the controller holds.
   */
  | { kind: "controlsBattlefieldWithUnits"; exactly: number }
  /** Hungry Wolf — "if you've chosen an enemy unit this turn", by anything you control. */
  | { kind: "choseEnemyUnitThisTurn" }
  /** Shadow — "If you play me to a battlefield": where it is entering. */
  | { kind: "enteringAtBattlefield" }
  /**
   * The Exile — "Units you play **to battlefields you control** enter
   * ready": where the unit is entering is a battlefield this condition's
   * controller controls (R190), read as it enters, before its own arrival
   * contests anything.
   */
  | { kind: "enteringAtControlledBattlefield" }
  /** Shadow Watcher — "If a friendly unit died during your Beginning Phase this turn". */
  | { kind: "friendlyDiedInBeginningPhase" }
  /** Spoils of War — "If an enemy unit has died this turn" (tallied in `killOutright`). */
  | { kind: "enemyDiedThisTurn" }
  /** Towering Pairofant — "If a unit died this turn": any unit, either side. */
  | { kind: "unitDiedThisTurn" }
  /**
   * Lingering Animus — "if a friendly unit **or gear** died this turn": one
   * the controller controlled as it died (tallied in `killOutright`). Without
   * `orGear`, units only.
   */
  | { kind: "friendlyDiedThisTurn"; orGear?: true }
  /**
   * Blighted Battleaxe — "if I didn't conquer this turn" (with `not`). Noted
   * per unit as its controller conquers where it stands (scoring.ts).
   */
  | { kind: "sourceConqueredThisTurn" }
  /** Dune Drake — "if there is a ready enemy unit here" (at the source's location). */
  | { kind: "readyEnemyHere" }
  /** Daisy! — "while your units have all 4 tags" — how many of `tags` your units carry. */
  | { kind: "tagsAmongUnits"; tags: string[]; atLeast: number }
  /** Piltover Enforcer — "if you assigned 3 or more excess damage" in the combat at that battlefield. */
  | { kind: "excessDamageAtEvent"; atLeast: number }
  /**
   * Prodigal Explorer — "if you've chosen enemy units and/or gear twice this
   * turn with spells or unit abilities". Tallied by `applyAction`.
   */
  | { kind: "choseEnemiesTimes"; atLeast: number }
  /**
   * Veiled Temple — "If it's an Equipment, you may detach it": whether the
   * chosen gear is attached to a unit right now (R434).
   */
  | { kind: "targetAttached"; targetIndex?: number }
  /**
   * Mushroom Pouch — "if you control a facedown card at a battlefield".
   * R107.3.c: a card in a Facedown Zone is controlled by whoever hid it, and
   * every Facedown Zone belongs to a battlefield.
   *
   * `here`: Evelynn, In Control — "if you control a facedown card **here**":
   * in the Facedown Zone of the battlefield the source stands at (or the
   * event named, for a source that has left: R323.4).
   */
  | { kind: "controlsFacedown"; here?: true }
  /**
   * Demon Shade — "if there are no open battlefields". R170.11.c: an open
   * battlefield is "unoccupied and uncontrolled", so this holds when every
   * battlefield has a controller or a unit standing at it.
   */
  | { kind: "noOpenBattlefield" }
  /**
   * Bedeviling Stranger — "choose a battlefield. If there are 4 or more units
   * there": units of any player standing at the battlefield chosen at
   * `targetIndex`, counted as the effect resolves.
   */
  | { kind: "unitsAtTarget"; targetIndex: number; atLeast: number }
  /** Dropboarder — "if you control two or more gear": permanents of a card type. */
  | { kind: "controlsCardType"; cardType: CardType; atLeast: number; other?: true }
  /** The Zero Drive — "(Use only if unattached.)": the source is attached to nothing. */
  | { kind: "sourceUnattached" }
  /**
   * Darius, Trifarian — "When you play your **second** card in a turn": the
   * cards the controller has finalized this turn (R812.1.c's list), exactly
   * this many, counted with the one just played.
   */
  | { kind: "cardsPlayedThisTurn"; count: number }
  /**
   * Void Drone — "to play from anywhere other than your hand": asked of the
   * card being priced, which is still in the zone it is played from.
   */
  | { kind: "sourceNotInHand" }
  /** Sudden Storm — "If it's attacking": R323.2's designation, worn now. */
  | { kind: "targetAttacking"; targetIndex?: number }
  /** Vayne, Hunter — "If an opponent controls a battlefield" (R190). */
  | { kind: "opponentControlsBattlefield" }
  /**
   * Wildclaw Shaman — "you may spend a buff to …": the chosen unit still has a
   * buff to spend as the ability resolves (R426), so the rest may happen.
   */
  | { kind: "targetBuffed"; targetIndex?: number }
  /**
   * The two halves of an "if you do" (R359.3.e.14.b: the later instruction
   * "will not execute" when the action it references was not performed).
   * `targetsOnBoard`: every chosen object at `indices` (default the first) is
   * still a legal choice on the board, so the action can be performed at all.
   * `targetsGone`: each of them was a real choice and has since left the
   * board, which is what a kill or a return that went ahead leaves behind; a
   * death that was replaced (R369) leaves the object where it was.
   */
  | { kind: "targetsOnBoard"; indices?: number[] }
  | { kind: "targetsGone"; indices?: number[] }
  /** Overzealous Fan — "kill me to …": the source is (still) a permanent. */
  | { kind: "sourceOnBoard" }
  /**
   * Hold 'Em — "if you've played a unit or gear to a battlefield this turn".
   * Asked of the turn's tally (`playedToBattlefield:<player>`, kept by
   * `noteMoves` in tasks.ts from each `unitPlayed` that names a battlefield),
   * not of where the permanent is now: it may have moved, died or been
   * recalled since (R205). A token played there counts (R185.2.a).
   */
  | { kind: "playedToBattlefieldThisTurn" }
  /**
   * R832.1.c.1 (2026-10-09) — "If you showed off, …": whether this play's
   * [Show Off] showed something. R205's reading: it asks whether the game
   * action was performed, so it is answered from what was noted then (on the
   * resolving spell, on the unit as it enters, on its play trigger), and not
   * from where the shown object is now. A card's "If you showed off a unit"
   * is this too: its own [Show Off] could only have shown one.
   */
  | { kind: "showedOff" };

/**
 * What a condition is asked *about*. `EffectContext` satisfies this
 * structurally, so an effect can pass itself straight through; a trigger gate
 * builds one with no targets, because targets are chosen later (R355.5).
 */
export interface ConditionContext {
  controller: PlayerId;
  sourceId: CardId;
  targets: CardId[];
  /** Where the source stood when it triggered, if it has since left (R323.4). */
  sourceLocation?: Location;
  /** Whether a source that has died had no other friendly unit beside it then. */
  sourceAlone?: boolean;
  /**
   * R356.2.b — set while resolving a spell that was played with its optional
   * additional cost paid. A unit records it on its permanent instead, because
   * its play effect triggers after the card has already entered.
   */
  paidAdditionalCost?: boolean;
  /** Which zone a resolving spell was played from; units record it on the permanent. */
  playedFrom?: PlaySource;
  /** Where the triggering event happened (a conquered battlefield, say). */
  eventLocation?: Location;
  /** A source that has died: its Might as it died (R323.4). */
  sourceMight?: number;
  /**
   * R832.1.d (2026-10-09) — what this play showed off: set while resolving a
   * spell or a unit's trigger, and as a unit is entering. A unit on the board
   * has it on its permanent as well.
   */
  shownOff?: ShownOff;
}

function locationOf(
  state: GameState,
  cardId: CardId,
  context: ConditionContext,
): Location | undefined {
  const live = state.permanents[cardId]?.location;
  if (live !== undefined) return live;
  return cardId === context.sourceId ? context.sourceLocation : undefined;
}

function unitsAtLocation(state: GameState, location: Location) {
  return permanentsAt(state, location).filter(
    (permanent) => isUnit(state, permanent.cardId),
  );
}

export function holds(
  state: GameState,
  condition: Condition,
  context: ConditionContext,
): boolean {
  switch (condition.kind) {
    case "sourceAtBattlefield": {
      const location = locationOf(state, context.sourceId, context);
      return location?.kind === "battlefield";
    }

    case "not":
      return !holds(state, condition.of, context);

    case "yourBeginningPhase":
      return state.turn.player === context.controller && state.turn.phase === "beginning";

    case "targetTagged": {
      const id = context.targets[condition.targetIndex];
      if (id === undefined) return false;
      const tags = state.permanents[id] !== undefined ? tagsOf(state, id) : (state.cards[id]?.tags ?? []);
      return tags.some((tag) => condition.tags.includes(tag));
    }

    case "totalMight": {
      const total = Object.values(state.permanents)
        .filter(
          (permanent) =>
            permanent.cardId !== context.sourceId &&
            isUnit(state, permanent.cardId) &&
            controllerOf(state, permanent.cardId) === context.controller,
        )
        .reduce((sum, permanent) => sum + mightOf(state, permanent.cardId), 0);
      return total >= condition.atLeast;
    }

    case "aloneThere": {
      const subjectId =
        condition.subject === "source"
          ? context.sourceId
          : context.targets[condition.targetIndex ?? 0];
      if (subjectId === undefined) return false;

      // A source that has died: "alone" as it stood when it died, since
      // units that died beside it have left the board too by now.
      if (
        subjectId === context.sourceId &&
        state.permanents[subjectId] === undefined &&
        context.sourceAlone !== undefined &&
        condition.units === "friendly"
      ) {
        return context.sourceAlone;
      }

      const location = locationOf(state, subjectId, context);
      if (location === undefined) return false;

      const matching = unitsAtLocation(state, location).filter((permanent) => {
        const friendly =
          controllerOf(state, permanent.cardId) === context.controller;
        return condition.units === "friendly" ? friendly : !friendly;
      });
      // Lonely Poro — "[Deathknell] — If I died alone". A source that has
      // already died is not among the units there, so "alone" is *no* other
      // unit on its side rather than exactly one. It stood on its
      // controller's side (R323.4 notes where; whose is the trigger's own).
      const subjectOnSide =
        state.permanents[subjectId] === undefined
          ? condition.units === "friendly"
          : matching.some((permanent) => permanent.cardId === subjectId);
      return subjectOnSide
        ? matching.filter((permanent) => permanent.cardId !== subjectId)
            .length === 0
        : matching.length === 1;
    }

    case "oneOnOne": {
      const permanent = state.permanents[context.sourceId];
      if (permanent?.designation === undefined) return false;
      const fighting = unitsAtLocation(state, permanent.location);
      const count = (side: "attacker" | "defender"): number =>
        fighting.filter((unit) => unit.designation === side).length;
      return count("attacker") === 1 && count("defender") === 1;
    }

    case "paidAdditionalCost":
      return (
        context.paidAdditionalCost ??
        state.permanents[context.sourceId]?.paidAdditionalCost === true
      );

    case "playedFrom": {
      const zone =
        context.playedFrom ?? state.permanents[context.sourceId]?.playedFrom;
      return zone === condition.zone;
    }

    case "yourTurn":
      return state.turn.player === context.controller;

    case "all":
      return condition.of.every((each) => holds(state, each, context));

    case "controlsOtherUnits": {
      const count = Object.values(state.permanents).filter(
        (permanent) =>
          permanent.cardId !== context.sourceId &&
          isUnit(state, permanent.cardId) &&
          controllerOf(state, permanent.cardId) === context.controller &&
          // Read through the layers: Experimental Hexplate's "I am a Mech"
          // makes "another Mech" of whatever wears it.
          (condition.tag === undefined || tagsOf(state, permanent.cardId).includes(condition.tag)) &&
          (condition.inBase !== true || permanent.location.kind === "base"),
      ).length;
      return count >= condition.atLeast;
    }

    case "targetController": {
      const id = context.targets[condition.targetIndex ?? 0];
      if (id === undefined || state.permanents[id] === undefined) return false;
      const friendly = controllerOf(state, id) === context.controller;
      return condition.who === "friendly" ? friendly : !friendly;
    }

    case "sourceMightAtLeast": {
      const might =
        state.permanents[context.sourceId] !== undefined
          ? mightOf(state, context.sourceId)
          : context.sourceMight;
      return might !== undefined && might >= condition.amount;
    }

    case "hasXP": {
      const xp = seatOf(state, context.controller).xp;
      return xp >= condition.atLeast && (condition.below === undefined || xp < condition.below);
    }

    // R441.1.b — asked of the ability's own source, which is what R827.1.b.1
    // means by "the source game object is not a target of the Empower ability".
    case "revealed":
      return state.revealed.some((cardId) => {
        const card = state.cards[cardId];
        if (card === undefined) return false;
        if (condition.type !== undefined && !cardIsType(card, condition.type)) {
          return false;
        }
        return (
          condition.tag === undefined ||
          (card.tags ?? []).includes(condition.tag)
        );
      });

    case "empowered":
      return (
        state.permanents[context.sourceId]?.empowered === true ||
        // R107.4.c — the Legend's status lives on the player, having no
        // permanent of its own.
        // (An added legend keeps its own, R107.4.d.1: `legendEmpowered`.)
        legendEmpowered(state, context.sourceId)
      );

    case "inShowdown": {
      if (state.showdown === null) return false;
      if (condition.here !== true) return true;
      // "Here" for a battlefield is itself; for a unit, where it stands.
      const where = locationOf(state, context.sourceId, context);
      return (
        state.showdown.battlefieldId === context.sourceId ||
        (where?.kind === "battlefield" &&
          where.id === state.showdown.battlefieldId)
      );
    }

    // R827.1.c.1's "Play only if not Empowered", which is the gate on the
    // [Empower] ability itself. Reads the Legend's status too, or a Legend
    // could Empower itself a second time.
    case "notEmpowered":
      return !holds(state, { kind: "empowered" }, context);

    case "empoweredFewerThan": {
      const me = state.permanents[context.sourceId];
      const times = me?.empowered === true ? (me.empowerCount ?? 1) : 0;
      return times < condition.count;
    }

    case "controlsBattlefieldWithUnits":
      return state.battlefieldOrder.some((battlefieldId) => {
        if (state.battlefields[battlefieldId]?.controller !== context.controller) return false;
        const there: Location = { kind: "battlefield", id: battlefieldId };
        return unitsAtLocation(state, there).length === condition.exactly;
      });

    case "choseEnemyUnitThisTurn":
      return (state.triggeredThisTurn[`choseEnemyUnit:${context.controller}`] ?? 0) >= 1;

    case "nearVictory": {
      const target = victoryScore(state);
      const close = (id: PlayerId): boolean =>
        seatOf(state, id).points >= target - condition.within;
      return condition.who === "you"
        ? close(context.controller)
        : opponentsOf(state, context.controller).some(close);
    }

    case "targetStunned": {
      const targetId = context.targets[condition.targetIndex ?? 0];
      return (
        targetId !== undefined &&
        state.permanents[targetId]?.stunned === true
      );
    }

    case "targetMight": {
      const targetId = context.targets[condition.targetIndex ?? 0];
      if (targetId === undefined || state.permanents[targetId] === undefined) {
        return false;
      }
      return mightOf(state, targetId) <= condition.atMost;
    }

    case "excessDamageAtEvent": {
      const excess = state.lastCombatExcess;
      return (
        excess !== undefined &&
        context.eventLocation?.kind === "battlefield" &&
        excess.battlefieldId === context.eventLocation.id &&
        (excess.byPlayer[context.controller] ?? 0) >= condition.atLeast
      );
    }

    case "enteringAtBattlefield":
      return context.eventLocation?.kind === "battlefield";

    case "enteringAtControlledBattlefield":
      return (
        context.eventLocation?.kind === "battlefield" &&
        state.battlefields[context.eventLocation.id]?.controller === context.controller
      );

    case "friendlyDiedInBeginningPhase":
      return (state.triggeredThisTurn[`diedInBeginning:${context.controller}`] ?? 0) > 0;

    case "unitDiedThisTurn":
      return state.turnOrder.some((player) => (state.triggeredThisTurn[`unitDied:${player}`] ?? 0) > 0);

    case "friendlyDiedThisTurn":
      return (
        (state.triggeredThisTurn[`unitDied:${context.controller}`] ?? 0) > 0 ||
        (condition.orGear === true && (state.triggeredThisTurn[`gearDied:${context.controller}`] ?? 0) > 0)
      );

    case "playedToBattlefieldThisTurn":
      return (state.triggeredThisTurn[`playedToBattlefield:${context.controller}`] ?? 0) > 0;

    case "friendlyHere": {
      const here = locationOf(state, context.sourceId, context);
      if (here === undefined) return false;
      const found = permanentsAt(state, here).filter((permanent) => {
        if (permanent.cardId === context.sourceId) return false;
        const card = state.cards[permanent.cardId];
        if (!condition.cardTypes.some((type) => cardIsType(card, type))) return false;
        if (controllerOf(state, permanent.cardId) !== context.controller) return false;
        return condition.withKeyword === undefined || keywordsOf(state, permanent.cardId).includes(condition.withKeyword);
      }).length;
      return found >= (condition.atLeast ?? 1);
    }

    case "controlsSourceBattlefield": {
      // "This battlefield" for a battlefield is itself; for anything standing
      // on one, where it stands (or stood as it left, R323.4).
      const where = locationOf(state, context.sourceId, context);
      const battlefieldId =
        state.battlefields[context.sourceId] !== undefined
          ? context.sourceId
          : where?.kind === "battlefield"
            ? where.id
            : undefined;
      return battlefieldId !== undefined && state.battlefields[battlefieldId]?.controller === context.controller;
    }

    case "sourceConqueredThisTurn":
      return (state.triggeredThisTurn[`conquered:${context.sourceId}`] ?? 0) > 0;

    case "enemyDiedThisTurn":
      return opponentsOf(state, context.controller).some(
        (opponent) => (state.triggeredThisTurn[`unitDied:${opponent}`] ?? 0) > 0,
      );

    case "readyEnemyHere": {
      const here = locationOf(state, context.sourceId, context);
      if (here === undefined) return false;
      return unitsAtLocation(state, here).some(
        (p) => !p.exhausted && controllerOf(state, p.cardId) !== context.controller,
      );
    }

    case "tagsAmongUnits":
      return tagsAmongUnits(state, context.controller, condition.tags) >= condition.atLeast;

    case "sourceUndamaged":
      return state.permanents[context.sourceId]?.damagedThisTurn !== true;

    case "opponentPlayedOtherSpell": {
      const spell = context.targets[condition.targetIndex];
      return opponentsOf(state, context.controller).some((opponent) =>
        (state.playedThisTurn[opponent] ?? []).some((id) => id !== spell && state.cards[id]?.type === "spell"),
      );
    }

    case "sourceInCombat":
      return state.permanents[context.sourceId]?.designation !== undefined;

    case "spentOnSpellThisTurn":
      return (state.players[context.controller]?.spellEnergyPeakThisTurn ?? 0) >= condition.atLeast;

    case "friendlyUnitsAtBattlefields":
      return (
        Object.values(state.permanents).filter(
          (p) =>
            p.location.kind === "battlefield" &&
            isUnit(state, p.cardId) &&
            controllerOf(state, p.cardId) === context.controller,
        ).length === condition.exactly
      );

    case "anyTargetHasKeyword":
      return condition.indices.some((index) => {
        const id = context.targets[index];
        return id !== undefined && state.permanents[id] !== undefined && keywordsOf(state, id).includes(condition.keyword);
      });

    case "playedSpellThisTurn":
      return (state.playedThisTurn[context.controller] ?? []).some((id) => state.cards[id]?.type === "spell");

    case "sourceMovesThisTurn":
      return (state.permanents[context.sourceId]?.movesThisTurn ?? 0) === condition.count;

    case "runesAtMost":
      return seatOf(state, context.controller).runes.length <= condition.count;

    case "runeDeckEmpty":
      return seatOf(state, context.controller).runeDeck.length === 0;

    // R161 — runes on the board are the ones a player controls.
    case "fewerRunesThanOpponent": {
      const mine = seatOf(state, context.controller).runes.length;
      return opponentsOf(state, context.controller).some((opponent) => seatOf(state, opponent).runes.length > mine);
    }

    // Printed names, compared as R711 reads a card in the trash.
    case "ownNameInTrash": {
      const name = state.cards[context.sourceId]?.name;
      return (
        name !== undefined &&
        seatOf(state, context.controller).trash.some((id) => id !== context.sourceId && state.cards[id]?.name === name)
      );
    }

    case "opponentsTurn":
      return state.turn.player !== context.controller;

    case "runesAtLeast":
      return seatOf(state, context.controller).runes.length >= condition.count;

    case "friendlyOthersHere": {
      const here = locationOf(state, context.sourceId, context);
      if (here === undefined) return false;
      return (
        unitsAtLocation(state, here).filter(
          (p) => p.cardId !== context.sourceId && controllerOf(state, p.cardId) === context.controller,
        ).length === condition.count
      );
    }

    case "targetEmpowered": {
      const id = context.targets[condition.targetIndex];
      if (id === undefined) return false;
      // Profiteer — a Legend's status lives on its player (R107.4.c).
      if (legendSeat(state, id) !== undefined) return legendEmpowered(state, id);
      return state.permanents[id]?.empowered === true;
    }

    case "controlsEmpowered":
      return (
        seatOf(state, context.controller).legendEmpowered === true ||
        // A legend added beside it keeps its own (R107.4.d.1, 2026-10-09).
        (seatOf(state, context.controller).addedLegends ?? []).some((legend) => legend.empowered) ||
        Object.values(state.permanents).some(
          (permanent) => permanent.empowered === true && controllerOf(state, permanent.cardId) === context.controller,
        )
      );

    case "playedTypeThisTurn": {
      const count = (state.playedThisTurn[context.controller] ?? []).filter((id) => {
        const card = state.cards[id];
        return cardIsType(card, condition.cardType) && !(condition.nonToken === true && card?.isToken === true);
      }).length;
      if (condition.exactly !== undefined) return count === condition.exactly;
      return count >= (condition.atLeast ?? 1);
    }

    case "ownTurnAtMost": {
      if (state.turn.player !== context.controller) return false;
      const seat = state.turnOrder.indexOf(context.controller);
      const own = Math.floor((state.turn.number - 1 - seat) / state.turnOrder.length) + 1;
      return own <= condition.count;
    }

    case "controlsFacedown": {
      // A zone's first card answers for the zone: every card in one Facedown
      // Zone has the same controller (R107.3.c).
      if (condition.here !== true) {
        return Object.values(state.facedown).some((card) => card.controller === context.controller);
      }
      const here = locationOf(state, context.sourceId, context) ?? context.eventLocation;
      if (here?.kind !== "battlefield") return false;
      return state.facedown[here.id]?.controller === context.controller;
    }

    case "noOpenBattlefield":
      return !state.battlefieldOrder.some(
        (battlefieldId) =>
          state.battlefields[battlefieldId]?.controller == null &&
          unitsAtLocation(state, { kind: "battlefield", id: battlefieldId }).length === 0,
      );

    case "unitsAtTarget": {
      const battlefieldId = context.targets[condition.targetIndex];
      if (battlefieldId === undefined || state.battlefields[battlefieldId] === undefined) return false;
      return unitsAtLocation(state, { kind: "battlefield", id: battlefieldId }).length >= condition.atLeast;
    }

    case "opponentControlsStunned":
      return Object.values(state.permanents).some(
        (permanent) => permanent.stunned === true && controllerOf(state, permanent.cardId) !== context.controller,
      );

    case "playedEquipmentThisTurn":
      return (state.playedThisTurn[context.controller] ?? []).some((cardId) => {
        const card = state.cards[cardId];
        return card?.type === "gear" && (card.tags ?? []).includes("Equipment");
      });

    case "targetAttached": {
      const id = context.targets[condition.targetIndex ?? 0];
      return id !== undefined && state.permanents[id]?.attachedTo !== undefined;
    }

    case "choseEnemiesTimes":
      return (state.triggeredThisTurn[`choseEnemies:${context.controller}`] ?? 0) >= condition.atLeast;

    case "handSize":
      return (
        seatOf(state, context.controller).hand.length <= condition.atMost &&
        seatOf(state, context.controller).hand.length >= (condition.atLeast ?? 0)
      );

    case "friendlyMightyAtEvent":
      return (
        context.eventLocation !== undefined &&
        unitsAtLocation(state, context.eventLocation).some(
          (permanent) => controllerOf(state, permanent.cardId) === context.controller && mightOf(state, permanent.cardId) >= 5,
        )
      );

    case "friendlyUnitsAtEvent":
      return (
        context.eventLocation !== undefined &&
        unitsAtLocation(state, context.eventLocation).filter(
          (permanent) => controllerOf(state, permanent.cardId) === context.controller,
        ).length >= condition.atLeast
      );

    case "sourceNotInHand":
      return !seatOf(state, context.controller).hand.includes(context.sourceId);

    case "targetAttacking": {
      const id = context.targets[condition.targetIndex ?? 0];
      return id !== undefined && state.permanents[id]?.designation === "attacker";
    }

    case "targetBuffed": {
      const id = context.targets[condition.targetIndex ?? 0];
      return id !== undefined && state.permanents[id]?.buffed === true;
    }

    case "targetsOnBoard":
      return (condition.indices ?? [0]).every((index) => {
        const id = context.targets[index];
        return id !== undefined && state.permanents[id] !== undefined;
      });

    case "targetsGone":
      // "none" is `NO_TARGET`: a choice that was never made, or one judged
      // illegal as the effect began resolving (R359.3.e.5).
      return (condition.indices ?? [0]).every((index) => {
        const id = context.targets[index];
        return id !== undefined && id !== "none" && state.permanents[id] === undefined;
      });

    case "sourceOnBoard":
      return state.permanents[context.sourceId] !== undefined;

    case "showedOff":
      return (context.shownOff ?? state.permanents[context.sourceId]?.shownOff) !== undefined;

    case "opponentControlsBattlefield":
      return state.battlefieldOrder.some((id) => {
        const its = state.battlefields[id]?.controller;
        return its != null && its !== context.controller;
      });

    case "cardsPlayedThisTurn":
      return playedBy(state, context.controller).length === condition.count;

    case "controlsCardType":
      return (
        Object.values(state.permanents).filter(
          (permanent) =>
            cardIsType(state.cards[permanent.cardId], condition.cardType) &&
            !(condition.other === true && permanent.cardId === context.sourceId) &&
            controllerOf(state, permanent.cardId) === context.controller,
        ).length >= condition.atLeast
      );

    case "sourceUnattached": {
      const me = state.permanents[context.sourceId];
      return me !== undefined && me.attachedTo === undefined;
    }

    case "legion":
      // R812.2 — one other card satisfies every Legion ability at once, which
      // is exactly "is there any card here that isn't me".
      return playedBy(state, context.controller).some(
        (cardId) => cardId !== context.sourceId,
      );

    default: {
      const unhandled: never = condition;
      return false;
    }
  }
}

/**
 * Friendship, Daisy! — how many of `tags` appear among a player's units
 * ("for each of the following tags among your units — Bird, Cat, Dog, and Poro").
 */
export function tagsAmongUnits(state: GameState, playerId: PlayerId, tags: string[]): number {
  const present = new Set<string>();
  for (const permanent of Object.values(state.permanents)) {
    if (!isUnit(state, permanent.cardId)) continue;
    if (controllerOf(state, permanent.cardId) !== playerId) continue;
    for (const tag of tagsOf(state, permanent.cardId)) if (tags.includes(tag)) present.add(tag);
  }
  return present.size;
}
