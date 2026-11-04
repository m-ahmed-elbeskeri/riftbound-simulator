import type { Ability } from "./abilities.js";
import type { DelayedTiming, Duration } from "./layers.js";
import type { TokenKind } from "./tokens.js";
import type {
  CardId,
  Cost,
  Designation,
  Domain,
  GameState,
  Keyword,
  Location,
  PlayerId,
  PlaySource,
} from "./state.js";
import type { ScoreMethod } from "./scoring.js";
import type { Phase } from "./turn.js";

export type GameEvent =
  | { type: "cardDrawn"; playerId: PlayerId; cardId: CardId }
  /**
   * R443 — a Skip, and the only one the engine performs: R487.7/R488.7's
   * "The player going first does not draw a card during their first Draw
   * Phase". Worth an event because a player watching their own turn go by
   * without a card deserves to be told why.
   */
  | { type: "drawSkipped"; playerId: PlayerId }
  /**
   * `location` is where it entered, noted as it enters (R359.3.f.3): Edge of
   * Night's "attach it to a unit you control **here**" is read after R149.3's
   * cleanup has already sent an unattached gear home from that battlefield.
   */
  | {
      type: "unitPlayed";
      playerId: PlayerId;
      cardId: CardId;
      location?: Location;
      /**
       * Which zone it was played from, noted as it is played (R359.3.f.3).
       * Heart of the Tempest asks "when you play a card from anywhere other
       * than your hand", and a unit that dies in the cleanup straight after
       * has no permanent left to be asked.
       */
      from?: PlaySource;
      /**
       * R185.2.a / R350.2: a token an effect played. It is a unit (or gear)
       * played, but R185 says "Tokens are not cards", so "when you play a
       * card" and [Legion] (R812.1.b.1, "another card") do not count it.
       */
      token?: true;
      /**
       * A Reflection: "I don't get that card's play effects". The token is
       * played, and its own (copied) Play Effects (R383.4.a) stay silent.
       */
      noPlayEffects?: true;
    }
  | { type: "runeChanneled"; playerId: PlayerId; cardId: CardId }
  | { type: "runeRecycled"; playerId: PlayerId; cardId: CardId }
  /** R416.1 — a main-deck card put on the bottom of its owner's Main Deck. */
  | { type: "cardRecycled"; playerId: PlayerId; cardId: CardId }
  | { type: "energyAdded"; playerId: PlayerId; amount: number }
  /** `any` is R163.2.b's Universal Power — the Gold token's [A]. */
  | { type: "powerAdded"; playerId: PlayerId; domain: Domain | "any"; amount: number }
  /**
   * `forAbility` — the cost was an ability's own (`payAbilityCost`), not the
   * cost of playing the card named: Curator of the Sands reads the two apart.
   */
  | { type: "costPaid"; playerId: PlayerId; cardId: CardId; cost: Cost; forAbility?: true }
  | { type: "turnBegan"; playerId: PlayerId; turn: number }
  | { type: "phaseBegan"; playerId: PlayerId; phase: Phase }
  | { type: "objectReadied"; playerId: PlayerId; cardId: CardId }
  | { type: "objectExhausted"; playerId: PlayerId; cardId: CardId }
  /**
   * R414 — permanents that went from ready to exhausted **together**: one
   * Standard Move (R144.3 treats a group move as one game action), the costs
   * of one play or ability, or one effect. `playerId` is who exhausted them,
   * which need not be who controls them. Never raised for a permanent that
   * enters exhausted (R359.2.c) or was exhausted already (R414.1.b).
   * "When I become exhausted" (Strigian Oracle) and Seraphine, Inspiring's
   * "when you exhaust three or more friendly units at the same time" read it.
   */
  | { type: "exhausted"; playerId: PlayerId; cardIds: CardId[] }
  /**
   * Ahri, Confident — "When you reduce the Might of an enemy unit". A spell
   * or ability `playerId` controls gave `cardId` a non-zero -[M] (`amount`,
   * a positive number, after any "to a minimum of"), or a static passive of
   * an object they control began to (`passive`; radiance-rules-update.md).
   */
  | { type: "mightReduced"; playerId: PlayerId; cardId: CardId; amount: number; passive?: true }
  /**
   * R832.1.c (2026-10-09) — `playerId` showed off `shownId` as they played
   * `cardId`: revealed from hand (a `cardRevealed` goes with it) or picked
   * among their objects on the board. `name` is carried so the log can say
   * what it was to a reader who cannot see that hand.
   */
  | { type: "showedOff"; playerId: PlayerId; cardId: CardId; shownId: CardId; name: string; from: "hand" | "board" }
  /** R142 — marked damage cleared. */
  | { type: "healed"; playerId: PlayerId; cardId: CardId }
  /**
   * R369 — a replacement effect interceded, so the event it replaced never
   * happened (R370.1.a.1). Logged because "the unit did not die" is otherwise
   * invisible: there is no event for a thing that was prevented. R829.1.b.1's
   * `leavesChain` is the same shape — the spell did not reach the trash.
   */
  | {
      type: "eventReplaced";
      playerId: PlayerId;
      /** The replacement's source. */
      cardId: CardId;
      /** What it was going to happen to. */
      subject: CardId;
      replaced: "death" | "leavesChain";
    }
  | { type: "poolEmptied"; playerId: PlayerId }
  | {
      type: "unitMoved";
      playerId: PlayerId;
      cardId: CardId;
      from: Location;
      to: Location;
      /** Who moved it, when that is not its controller (Blast Cone: "when you move an enemy unit"). */
      by?: PlayerId;
      /**
       * R830.1.b.2 (2026-10-09) — a non-unit gear with [Deploy] moved by an
       * effect (`moveGear`). No unit moved, so only a trigger watching its own
       * source ("When you play or move **this**", The Ball) answers to it.
       */
      gear?: true;
    }
  | { type: "showdownOpened"; battlefieldId: CardId; attacker: PlayerId }
  /**
   * R464.2.c.3 — a unit gains the Attacker or Defender designation. R464.2.e
   * makes this its own trigger moment ("Add items to the Combat Chain if
   * establishing Attacker and Defender has caused Triggered Abilities to become
   * Pending"), which is what "when I attack" and "when I defend" watch.
   */
  | {
      type: "designated";
      playerId: PlayerId;
      cardId: CardId;
      designation: Designation;
    }
  /**
   * R466.3 — the Combat Result, determined in its own step after the Combat
   * Cleanup's heal and recall. `winner`/`loser` are null on R466.3.d's "No
   * Result", which is what a repelled attack produces.
   */
  | {
      type: "combatResolved";
      battlefieldId: CardId;
      winner: PlayerId | null;
      loser: PlayerId | null;
    }
  | { type: "focusPassed"; playerId: PlayerId }
  | { type: "showdownClosed"; battlefieldId: CardId }
  /**
   * R464.2 — combat opens. Distinct from `designated`, which is one of the
   * things that then happens: Threshold of the Gray watches the opening itself.
   */
  | { type: "combatOpened"; battlefieldId: CardId; attacker: PlayerId }
  | { type: "battlefieldControlled"; playerId: PlayerId; battlefieldId: CardId }
  | { type: "battlefieldControlLost"; playerId: PlayerId; battlefieldId: CardId }
  | {
      type: "battlefieldScored";
      playerId: PlayerId;
      battlefieldId: CardId;
      method: ScoreMethod;
      /**
       * The battlefield had no controller when it was conquered, by a
       * showdown or by a combat. Yone, Blademaster (Spiritforged errata,
       * 2026-01-14) — "When I conquer a battlefield that was uncontrolled";
       * it used to say "an open battlefield" (R170.11.c: unoccupied too).
       */
      uncontrolled?: true;
    }
  /** `points` is the player's new total, not how many were gained. */
  | { type: "pointGained"; playerId: PlayerId; points: number }
  /** R730.1 — XP is a plain number on the player, and public (R729.2). */
  | { type: "xpGained"; playerId: PlayerId; amount: number }
  /** R424 — a card presented to all players, without leaving its zone. */
  | { type: "cardRevealed"; playerId: PlayerId; cardId: CardId }
  /** R422 — a card moved from a hand to its owner's trash. */
  | { type: "cardDiscarded"; playerId: PlayerId; cardId: CardId }
  /** A player looked at or revealed these cards from the top of their own Main Deck. */
  | { type: "cardsSeen"; playerId: PlayerId; cardIds: CardId[] }
  /** R440 — a card moved from the top of a Main Deck to its owner's trash. */
  | { type: "cardBurned"; playerId: PlayerId; cardId: CardId }
  /** R431 — drew from an empty deck; trash recycled, opponent gains a point. */
  | { type: "burnedOut"; playerId: PlayerId }
  | { type: "mulliganed"; playerId: PlayerId; count: number }
  /**
   * R421 — a card placed facedown at a battlefield. R107.3.f makes the zone
   * public but its contents private, so a per-player view of the event stream
   * has to withhold `cardId` from the opponent.
   */
  | {
      type: "cardHidden";
      playerId: PlayerId;
      cardId: CardId;
      battlefieldId: CardId;
    }
  /** R323.7 / R107.3.d — losing the battlefield trashes what was hidden there. */
  | {
      type: "facedownRemoved";
      playerId: PlayerId;
      cardId: CardId;
      battlefieldId: CardId;
    }
  | { type: "gameWon"; playerId: PlayerId; points: number }
  | {
      type: "combatDamageDealt";
      battlefieldId: CardId;
      attacker: PlayerId;
      attackerMight: number;
      defenderMight: number;
    }
  /**
   * R323.4 — the cleanup notes a dying unit's location *before* R323.5 moves it
   * to the trash, because a death trigger's "here" has to mean where it stood.
   * Carried on the event so any death-watching ability can read it, not just
   * Deathknell.
   */
  | {
      type: "unitKilled";
      /** Its owner, whose trash it goes to (R56). */
      playerId: PlayerId;
      /**
       * Black Rose Sanctum — "a non-token unit **they control** dies here,
       * **they** play ...": who controlled it as it died, when that is not
       * its owner (a unit taken over). Absent, it is `playerId`.
       */
      controller?: PlayerId;
      cardId: CardId;
      location: Location;
      /** Whether it was stunned as it died (Solari Shrine). */
      stunned?: boolean;
      /** Draven, Audacious — it died at the battlefield of a combat in progress. */
      inCombat?: true;
      /** Vanguard Helm — "When a **buffed** friendly unit dies" (R323.4 notes it). */
      buffed?: true;
      /**
       * Lady of Clockwork — a gear that was a unit as it died (R323.4), so
       * "when a unit dies" sees it as surely as "when a gear dies" does.
       */
      unitGear?: true;
      /** Immortal Phoenix — the player whose spell killed it ("when you kill a unit with a spell"). */
      bySpellOf?: PlayerId;
      /** Wraith of Echoes — no unit of its controller had died earlier this turn. */
      firstThisTurn?: true;
      /**
       * Whether no other friendly unit stood with it as it died, read off the
       * board before the kills (R323.4): Lonely Poro's "if I died alone". By
       * the time its Deathknell resolves, units that died beside it are gone.
       */
      alone?: boolean;
      /**
       * Might as it stood on the board, which R323.4 also says to note. Once
       * layer effects exist this diverges from the printed value the card keeps
       * in `state.cards` — a buffed unit was Mighty (R708) when it died even
       * though its printed Might says otherwise.
       */
      might: number;
      /**
       * Its rules text as it stood, which R808.1.d.3 also says to note. A copy
       * effect is keyed to the permanent, so once that is gone the card reads
       * as printed again — and a Reflection's printed text is blank.
       */
      abilities: Ability[];
      /**
       * Karthus, Eternal — how many "your Deathknell effects trigger an
       * additional time" its controller had on the board as it died, read
       * before the kills (R808.1.d.2: the trigger is added before the card
       * moves to the trash, so a Karthus dying in the same kill still counts).
       */
      deathknellEchoes?: number;
    }
  /**
   * R149.3 / R457.1 — an unattached non-Unit Gear left at a battlefield is
   * recalled to its controller's Base as a corrective action in the cleanup.
   */
  | { type: "gearRecalled"; playerId: PlayerId; cardId: CardId }
  /**
   * A permanent left the board by something other than dying: returned to a
   * hand, banished, put into a deck. Reported only for one whose rules text
   * watches for it (Runeblade Anvil's "when this leaves the board"), so it
   * adds nothing elsewhere; a death is `unitKilled`, which that trigger reads
   * too. `playerId` controlled it, `location` is where it stood and
   * `abilities` its rules text as it stood (R359.3.f.3: noted as it happens,
   * since the object is gone by the time anything asks).
   */
  | { type: "leftBoard"; playerId: PlayerId; cardId: CardId; location: Location; abilities: Ability[] }
  | { type: "unitRecalled"; playerId: PlayerId; cardId: CardId }
  /**
   * `from` — where a permanent stood as it left the board, noted then
   * (R359.3.f.3): Ripper's Bay watches units returned from *here*.
   */
  | { type: "returnedToHand"; playerId: PlayerId; cardId: CardId; from?: Location }
  /**
   * Reckoner's Arena — "activate the conquer effects of units here". The
   * named units' conquer abilities fire as though they had conquered, and
   * nothing else that watches a conquest does.
   */
  | { type: "conquerEffectsActivated"; playerId: PlayerId; battlefieldId: CardId; cardIds: CardId[] }
  | { type: "banished"; playerId: PlayerId; cardId: CardId }
  /** Keeper's Verdict — a permanent put on the top or bottom of its owner's Main Deck (not a Recycle, R416). */
  | { type: "placedInDeck"; playerId: PlayerId; cardId: CardId; position: "top" | "bottom" }
  /**
   * R186 — a battlefield token created on the board. Baron Nashor's "add the
   * Baron Pit battlefield token to the board" is the one card that does it.
   */
  | { type: "battlefieldCreated"; playerId: PlayerId; battlefieldId: CardId }
  /**
   * R107.4.d.1 (2026-10-09) — a legend created in `playerId`'s Legend Zone
   * (Neeko, Blending In's choice, made by `sourceId`). It is public from now
   * on (radiance-rules-update.md: revealed once added).
   */
  | { type: "legendAdded"; playerId: PlayerId; cardId: CardId; sourceId: CardId }
  /** R194.3.a — a card has moved the finish line. */
  | { type: "victoryScoreRaised"; by: number }
  /** R716 — an Equipment comes off the unit it was attached to. */
  | {
      type: "detached";
      playerId: PlayerId;
      cardId: CardId;
      fromCardId: CardId;
    }
  /** R434 — a card Attached to a Top-Most Card. */
  | { type: "attached"; playerId: PlayerId; cardId: CardId; to: CardId }
  | { type: "buffed"; playerId: PlayerId; cardId: CardId }
  /**
   * R701–705 — a buff spent (removed as a cost or by an effect). `playerId`
   * is whoever spent it. Fae Dragon watches it: "When you spend a buff".
   */
  | { type: "buffSpent"; playerId: PlayerId; cardId: CardId }
  /** R709 — a unit's Might went from under 5 to 5 or more. */
  | { type: "becameMighty"; playerId: PlayerId; cardId: CardId }
  /**
   * Renekton, Brute — "When my Might becomes 10 or more": Might went from
   * under `atLeast` to `atLeast` or more. Reported only for a unit carrying a
   * trigger that watches that threshold, so it adds nothing elsewhere.
   */
  | { type: "mightReached"; playerId: PlayerId; cardId: CardId; atLeast: number }
  /**
   * R355.5 — `playerId` chose `cardId` as a target of `sourceId` (a spell or
   * an ability) as it was played. Blade Dancer and Prodigal Explorer watch it.
   */
  | { type: "unitChosen"; playerId: PlayerId; cardId: CardId; sourceId: CardId }
  | { type: "stunned"; playerId: PlayerId; cardId: CardId }
  /** R827.2.a — becoming Empowered is its own referenceable event (R441). */
  | { type: "empowered"; playerId: PlayerId; cardId: CardId }
  /** R442 — the Empowered status removed. */
  | { type: "disempowered"; playerId: PlayerId; cardId: CardId }
  /** `playerId` is the damaged unit's controller, whoever dealt it. */
  | { type: "damageDealt"; playerId: PlayerId; cardId: CardId; amount: number }
  /**
   * R377.3.a — the ability of `cardId` was activated by `playerId`, its choices
   * made and its costs paid. Nothing is fulfilled by this: see `abilityResolved`.
   */
  | { type: "abilityActivated"; playerId: PlayerId; cardId: CardId }
  /**
   * R377.2.a — "If 'using' or 'playing' an Activated Ability is part of a trigger
   * condition, that condition is fulfilled when the Activated Ability resolves":
   * Prize of Progress and Curator of the Sands read this one. A countered ability
   * never reports it. `energyCost` is its base Energy cost (R206.1): the [N]
   * printed before its ":", whatever a discount or a tax made it cost to pay.
   */
  | { type: "abilityResolved"; playerId: PlayerId; cardId: CardId; energyCost: number }
  /** R369.2 — damage altered on its way in: doubled, or prevented (R437). */
  | { type: "damageReplaced"; cardId: CardId; from: number; to: number }
  /** `from` — which zone it was played from; see `unitPlayed`. */
  /**
   * `spentEnergy` — the Energy actually paid to play it (R356's total), noted
   * as it is played: Forgotten Library's "if you spent [4] or more".
   */
  | { type: "spellPlayed"; playerId: PlayerId; cardId: CardId; from?: PlaySource; spentEnergy?: number }
  /**
   * R420.4.a — the act of playing the spell has been completed by its resolution.
   * "When you play a spell" reads this, with the spell's controller as it
   * resolved (Vendetta FAQ, 2026-08-14); `spellPlayed` is its finalization.
   */
  | { type: "spellCompleted"; playerId: PlayerId; cardId: CardId; from?: PlaySource; spentEnergy?: number }
  | { type: "spellResolved"; playerId: PlayerId; cardId: CardId }
  | { type: "spellCountered"; playerId: PlayerId; cardId: CardId }
  /** R650 — a player concedes and is removed from the game in progress. */
  | { type: "conceded"; playerId: PlayerId }
  /** R652 — everything of theirs has come off the board. */
  | { type: "playerRemoved"; playerId: PlayerId }
  /**
   * R652.2.a — the battlefield they contributed is replaced in place with a
   * token battlefield with no abilities. R652.2.b leaves whatever stands
   * there alone, which is why it is a replacement rather than a removal.
   */
  | { type: "battlefieldReplaced"; battlefieldId: CardId }
  | { type: "priorityPassed"; playerId: PlayerId }
  | { type: "abilityTriggered"; playerId: PlayerId; cardId: CardId }
  | { type: "triggerResolved"; playerId: PlayerId; cardId: CardId }
  | { type: "decisionRequired"; playerId: PlayerId; kind: string }
  | { type: "targetsChosen"; playerId: PlayerId; targets: CardId[] }
  | { type: "abilityDeclined"; playerId: PlayerId; cardId: CardId }
  /** The amount here is the snapshotted one (R477.3.b), not what was asked for. */
  | {
      type: "mightModified";
      playerId: PlayerId;
      cardId: CardId;
      amount: number;
      duration: Duration;
    }
  | {
      type: "keywordGranted";
      playerId: PlayerId;
      cardId: CardId;
      keyword: Keyword;
      duration: Duration;
    }
  | { type: "modifiersExpired"; duration: Duration }
  | {
      type: "effectScheduled";
      playerId: PlayerId;
      cardId: CardId;
      at: DelayedTiming;
    }
  | {
      type: "controlTaken";
      playerId: PlayerId;
      cardId: CardId;
      duration: Duration;
    }
  | {
      type: "tokenCreated";
      playerId: PlayerId;
      cardId: CardId;
      token: TokenKind;
    };

export interface Progress {
  state: GameState;
  events: GameEvent[];
}

/**
 * R414 — objects one game action exhausts become exhausted together, so the
 * `exhausted` events it raised piecemeal (one per cost of a play, one per unit
 * an "each" instruction reaches) are one event: every one by the same player
 * is folded into the first, where that one stood. Seraphine, Inspiring's
 * "three or more friendly units at the same time" reads the result.
 */
export function exhaustedTogether(events: GameEvent[]): GameEvent[] {
  const first = new Map<PlayerId, number>();
  const out: GameEvent[] = [];
  for (const event of events) {
    if (event.type !== "exhausted") {
      out.push(event);
      continue;
    }
    const at = first.get(event.playerId);
    const earlier = at === undefined ? undefined : out[at];
    if (at === undefined || earlier === undefined || earlier.type !== "exhausted") {
      first.set(event.playerId, out.length);
      out.push(event);
      continue;
    }
    out[at] = {
      ...earlier,
      cardIds: [...earlier.cardIds, ...event.cardIds.filter((cardId) => !earlier.cardIds.includes(cardId))],
    };
  }
  return out;
}
