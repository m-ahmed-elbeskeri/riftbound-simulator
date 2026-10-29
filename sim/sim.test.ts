import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { checkInvariants } from "../engine/tests/invariants.js";
import { makeAgent } from "./agents/index.js";
import { CARD_POOL, legends } from "./cards.js";
import { crossover, deckKey, mutate, randomDeck, stockDecks, validateSpec } from "./deck.js";
import { abilitiesOf, applyAction, startGame } from "./engine.js";
import { modeOf } from "../engine/src/abilities.js";
import { NO_TARGET } from "../engine/src/decisions.js";
import { resolveDeck } from "./logs.js";
import { narrate, runGame } from "./game.js";
import { legalMoves, whoActs } from "./moves.js";
import { rng } from "./rng.js";
import { duelSetup } from "./setup.js";
import { fit, handTuned, holdThreat, loadModel, predict, value } from "./value.js";
import { FEATURE_NAMES, features } from "./features.js";
import { initMlp, mlpPredict, widenInputs } from "./nn.js";
import { ROW_SIZE, isOwnGoal, loadPolicy, priors } from "./policy.js";
import { loadExpert } from "./expert.js";
import { ENTITY_FEATURES, HIDDEN, N_ENTITY_FEATURES, entities } from "./entities.js";
import { chooseBattlefield } from "./battlefields.js";

describe("decks", () => {
  it("the five stock lists are legal", () => {
    for (const d of stockDecks()) expect(validateSpec(d), d.name).toEqual([]);
  });

  it("random, mutated and crossed-over lists stay legal for every legend", () => {
    const r = rng(42);
    for (const legend of legends()) {
      for (let i = 0; i < 40; i += 1) {
        const a = randomDeck(r, legend.id);
        const b = randomDeck(r, legend.id);
        const m = mutate(a, r).spec;
        const c = crossover(a, b, r);
        for (const d of [a, m, c]) expect(validateSpec(d), deckKey(d)).toEqual([]);
      }
    }
  });

  it("rejects cards outside the legend's domains", () => {
    const vex = stockDecks()[0]!;
    const offColour = [...CARD_POOL.values()].find(
      (c) => (c.type === "unit" || c.type === "spell") && (c.domains ?? []).some((d) => !["chaos", "calm"].includes(d)),
    )!;
    const bad = structuredClone(vex);
    const first = Object.keys(bad.main).find((id) => id !== bad.champion)!;
    bad.main[first] = (bad.main[first] ?? 1) - 1;
    bad.main[offColour.id] = (bad.main[offColour.id] ?? 0) + 1;
    expect(validateSpec(bad).some((e) => e.startsWith("outsideDomainIdentity"))).toBe(true);
  });
});

describe("moves", () => {
  it("tells two same-named battlefields apart in move labels", () => {
    const k = resolveDeck("kennen");
    const started = startGame(duelSetup(k, k, 5, ["zaun-warrens", "zaun-warrens"]));
    if (!started.ok) throw new Error("setup");
    let s = started.state;
    expect(s.battlefieldOrder.map((id) => s.cards[id]!.name)).toEqual(["Zaun Warrens", "Zaun Warrens"]);
    const g = makeAgent("greedy", loadModel());
    const r = rng(1);
    const destinations = new Set<string>();
    for (let i = 0; i < 400 && s.winner === null && destinations.size < 2; i += 1) {
      const actor = whoActs(s);
      const moves = legalMoves(s, actor);
      for (const m of moves) {
        const d = /^move .* to (Zaun Warrens.*)$/.exec(m.label)?.[1];
        if (d !== undefined) destinations.add(d);
      }
      s = moves[g.choose(s, actor, moves, r)]!.next;
    }
    expect([...destinations].sort()).toEqual(["Zaun Warrens (p1)", "Zaun Warrens (p2)"]);
  }, 60_000);

  // Found in a logged game (Kennen against Vex): with Vex on the board, every
  // Star-Crossed pairing listed after the one naming her recycled two runes,
  // because the payment plan for her [Deflect] tax was reused for the rest.
  it("charges the [Deflect] tax only on moves that target the Deflecting unit", () => {
    const g = readFileSync("runs/human/games.jsonl", "utf8").trim().split("\n").map((l) => JSON.parse(l) as { seed: number; decks: [never, never]; battlefields?: never; actions: never[] }).find((x) => x.seed === 269156573);
    expect(g, "the logged game this position comes from").toBeDefined();
    let s = (startGame({ ...duelSetup(g!.decks[0], g!.decks[1], g!.seed, g!.battlefields), allowBanned: true }) as { ok: true; state: import("./engine.js").GameState }).state;
    let checked = 0;
    for (const a of g!.actions) {
      if (checked === 0 && s.turn.number >= 9 && s.turn.player === "p1" && whoActs(s) === "p1" && s.chain.length === 0 && !s.pending) {
        const casts = legalMoves(s, "p1").filter((m) => m.label.startsWith("cast Star-Crossed"));
        for (const m of casts) {
          const recycled = Number(/recycle (\d+)/.exec(m.label)?.[1] ?? 0);
          expect(recycled, m.label).toBe(/Vex, Apathetic/.test(m.label) ? 2 : 1);
          checked += 1;
        }
      }
      // The log predates R346 (Focus passes when a played chain resolves in a
      // showdown), so its passes can name the wrong player now. Bridge them:
      // let the current holder pass first, and drop passes for a showdown
      // that has already closed. Nothing else in the log needs it.
      let res = applyAction(s, a);
      if (!res.ok && (a as { type: string }).type === "passFocus") {
        if (s.showdown === null) continue;
        const first = applyAction(s, { type: "passFocus", playerId: s.showdown.focus });
        if (first.ok) {
          s = first.state;
          res = s.showdown === null ? { ok: true, state: s, events: [] } : applyAction(s, a);
        }
      }
      // It also predates the engine no longer asking a "you may" whose
      // trigger has no legal target (R355.8): skip an answer to a question
      // that is not asked now.
      if (!res.ok && (a as { type: string }).type === "decide" && s.pending === null) continue;
      if (!res.ok) break;
      s = res.state;
    }
    expect(checked).toBeGreaterThan(4);
  }, 120_000);

  it("every offered move is legal, never a bare rune tap, and keeps the engine's invariants", () => {
    const decks = stockDecks();
    const r = rng(3);
    for (let g = 0; g < 4; g += 1) {
      let state = (startGame(duelSetup(decks[g]!, decks[(g + 1) % 5]!, g)) as { ok: true; state: import("./engine.js").GameState }).state;
      for (let step = 0; step < 400 && state.winner === null; step += 1) {
        const moves = legalMoves(state, whoActs(state));
        expect(moves.length).toBeGreaterThan(0);
        for (const m of moves) {
          const last = m.actions[m.actions.length - 1]!;
          expect(last.type === "activateAbility" && state.runes[last.sourceId] !== undefined).toBe(false);
        }
        const m = moves[Math.floor(r() * moves.length)]!;
        let s = state;
        for (const a of m.actions) {
          const before = s;
          const res = applyAction(s, a);
          expect(res.ok, `${m.label}: ${JSON.stringify(a)}`).toBe(true);
          if (!res.ok) return;
          s = res.state;
          checkInvariants(s, a, before);
        }
        state = s;
      }
    }
  });

  it("offers a paid play once runes can cover it", () => {
    const decks = stockDecks();
    let state = (startGame(duelSetup(decks[0]!, decks[1]!, 1)) as { ok: true; state: import("./engine.js").GameState }).state;
    let sawPaid = false;
    for (let step = 0; step < 200 && state.winner === null && !sawPaid; step += 1) {
      const moves = legalMoves(state, whoActs(state));
      sawPaid = moves.some((m) => m.actions.length > 1 && (m.kind === "play" || m.kind === "spell"));
      state = (moves.find((m) => m.kind === "endTurn") ?? moves.find((m) => m.kind === "decide") ?? moves[0]!).next;
    }
    expect(sawPaid).toBe(true);
  });
});

describe("games", () => {
  it("greedy games finish, and a logged game replays exactly", () => {
    const model = loadModel();
    const decks = stockDecks();
    const rec = runGame({
      seed: 11,
      decks: [decks[1]!, decks[3]!],
      agents: [makeAgent("greedy", model), makeAgent("greedy:temp=0.1", model)],
      model,
      recordMoves: true,
    });
    expect(rec.error).toBeUndefined();
    expect(rec.winner).not.toBeNull();
    let state = (startGame({ ...duelSetup(rec.decks[0], rec.decks[1], rec.seed), allowBanned: true }) as { ok: true; state: import("./engine.js").GameState }).state;
    for (const a of rec.actions) {
      const res = applyAction(state, a);
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      state = res.state;
    }
    expect(state.winner).toBe(rec.winner === 0 ? "p1" : "p2");
    expect(narrate(rec)).not.toContain("diverged");
  });

  it("the same seed and agents give the same game", () => {
    const model = loadModel();
    const decks = stockDecks();
    const play = () =>
      runGame({ seed: 5, decks: [decks[0]!, decks[4]!], agents: [makeAgent("greedy:temp=0.1", model), makeAgent("random", model)], model });
    const a = play();
    const b = play();
    expect(b.actions).toEqual(a.actions);
  });

  it("greedy beats random comfortably", () => {
    const model = loadModel();
    const decks = stockDecks();
    let wins = 0;
    for (let g = 0; g < 10; g += 1) {
      const seat = g % 2;
      const agents = seat === 0 ? [makeAgent("greedy", model), makeAgent("random", model)] : [makeAgent("random", model), makeAgent("greedy", model)];
      const rec = runGame({ seed: 100 + g, decks: [decks[g % 5]!, decks[(g + 2) % 5]!], agents: agents as [never, never], model });
      if (rec.winner === seat) wins += 1;
    }
    expect(wins).toBeGreaterThanOrEqual(8);
  });

  it("flags own goals and dead buffs: a pump on an enemy, a stun on a friend, a pump on a unit that can't fight", () => {
    const model = loadModel();
    const random = makeAgent("random", model);
    const r = rng(4);
    const checked = { bad: 0, good: 0, dead: 0 };
    for (let g = 0; g < 6; g += 1) {
      const started = startGame(duelSetup(resolveDeck(["yi", "kennen", "vex"][g % 3]!), resolveDeck("yi"), 600 + g));
      if (!started.ok) throw new Error("setup");
      let s = started.state;
      for (let step = 0; step < 2500 && s.winner === null; step += 1) {
        const actor = whoActs(s);
        const moves = legalMoves(s, actor);
        if (moves.length === 0) break;
        for (const m of moves) {
          const pump = /^cast (Discipline|Punch First|Onslaught) -> /.test(m.label);
          const stun = /^cast Back Off -> /.test(m.label);
          if (!pump && !stun) continue;
          const target = (m.actions[m.actions.length - 1] as { targets?: string[] }).targets?.[0];
          const perm = target === undefined ? undefined : s.permanents[target];
          if (perm === undefined) continue;
          const friendly = perm.controller === actor;
          if (pump && friendly) {
            // A friendly pump is wasted only when it is nothing but the pump
            // (Punch First; Discipline also draws) and the unit can't fight:
            // no fight where it stands, and it can't move into one this turn.
            if (/^cast Onslaught/.test(m.label)) continue;
            const at = perm.location.kind === "battlefield" ? perm.location.id : undefined;
            const fight = at !== undefined && (s.showdown?.battlefieldId === at || s.battlefields[at]?.contestedBy != null);
            const canMove = s.turn.player === actor && !perm.exhausted && perm.stunned !== true;
            const responding = s.chain.some((item) => (item as { controller?: string }).controller !== actor);
            const mightInHand = (s.players[actor]?.hand ?? []).some((id) => /"op":"(mutualDamage|swapMight)"/.test(JSON.stringify(s.cards[id]?.abilities ?? [])));
            const dead = /^cast Punch First/.test(m.label) && !fight && !canMove && !responding && !mightInHand;
            expect(isOwnGoal(s, actor, m), m.label).toBe(dead);
            checked[dead ? "dead" : "good"] += 1;
            continue;
          }
          const expected = pump ? !friendly : friendly;
          expect(isOwnGoal(s, actor, m), m.label).toBe(expected);
          checked[expected ? "bad" : "good"] += 1;
        }
        s = moves[random.choose(s, actor, moves, r)]!.next;
      }
    }
    expect(checked.bad).toBeGreaterThan(0);
    expect(checked.good).toBeGreaterThan(0);
    expect(checked.dead).toBeGreaterThan(0);
  }, 120_000);

  // R194.2 — a player at the Victory Score wins in the next cleanup. Combat
  // resolution queued none, so a winning conquest left the game running until
  // the following action (3 games in 60).
  it("a winning point ends the game in the action that scores it", () => {
    const model = loadModel();
    const names = ["yi", "vex", "kennen"];
    let wins = 0;
    for (let g = 0; g < 60; g += 1) {
      const started = startGame(duelSetup(resolveDeck(names[g % 3]!), resolveDeck(names[(g + 1) % 3]!), 300 + g));
      if (!started.ok) throw new Error("setup");
      let s = started.state;
      const agent = makeAgent("greedy:temp=0.3", model);
      const r = rng(g);
      for (let k = 0; k < 4000 && s.winner === null; k += 1) {
        const actor = whoActs(s);
        const moves = legalMoves(s, actor);
        if (moves.length === 0) break;
        const m = moves[agent.choose(s, actor, moves, r)]!;
        const reached = s.turnOrder.some((p) => (m.next.players[p]?.points ?? 0) >= 8 && (s.players[p]?.points ?? 0) < 8);
        if (reached) {
          expect(m.next.winner, `game ${g}, turn ${s.turn.number}: ${m.label}`).not.toBeNull();
          wins += 1;
        }
        s = m.next;
      }
    }
    expect(wins).toBeGreaterThan(40);
  }, 300_000);

  it("a hold threat is real: ending the turn under one loses the game, and the position is valued as lost", () => {
    const model = loadModel();
    const agents = [makeAgent("greedy:temp=0.3", model), makeAgent("greedy:temp=0.3", model)];
    const r = rng(8);
    const names = ["yi", "vex", "kennen"];
    let seen = 0;
    for (let g = 0; g < 24; g += 1) {
      const started = startGame(duelSetup(resolveDeck(names[g % 3]!), resolveDeck(names[Math.floor(g / 3) % 3]!), 700 + g));
      if (!started.ok) throw new Error("setup");
      let s = started.state;
      for (let step = 0; step < 3000 && s.winner === null; step += 1) {
        const actor = whoActs(s);
        const moves = legalMoves(s, actor);
        if (moves.length === 0) break;
        const threat = holdThreat(s);
        const end = moves.find((m) => m.kind === "endTurn");
        if (threat !== null && end !== undefined && actor === s.turn.player) {
          expect(end.next.winner, `game ${g}, turn ${s.turn.number}`).toBe(threat);
          expect(value(model, s, actor)).toBeLessThan(0.05);
          seen += 1;
        }
        s = moves[agents[actor === "p1" ? 0 : 1]!.choose(s, actor, moves, r)]!.next;
      }
    }
    expect(seen).toBeGreaterThan(3);
  }, 240_000);

  it("the tree search plays legal games and leaves a visit-share target for training", () => {
    const model = loadModel();
    const tree = makeAgent("tree:sims=12,ms=100000,explore=1", model);
    // Keep the last real search: a forced single-move decision clears it.
    let search: typeof tree.lastSearch;
    const watched = {
      ...tree,
      choose: (...a: Parameters<typeof tree.choose>) => {
        const i = tree.choose(...a);
        if (tree.lastSearch !== undefined) search = tree.lastSearch;
        return i;
      },
    };
    const rec = runGame({
      seed: 21,
      decks: [resolveDeck("vex"), resolveDeck("kennen")],
      agents: [watched, makeAgent("greedy", model)],
      model,
      recordMoves: true,
    });
    expect(rec.error).toBeUndefined();
    expect(rec.winner).not.toBeNull();
    expect(search).toBeDefined();
    expect(search!.target.length).toBe(search!.rows.length);
    expect(search!.target.reduce((a, b) => a + b, 0)).toBeCloseTo(1);
  }, 120_000);
});

describe("value model", () => {
  it("fitting lowers held-out loss on data with a real signal", () => {
    const r = rng(9);
    const base = handTuned();
    const xs: Float64Array[] = [];
    const ys: number[] = [];
    for (let i = 0; i < 3000; i += 1) {
      const x = new Float64Array(base.weights.length);
      x[0] = 1;
      for (let j = 1; j < x.length; j += 1) x[j] = r();
      xs.push(x);
      ys.push(r() < 1 / (1 + Math.exp(-(4 * x[5]! - 2))) ? 1 : 0);
    }
    const before = fit(xs, ys, { epochs: 0, init: base });
    const after = fit(xs, ys, { epochs: 300, init: base });
    expect(after.logLoss).toBeLessThan(before.logLoss);
    expect(predict(after.model, xs[0]!)).toBeGreaterThan(0);
  });
});

describe("new features", () => {
  it("a widened network scores exactly as the old one did", () => {
    const r = rng(3);
    const old = ["a", "b", "c"];
    const m = initMlp([3, 5, 1], r);
    m.mean = [0.1, 0.2, 0.3];
    m.std = [1, 2, 3];
    const wide = widenInputs(m, old, ["c", "new1", "a", "b", "new2"]);
    for (let k = 0; k < 20; k += 1) {
      const [a, b, c] = [r(), r(), r()];
      expect(mlpPredict(wide, [c, r(), a, b, r()])).toBeCloseTo(mlpPredict(m, [a, b, c]), 12);
    }
  });

  it("the trained v6 networks load against today's features, unchanged in what they already knew", () => {
    const v = loadModel("models/exit6/best-value.json");
    expect(v.mlpFeatures).toEqual([...FEATURE_NAMES]);
    const p = loadPolicy("models/exit6/best-policy.json");
    expect(p).not.toBeNull();
    const d = stockDecks()[6]!;
    const started = startGame(duelSetup(d, d, 5));
    if (!started.ok) throw new Error("setup");
    const f = features(started.state, "p1");
    expect(f.length).toBe(FEATURE_NAMES.length);
    for (const x of f) expect(Number.isFinite(x)).toBe(true);
    expect(priors(started.state, "p1", legalMoves(started.state, whoActs(started.state)), p, v).p.length).toBeGreaterThan(0);
  });
});

describe("battlefield choice", () => {
  it("chosen battlefields are the ones in play, and a replay rebuilds the same board", () => {
    const d = stockDecks()[6]!;
    const picks: [string, string] = [d.battlefields[1]!, d.battlefields[2]!];
    const started = startGame(duelSetup(d, d, 11, picks));
    if (!started.ok) throw new Error("setup");
    const inPlay = started.state.battlefieldOrder.map((id) => id.replace(/^p\d-/, ""));
    expect(inPlay).toEqual(picks);
    const g = makeAgent("greedy");
    const rec = runGame({ seed: 11, decks: [d, d], agents: [g, g], model: handTuned(), picks, recordMoves: true, maxSteps: 120 });
    expect(rec.battlefields).toEqual(picks);
    expect(narrate(rec)).not.toMatch(/setup failed|illegal/i);
  });

  it("the bot picks one of its own battlefields, preferring the better one by the table", () => {
    const d = stockDecks()[6]!;
    const table = { [d.legend]: { opp: { [d.battlefields[0]!]: { w: 2, n: 20 }, [d.battlefields[1]!]: { w: 18, n: 20 }, [d.battlefields[2]!]: { w: 10, n: 20 } } } };
    expect(chooseBattlefield(d, "opp", rng(1), table)).toBe(d.battlefields[1]);
    expect(d.battlefields).toContain(chooseBattlefield(d, "unknown-legend", rng(2), table));
  });
});

describe("targets (R355.8)", () => {
  it("no spell or ability is offered without a valid choice for every required target", () => {
    const refs = ["yi", "vex", "kennen", "akali", "diana", "teemo", "rengar", "leblanc"];
    const r = rng(77);
    const agent = makeAgent("random");
    let checked = 0;
    for (let game = 0; game < 16; game += 1) {
      const a = resolveDeck(refs[game % refs.length]!);
      const b = resolveDeck(refs[(game * 3 + 1) % refs.length]!);
      const started = startGame(duelSetup(a, b, 900 + game));
      if (!started.ok) throw new Error("setup");
      let s = started.state;
      for (let step = 0; step < 300 && s.winner === null; step += 1) {
        const actor = whoActs(s);
        const moves = legalMoves(s, actor);
        if (moves.length === 0) break;
        for (const m of moves) {
          const act = m.actions[m.actions.length - 1] as { type: string; cardId?: string; sourceId?: string; abilityIndex?: number; mode?: number; targets?: string[] };
          if (act.type !== "playSpell" && act.type !== "activateAbility") continue;
          const id = act.type === "playSpell" ? act.cardId! : act.sourceId!;
          if (s.runes[id] !== undefined) continue;
          const abilities = abilitiesOf(s, id).filter((x) => x.kind === "activated");
          const ability = act.type === "playSpell" ? abilities[0] : abilitiesOf(s, id)[act.abilityIndex ?? 0];
          if (ability === undefined || ability.kind !== "activated") continue;
          const filters = modeOf(ability, act.mode ?? 0).targeting?.filters ?? [];
          filters.forEach((f, i) => {
            if ((f as { optional?: boolean }).optional === true) return;
            const t = act.targets?.[i];
            expect(t, `${m.label}: required target ${i}`).toBeDefined();
            expect(t, `${m.label}: required target ${i}`).not.toBe(NO_TARGET);
            checked += 1;
          });
        }
        s = moves[agent.choose(s, actor, moves, r)]!.next;
      }
    }
    expect(checked).toBeGreaterThan(100);
  });
});

describe("expert games", () => {
  it("replays the curated games into well-formed policy examples", () => {
    const e = loadExpert("models/expert/sources.json");
    expect(e.missing).toEqual([]);
    expect(e.decisions.length).toBeGreaterThan(150);
    for (const d of e.decisions) {
      expect(d.rows.length).toBe(d.target.length);
      expect(d.target.filter((t) => t === 1).length).toBe(1);
      for (const row of d.rows) expect(row.length).toBe(ROW_SIZE);
    }
    // Excluded misclicks stay out.
    expect(e.decisions.some((d) => d.seed === 450632629 && (d.move === 33 || d.move === 112))).toBe(false);
  }, 60_000);
});

describe("entity encoding", () => {
  it("never shows the opponent's hand or face-down cards, and keeps a fixed width", () => {
    const g = makeAgent("greedy");
    const r = rng(12);
    for (const [a, b] of [["vex", "kennen"], ["yi", "vex"]] as const) {
      const started = startGame(duelSetup(resolveDeck(a), resolveDeck(b), 44));
      if (!started.ok) throw new Error("setup");
      let s = started.state;
      for (let step = 0; step < 250 && s.winner === null; step += 1) {
        const actor = whoActs(s);
        const moves = legalMoves(s, actor);
        if (moves.length === 0) break;
        const e = entities(s, "p1");
        expect(e.feats.length).toBe(e.names.length * N_ENTITY_FEATURES);
        const zh = ENTITY_FEATURES.indexOf("zone:hand");
        const zf = ENTITY_FEATURES.indexOf("zone:facedown");
        const op = ENTITY_FEATURES.indexOf("opp");
        e.names.forEach((name, k) => {
          const row = e.feats.subarray(k * N_ENTITY_FEATURES, (k + 1) * N_ENTITY_FEATURES);
          if (row[op] === 1) expect(row[zh], `opponent hand card ${name}`).toBe(0);
          if (row[op] === 1 && row[zf] === 1) expect(name).toBe(HIDDEN);
        });
        s = moves[g.choose(s, actor, moves, r)]!.next;
      }
    }
  }, 120_000);

  it("marks might that lasts only this turn, so a pump on a unit that can't fight isn't a bigger unit", () => {
    const g = makeAgent("greedy");
    const r = rng(3);
    const started = startGame(duelSetup(resolveDeck("yi"), resolveDeck("vex"), 9));
    if (!started.ok) throw new Error("setup");
    let s = started.state;
    // Play until a unit is on the board, then pump it for the turn.
    for (let step = 0; step < 200 && !Object.keys(s.permanents).some((id) => s.cards[id]?.type === "unit"); step += 1) {
      const actor = whoActs(s);
      const moves = legalMoves(s, actor);
      s = moves[g.choose(s, actor, moves, r)]!.next;
    }
    const unit = Object.keys(s.permanents).find((id) => s.cards[id]?.type === "unit")!;
    expect(unit).toBeDefined();
    const pumped = { ...s, modifiers: [...s.modifiers, { id: "test-pump", targetId: unit, modification: { layer: "arithmetic" as const, op: "addMight" as const, amount: 5 }, duration: "thisTurn" as const }] };
    const me = s.permanents[unit]!.controller;
    const rowOf = (st: typeof s) => {
      const e = entities(st, me);
      const k = e.names.indexOf(s.cards[unit]!.name);
      return e.feats.subarray(k * N_ENTITY_FEATURES, (k + 1) * N_ENTITY_FEATURES);
    };
    const tm = ENTITY_FEATURES.indexOf("tempMight");
    const tf = ENTITY_FEATURES.indexOf("temporary");
    const mi = ENTITY_FEATURES.indexOf("might");
    expect(rowOf(s)[tm]).toBe(0);
    expect(rowOf(s)[tf]).toBe(0);
    expect(rowOf(pumped)[tm]).toBeCloseTo(0.5);
    expect(rowOf(pumped)[tf]).toBe(1);
    expect(rowOf(pumped)[mi]! - rowOf(s)[mi]!).toBeCloseTo(0.5);
  }, 60_000);
});
