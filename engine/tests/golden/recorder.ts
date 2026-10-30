/**
 * Golden-scenario export (plan A1, item 4), the recording half: turns the
 * `applyAction` and `legalActions` calls a test makes into scenarios a port
 * can run without the test. Format in `port/GOLDEN.md`.
 *
 * A scenario is a state and what was done to it in order: each action with
 * the engine's verdict (the state hash after it, or the reason it was
 * refused, or the error it threw) and each legal-action question with the
 * hash of its answer. Calls chain: an action applied to the state the last
 * one produced continues that scenario; one applied to any other state (a
 * fresh board, an earlier state the test branched from, or a state the test
 * edited by hand in between) starts a new scenario from it.
 *
 * Nothing here may change what the engine does. The original function is
 * called exactly once with the arguments the test passed, and its result is
 * returned or its error rethrown untouched; every reading of a state happens
 * on the side, and a recorder failure only marks the scenario.
 */
import type { Action, ActionResult } from "../../src/actions.js";
import type { GameState, PlayerId } from "../../src/state.js";
import { canon, hashOf } from "../../referee/canon.js";
import { stateHash, summarize } from "../../referee/summary.js";
import { actionsDetail, brief } from "../../referee/legal.js";
import type { LegalSummary } from "../../referee/legal.js";

export type GoldenStep =
  | {
      action: Action;
      /** The engine accepted it: the state hash after, and the hash of its events. */
      ok: true;
      h: string;
      ev: string;
    }
  | { action: Action; ok: false; reason: string }
  | { action: Action; throws: string }
  | ({ legal: PlayerId } & LegalSummary);

export interface GoldenScenario {
  /** Hash of the starting state, which the file holds once in a `state` line. */
  initial: string;
  steps: GoldenStep[];
  /** The summary and hash of the state the scenario ends on. */
  finalHash: string;
  final: unknown;
  tags: Tags;
  /** Set when the recorder itself failed on this scenario; the test was unaffected. */
  recorderError?: string;
}

export interface Tags {
  actions: string[];
  events: string[];
  prompts: string[];
  ops: string[];
  modifiers: string[];
  /** A4's port order, steps 1 to 11: what a port needs before this scenario can pass. */
  modules: number[];
}

interface Open {
  scenario: GoldenScenario;
  /** The state the scenario stands on now, and its hash (to catch a test editing it in place). */
  tip: GameState;
  tipHash: string;
  seen: { actions: Set<string>; events: Set<string>; prompts: Set<string>; ops: Set<string>; modifiers: Set<string>; modules: Set<number> };
}

export interface GoldenTest {
  name: string;
  applyCalls: number;
  legalCalls: number;
  /**
   * Every other engine function the test called itself (not from inside the
   * engine), by `module.function`, and how often: what a test that records
   * no scenario exercises instead.
   */
  calls: Record<string, number>;
  scenarios: GoldenScenario[];
}

// ---------------------------------------------------------------------------
// Tags
// ---------------------------------------------------------------------------

/** A4's port order, by the events each step introduces. Unlisted events count as 6 (effects). */
const EVENT_MODULE: Record<string, number> = {
  tokenCreated: 1,
  turnBegan: 2, phaseBegan: 2, runeChanneled: 2, cardDrawn: 2, burnedOut: 2, drawSkipped: 2, pointGained: 2,
  battlefieldScored: 2, conceded: 2, playerRemoved: 2, gameWon: 2, mulliganed: 2, victoryScoreRaised: 2,
  modifiersExpired: 2, objectReadied: 2,
  exhausted: 2, objectExhausted: 2,
  energyAdded: 3, powerAdded: 3, costPaid: 3, poolEmptied: 3, runeRecycled: 3,
  spellPlayed: 4, unitPlayed: 4, spellResolved: 4, priorityPassed: 4, abilityActivated: 4, decisionRequired: 4,
  leftBoard: 4, spellCountered: 4, targetsChosen: 4, abilityDeclined: 4, cardRecycled: 4,
  combatOpened: 5, combatDamageDealt: 5, combatResolved: 5, designated: 5, showdownOpened: 5, showdownClosed: 5,
  focusPassed: 5, becameMighty: 5, mightReached: 5, unitMoved: 5, battlefieldControlled: 5,
  battlefieldControlLost: 5, conquerEffectsActivated: 5, unitRecalled: 5, gearRecalled: 5,
  abilityTriggered: 7, triggerResolved: 7, effectScheduled: 7,
  mightModified: 8, keywordGranted: 8, controlTaken: 8, mightReduced: 8,
  damageReplaced: 9, eventReplaced: 9,
  cardHidden: 10, facedownRemoved: 10, showedOff: 10, cardRevealed: 10,
};

const ACTION_MODULE: Record<string, number> = {
  endTurn: 2, concede: 2, drawCard: 2,
  passPriority: 4, decide: 4, playSpell: 4, playUnitFromHand: 4, activateAbility: 4,
  standardMove: 5, passFocus: 5,
  hide: 10,
};

/** Every `op` string anywhere inside a value: the effect and modification kinds it carries. */
function collectOps(value: unknown, into: Set<string>, depth = 0): void {
  if (value === null || typeof value !== "object" || depth > 12) return;
  if (Array.isArray(value)) {
    for (const item of value) collectOps(item, into, depth + 1);
    return;
  }
  const record = value as Record<string, unknown>;
  if (typeof record.op === "string") into.add(record.op);
  for (const key of Object.keys(record)) collectOps(record[key], into, depth + 1);
}

/** Notes what a state in a scenario shows: open questions, the chain, layers, replacements. */
function noteState(open: Open, state: GameState): void {
  const { seen } = open;
  if (state.pending !== null) {
    seen.prompts.add(state.pending.prompt.kind);
    seen.modules.add(4);
    collectOps(state.pending, seen.ops);
  }
  if (state.chain.length > 0) {
    seen.modules.add(4);
    collectOps(state.chain, seen.ops);
  }
  if (state.tasks.length > 0) collectOps(state.tasks, seen.ops);
  if (state.delayed.length > 0) {
    seen.modules.add(7);
    collectOps(state.delayed, seen.ops);
  }
  if (state.showdown !== null) seen.modules.add(5);
  for (const modifier of state.modifiers) seen.modifiers.add(modifier.modification.op);
  if (state.modifiers.length > 0) seen.modules.add(8);
  if (state.damageReplacements.length > 0) seen.modules.add(9);
  if (Object.keys(state.facedown).length > 0) seen.modules.add(10);
}

function noteResult(open: Open, before: GameState, action: Action, result: ActionResult): void {
  const { seen } = open;
  seen.actions.add(action.type);
  const m = ACTION_MODULE[action.type];
  if (m !== undefined) seen.modules.add(m);
  if (!result.ok) return;
  for (const event of result.events) {
    seen.events.add(event.type);
    seen.modules.add(EVENT_MODULE[event.type] ?? 6);
    // What the card that was played, activated or triggered can do: its abilities' effect kinds.
    if (event.type === "spellPlayed" || event.type === "unitPlayed" || event.type === "abilityActivated" || event.type === "abilityTriggered") {
      const card = result.state.cards[event.cardId] ?? before.cards[event.cardId];
      if (card !== undefined) collectOps(card.abilities, seen.ops);
    }
  }
  if (seen.ops.size > 0) seen.modules.add(6);
  noteState(open, result.state);
}

function tagsOf(open: Open): Tags {
  const sorted = (s: Set<string>): string[] => [...s].sort();
  return {
    actions: sorted(open.seen.actions),
    events: sorted(open.seen.events),
    prompts: sorted(open.seen.prompts),
    ops: sorted(open.seen.ops),
    modifiers: sorted(open.seen.modifiers),
    modules: [...open.seen.modules].sort((a, b) => a - b),
  };
}

// ---------------------------------------------------------------------------
// Recorder
// ---------------------------------------------------------------------------

export class GoldenRecorder {
  /** Distinct starting states of this test file, by hash, as JSON. */
  readonly states = new Map<string, string>();
  readonly tests: GoldenTest[] = [];
  private current: GoldenTest | undefined;
  private open: Open[] = [];
  /** Which open scenario each state is the tip of. */
  private tips = new WeakMap<GameState, Open>();
  /** Inside `legalActions`: its probes are not moves. */
  private depth = 0;
  /** Inside the recorder's own work. */
  private busy = false;

  begin(name: string): void {
    this.end();
    this.current = { name, applyCalls: 0, legalCalls: 0, calls: {}, scenarios: [] };
  }

  /** Close the test: every open scenario gets its final state. */
  end(): void {
    if (this.current === undefined) return;
    for (const open of this.open) this.close(open);
    this.tests.push(this.current);
    this.current = undefined;
    this.open = [];
    this.tips = new WeakMap();
  }

  private close(open: Open): void {
    const scenario = open.scenario;
    try {
      scenario.finalHash = open.tipHash;
      // A test that edited the last state in place after its last call leaves
      // only the hash taken at the time.
      scenario.final = stateHash(open.tip) === open.tipHash ? JSON.parse(canon(summarize(open.tip))) : null;
      scenario.tags = tagsOf(open);
    } catch (err) {
      scenario.recorderError ??= `close: ${(err as Error).message}`;
    }
  }

  /** The open scenario standing on `state`, or a new one starting from it. */
  private scenarioFor(state: GameState): Open {
    const known = this.tips.get(state);
    // A test may edit a state in place between calls; then it is a new start.
    if (known !== undefined && known.tip === state && stateHash(state) === known.tipHash) return known;
    const json = JSON.stringify(state);
    const h = stateHash(state);
    if (!this.states.has(h)) this.states.set(h, json);
    const open: Open = {
      scenario: { initial: h, steps: [], finalHash: h, final: null, tags: { actions: [], events: [], prompts: [], ops: [], modifiers: [], modules: [] } },
      tip: state,
      tipHash: h,
      seen: { actions: new Set(), events: new Set(), prompts: new Set(), ops: new Set(), modifiers: new Set(), modules: new Set() },
    };
    noteState(open, state);
    this.open.push(open);
    this.current!.scenarios.push(open.scenario);
    this.tips.set(state, open);
    return open;
  }

  private moveTip(open: Open, state: GameState): void {
    open.tip = state;
    open.tipHash = stateHash(state);
    this.tips.set(state, open);
  }

  apply(state: GameState, action: Action, original: (s: GameState, a: Action) => ActionResult): ActionResult {
    if (this.current === undefined || this.depth > 0 || this.busy) return original(state, action);
    this.current.applyCalls += 1;
    let open: Open | undefined;
    let snapshot: Action | undefined;
    this.busy = true;
    try {
      open = this.scenarioFor(state);
      snapshot = JSON.parse(JSON.stringify(action)) as Action;
    } catch (err) {
      if (open !== undefined) open.scenario.recorderError ??= `before: ${(err as Error).message}`;
      open = undefined;
    } finally {
      this.busy = false;
    }

    let result: ActionResult;
    this.depth += 1;
    try {
      result = original(state, action);
    } catch (err) {
      if (open !== undefined && snapshot !== undefined) open.scenario.steps.push({ action: snapshot, throws: (err as Error).message });
      throw err;
    } finally {
      this.depth -= 1;
    }

    if (open !== undefined && snapshot !== undefined) {
      this.busy = true;
      try {
        if (result.ok) {
          open.scenario.steps.push({ action: snapshot, ok: true, h: stateHash(result.state), ev: hashOf(result.events) });
          noteResult(open, state, action, result);
          this.moveTip(open, result.state);
        } else {
          open.scenario.steps.push({ action: snapshot, ok: false, reason: result.reason });
          noteResult(open, state, action, result);
        }
      } catch (err) {
        open.scenario.recorderError ??= `after: ${(err as Error).message}`;
      } finally {
        this.busy = false;
      }
    }
    return result;
  }

  /** Any other engine function: counted when the test itself called it. */
  enter(key: string, original: (...args: unknown[]) => unknown, self: unknown, args: unknown[]): unknown {
    if (this.current === undefined || this.depth > 0 || this.busy) return original.apply(self, args);
    this.current.calls[key] = (this.current.calls[key] ?? 0) + 1;
    this.depth += 1;
    try {
      return original.apply(self, args);
    } finally {
      this.depth -= 1;
    }
  }

  legal(state: GameState, playerId: PlayerId, original: (s: GameState, p: PlayerId) => Action[]): Action[] {
    if (this.current === undefined || this.depth > 0 || this.busy) return original(state, playerId);
    this.current.legalCalls += 1;
    this.depth += 1;
    let result: Action[];
    try {
      result = original(state, playerId);
    } finally {
      this.depth -= 1;
    }
    this.busy = true;
    try {
      const open = this.scenarioFor(state);
      open.scenario.steps.push({ legal: playerId, ...brief(actionsDetail(result)) });
      open.seen.modules.add(11);
    } catch {
      // A legal-action question the recorder could not note is simply left out.
    } finally {
      this.busy = false;
    }
    return result;
  }
}
