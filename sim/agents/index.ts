import { applyAction, opponentsOf } from "../engine.js";
import type { GameState, PlayerId } from "../engine.js";
import { legalMoves, whoActs } from "../moves.js";
import type { Move } from "../moves.js";
import type { Rng } from "../rng.js";
import { rng, shuffle } from "../rng.js";
import { handTuned, loadModel, value } from "../value.js";
import { FEATURE_OPTS } from "../features.js";
import { OWN_GOAL_PRIOR, loadPolicy, priors } from "../policy.js";
import type { PolicyModel } from "../policy.js";
import type { ValueModel } from "../value.js";

/**
 * An agent picks one of the moves on offer. It is handed the true state so the
 * engine can be driven, but the agents here only read what their seat could
 * know: evaluation looks at public counts, and search re-deals every hidden
 * card before looking ahead (see `determinize`).
 */
export interface Agent {
  name: string;
  choose(state: GameState, me: PlayerId, moves: Move[], r: Rng): number;
  /** Optional: the agent's own estimate of P(win) for `me` after its last choice. */
  lastValue?: number | undefined;
  /** Search agents: every move's feature row and the visit share it got — policy training data. */
  lastSearch?: { rows: number[][]; target: number[]; q?: number } | undefined;
}

const modelCache = new Map<string, ValueModel>();

/**
 * Parse "greedy", "greedy:temp=0.05", "mcts:iters=64,depth=2", "random".
 * A trailing "@path/to/model.json" gives the agent its own value model, which
 * is how a candidate model is played against the current one.
 */
export function makeAgent(spec: string, model?: ValueModel): Agent {
  // "@path" = value model; "@value=path;policy=path" = both.
  const [body, at] = spec.split("@");
  let policyPath = "models/policy.json";
  if (at !== undefined) {
    for (const part of at.split(";")) {
      if (part.startsWith("policy=")) policyPath = part.slice(7);
      else {
        const modelPath = part.startsWith("value=") ? part.slice(6) : part;
        let own = modelCache.get(modelPath);
        if (own === undefined) {
          own = loadModel(modelPath);
          modelCache.set(modelPath, own);
        }
        model = own;
      }
    }
  }
  const [kind, argString = ""] = body!.split(":");
  const args = Object.fromEntries(
    argString
      .split(",")
      .filter(Boolean)
      .map((kv) => {
        const [k, v] = kv.split("=");
        return [k!, Number(v)];
      }),
  ) as Record<string, number>;
  const loaded = model ?? loadModel();
  // `hold=0`: judge positions without the hold-threat check (A/B tests).
  const m = args.hold === 0 ? { ...loaded, holdCheck: false } : loaded;
  const agent = build(kind!, args, m, policyPath, spec);
  // `rest=0`: judge positions the old way, raw this-turn pumps included (A/B).
  if (args.settle === 1) {
    const choose = agent.choose.bind(agent);
    agent.choose = (...xs) => {
      ROLLOUT_SETTLE.on = true;
      try {
        return choose(...xs);
      } finally {
        ROLLOUT_SETTLE.on = false;
      }
    };
  }
  if (args.rest === 0) {
    const choose = agent.choose.bind(agent);
    agent.choose = (...xs) => {
      FEATURE_OPTS.atRest = false;
      try {
        return choose(...xs);
      } finally {
        FEATURE_OPTS.atRest = true;
      }
    };
  }
  return agent;
}

function build(kind: string, args: Record<string, number>, m: ValueModel, policyPath: string, spec: string): Agent {
  switch (kind) {
    case "random":
      return randomAgent();
    case "greedy":
      return greedyAgent(m, args.temp ?? 0, spec);
    case "mcts":
      return mctsAgent(
        m,
        { iters: args.iters ?? 48, depth: args.depth ?? 2, eps: args.eps ?? 0.15, ms: args.ms ?? 1500, width: args.width ?? 6, cheat: false },
        spec,
      );
    case "expert":
      // Expert iteration's searcher: PUCT over the policy's priors, simulations
      // on re-dealt hidden cards, leaves judged by the value model.
      return expertAgent(m, loadPolicy(policyPath), {
        sims: args.sims ?? 64, ms: args.ms ?? 1200, depth: args.depth ?? 2, eps: args.eps ?? 0.1,
        width: args.width ?? 10, c: args.c ?? 1.5, temp: args.temp ?? 0, tempTurns: args.tempturns ?? 4, cheat: false,
      }, spec);
    case "gumbel":
      // Gumbel AlphaZero-style root search: Sequential Halving over the top-m
      // moves. `explore=1` adds Gumbel noise (self-play); off for real games.
      return gumbelAgent(m, loadPolicy(policyPath), {
        sims: args.sims ?? 48, m: args.m ?? 8, depth: args.depth ?? 2, eps: args.eps ?? 0.1, ms: args.ms ?? 1500,
        explore: (args.explore ?? 0) > 0, cheat: (args.cheat ?? 0) > 0, netRollout: (args.rollout ?? 0) > 0, reply: (args.reply ?? 0) > 0,
      }, spec);
    case "tree":
      // AlphaZero-style tree search over both players' moves; leaves judged by
      // the value network, hidden cards re-dealt once per tree (`det` trees).
      return treeAgent(m, loadPolicy(policyPath), {
        sims: args.sims ?? 64, ms: args.ms ?? 1500, c: args.c ?? 1.5, det: args.det ?? 2,
        explore: (args.explore ?? 0) > 0, tempTurns: args.tempturns ?? 6,
        // `og`: the prior kept by own-goal moves (policy.ts); 1 turns it off.
        ownGoal: args.og ?? OWN_GOAL_PRIOR,
      }, spec);
    case "policy":
      // The policy network alone: no search, just its favourite move. Fast.
      return policyAgent(m, loadPolicy(policyPath), spec);
    case "oracle":
      // Perfect information: the same search, but on the true state — it sees
      // every hand and both decks in their real order, so its look-ahead
      // knows exactly what will be drawn. Deliberately unfair; a stress test.
      return mctsAgent(
        m,
        { iters: args.iters ?? 64, depth: args.depth ?? 2, eps: args.eps ?? 0.1, ms: args.ms ?? 2000, width: args.width ?? 8, cheat: true },
        spec,
      );
    default:
      throw new Error(`unknown agent '${spec}' (try random, greedy, greedy:temp=0.05, mcts:iters=64,depth=2, oracle)`);
  }
}

// ---------------------------------------------------------------------------

const PASSIVE = new Set(["pass", "focus", "endTurn"]);

/**
 * Uniform over moves, except that ending the turn or passing is only taken
 * when it comes up by chance against everything else — otherwise a random
 * player ends its turn every other action and no game develops.
 */
export function randomAgent(): Agent {
  return {
    name: "random",
    choose(_state, _me, moves, r) {
      const active = moves.map((m, i) => [m, i] as const).filter(([m]) => !PASSIVE.has(m.kind));
      if (active.length > 0 && r() < 0.8) return active[Math.floor(r() * active.length)]![1];
      return Math.floor(r() * moves.length);
    },
  };
}

// ---------------------------------------------------------------------------

export { settle } from "./settle.js";
import { settle } from "./settle.js";

export function greedyAgent(model: ValueModel, temp: number, name = "greedy"): Agent {
  const agent: Agent = {
    name,
    choose(_state, me, moves, r) {
      if (moves.length === 1) return 0;
      const scores = moves.map((m) => value(model, settle(m.next), me));
      let best = 0;
      if (temp > 0) {
        // Softmax sampling: self-play needs variety or every game is the same game.
        const mx = Math.max(...scores);
        const ws = scores.map((s) => Math.exp((s - mx) / temp));
        let t = r() * ws.reduce((a, b) => a + b, 0);
        best = ws.length - 1;
        for (let i = 0; i < ws.length; i += 1) {
          t -= ws[i]!;
          if (t <= 0) {
            best = i;
            break;
          }
        }
      } else {
        for (let i = 1; i < scores.length; i += 1) if (scores[i]! > scores[best]!) best = i;
      }
      agent.lastValue = scores[best];
      return best;
    },
  };
  return agent;
}

// ---------------------------------------------------------------------------

/**
 * Re-deal what `me` cannot see: the opponent's hand and deck are pooled and
 * shuffled back into the same sizes, and `me`'s own deck order is shuffled.
 * Deck *contents* stay known — as in a tournament where lists are public — but
 * which of them are in hand, and what's on top, are guessed afresh each time.
 */
export function determinize(state: GameState, me: PlayerId, r: Rng): GameState {
  const players = { ...state.players };
  for (const p of state.turnOrder) {
    const ps = players[p]!;
    if (p === me) {
      players[p] = { ...ps, mainDeck: shuffle(ps.mainDeck, r), runeDeck: shuffle(ps.runeDeck, r) };
    } else {
      const revealed = new Set(state.revealed);
      const known = ps.hand.filter((id) => revealed.has(id));
      const unknown = [...ps.hand.filter((id) => !revealed.has(id)), ...ps.mainDeck];
      const dealt = shuffle(unknown, r);
      const handSize = ps.hand.length - known.length;
      players[p] = {
        ...ps,
        hand: [...known, ...dealt.slice(0, handSize)],
        mainDeck: dealt.slice(handSize),
        runeDeck: shuffle(ps.runeDeck, r),
      };
    }
  }
  return { ...state, players };
}

/**
 * Playout move choice. Moves are judged raw by default, so a reaction on the
 * chain has done nothing yet and an attack hasn't fought; with `settle=1`
 * they're judged once their chain and showdown settle (see ROLLOUT_SETTLE).
 */
function rolloutPick(model: ValueModel, moves: Move[], actor: PlayerId, r: Rng, eps: number, settled = ROLLOUT_SETTLE.on): Move {
  if (moves.length === 1 || r() < eps) return moves[Math.floor(r() * moves.length)]!;
  let best = moves[0]!;
  let bestV = -1;
  for (const m of moves) {
    const v = value(model, settled ? settle(m.next) : m.next, actor);
    if (v > bestV) {
      bestV = v;
      best = m;
    }
  }
  return best;
}

/**
 * Determinized Monte Carlo search at the root: every iteration deals the
 * hidden cards afresh, plays the candidate move, then lets both sides play on
 * with a fast value-guided policy for `depth` turn changes before scoring the
 * position with the value model. UCB1 spends the budget on the moves that
 * look close. Slow next to greedy, but it sees an opponent's reply coming.
 */
export function mctsAgent(
  model: ValueModel,
  opts: { iters: number; depth: number; eps: number; ms: number; width: number; cheat: boolean },
  name = "mcts",
): Agent {
  const agent: Agent = {
    name,
    choose(state, me, moves, r) {
      if (moves.length === 1) return 0;
      // Prune to the most promising few by the greedy view first — search
      // budget spread over 40 near-identical target choices is budget wasted.
      const prior = moves.map((m) => value(model, settle(m.next), me));
      const order = prior.map((p, i) => [p, i] as const).sort((a, b) => b[0] - a[0]);
      // A clear favourite, or nothing much to choose between, isn't worth a search.
      if (order.length < 2 || order[0]![0] - order[1]![0] > 0.2 || moves.every((m) => m.kind === "decide")) {
        agent.lastValue = order[0]![0];
        return order[0]![1];
      }
      const width = Math.min(moves.length, opts.width);
      const cand = order.slice(0, width).map(([, i]) => i);
      const deadline = performance.now() + opts.ms;
      const n = new Array(width).fill(0);
      const w = new Array(width).fill(0);
      const seed = Math.floor(r() * 2 ** 31);

      for (let it = 0; it < opts.iters; it += 1) {
        if (it >= width && performance.now() > deadline) break;
        const total = it + 1;
        let pickI = 0;
        let bestU = -Infinity;
        for (let i = 0; i < width; i += 1) {
          const u =
            n[i] === 0
              ? 10 + prior[cand[i]!]!
              : w[i] / n[i] + 0.7 * Math.sqrt(Math.log(total) / n[i]);
          if (u > bestU) {
            bestU = u;
            pickI = i;
          }
        }
        const rr = rng(seed + it * 7919);
        const v = simulate(model, opts.cheat ? state : determinize(state, me, rr), me, moves[cand[pickI]!]!, opts, rr);
        n[pickI] += 1;
        w[pickI] += v;
      }
      let best = 0;
      for (let i = 1; i < width; i += 1) if (n[i] > n[best] || (n[i] === n[best] && w[i] > w[best])) best = i;
      agent.lastValue = n[best] > 0 ? w[best] / n[best] : prior[cand[best]!];
      return cand[best]!;
    },
  };
  return agent;
}

/**
 * The play-out policy inside a look-ahead is judged by a cheap linear model:
 * it runs for every legal move at every step, and a network there would eat
 * the search budget. The (possibly neural) value model judges only the leaf.
 */
const ROLLOUT_MODEL = handTuned();
/**
 * `settle=1` on an agent spec judges playout moves after their chain and
 * showdown resolve, so playouts use reactions and see attacks fail. Off by
 * default: each playout costs ~3x, and at equal time it tested no better
 * (94/200 in a Yi mirror at 250ms, CI 40 to 54%).
 */
const ROLLOUT_SETTLE = { on: false };

function simulate(
  model: ValueModel,
  start: GameState,
  me: PlayerId,
  move: Move,
  opts: { depth: number; eps: number; netRollout?: boolean; reply?: boolean },
  r: Rng,
): number {
  let s = start;
  for (const a of move.actions) {
    const res = applyAction(s, a);
    // The re-deal can make a move impossible (it spent a card the guess put
    // elsewhere); judge it on the true next state instead.
    if (!res.ok) return value(model, settle(move.next), me);
    s = res.state;
  }
  // `depth=0`: no playout at all. The value network judges the position the
  // move leads to, once its chain and any fight resolve (AlphaZero-style).
  if (opts.depth <= 0) return value(model, settle(s), me);
  const startTurn = s.turn.number;
  for (let step = 0; step < 80 && s.winner === null; step += 1) {
    if (s.turn.number - startTurn >= opts.depth) break;
    const actor = whoActs(s);
    const moves = legalMoves(s, actor);
    if (moves.length === 0) break;
    // Playouts normally use the cheap linear model; `rollout=1` plays both
    // sides with the full value network instead (slower, much less noisy).
    // `reply=1` plays only the opponent that way, judging each of its moves
    // once the chain and any fight resolve: the cheap playout never casts a
    // reaction or pulls a unit in with Charm, so the search never saw them coming.
    const opponentReply = opts.reply === true && actor !== me;
    const judge = model.mlp !== undefined && !opts.netRollout && !opponentReply ? ROLLOUT_MODEL : model;
    s = rolloutPick(judge, moves, actor, r, opts.eps, opponentReply || ROLLOUT_SETTLE.on).next;
  }
  return value(model, s, me);
}

export { opponentsOf };

// ---------------------------------------------------------------------------

export function policyAgent(model: ValueModel, policy: PolicyModel | null, name = "policy"): Agent {
  return {
    name,
    choose(state, me, moves) {
      if (moves.length === 1) return 0;
      const { p } = priors(state, me, moves, policy, model);
      return p.indexOf(Math.max(...p));
    },
  };
}

export function expertAgent(
  model: ValueModel,
  policy: PolicyModel | null,
  opts: { sims: number; ms: number; depth: number; eps: number; width: number; c: number; temp: number; tempTurns: number; cheat: boolean },
  name = "expert",
): Agent {
  const agent: Agent = {
    name,
    choose(state, me, moves, r) {
      agent.lastSearch = undefined;
      if (moves.length === 1) return 0;
      const { p, rows } = priors(state, me, moves, policy, model);
      const order = p.map((x, i) => [x, i] as const).sort((a, b) => b[0] - a[0]);
      const cand = order.slice(0, Math.min(opts.width, moves.length)).map(([, i]) => i);
      const n = new Array(cand.length).fill(0);
      const w = new Array(cand.length).fill(0);
      const deadline = performance.now() + opts.ms;
      const parentV = value(model, state, me);
      const seed = Math.floor(r() * 2 ** 31);
      for (let it = 0; it < opts.sims; it += 1) {
        if (it >= cand.length && performance.now() > deadline) break;
        const total = it;
        let pick = 0;
        let best = -Infinity;
        for (let k = 0; k < cand.length; k += 1) {
          // First-play urgency: unvisited moves start just under the parent's value.
          const q = n[k] > 0 ? w[k] / n[k] : parentV - 0.05;
          const u = q + opts.c * p[cand[k]!]! * Math.sqrt(total + 1) / (1 + n[k]);
          if (u > best) {
            best = u;
            pick = k;
          }
        }
        const rr = rng(seed + it * 7919);
        const start = opts.cheat ? state : determinize(state, me, rr);
        const v = simulate(model, start, me, moves[cand[pick]!]!, opts, rr);
        n[pick] += 1;
        w[pick] += v;
      }
      const visits = new Array(moves.length).fill(0);
      cand.forEach((mi, k) => (visits[mi] = n[k]));
      const sum = visits.reduce((a, b) => a + b, 0) || 1;
      agent.lastSearch = { rows, target: visits.map((v) => v / sum) };
      // Self-play explores early (sample by visits); otherwise the most-visited move.
      let chosen: number;
      if (opts.temp > 0 && state.turn.number <= opts.tempTurns) {
        const ws = visits.map((v) => Math.pow(v, 1 / opts.temp));
        let t = r() * ws.reduce((a, b) => a + b, 0);
        chosen = ws.length - 1;
        for (let i = 0; i < ws.length; i += 1) {
          t -= ws[i]!;
          if (t <= 0) {
            chosen = i;
            break;
          }
        }
      } else {
        let bk = 0;
        for (let k = 1; k < cand.length; k += 1) if (n[k] > n[bk] || (n[k] === n[bk] && w[k] / Math.max(1, n[k]) > w[bk] / Math.max(1, n[bk]))) bk = k;
        chosen = cand[bk]!;
      }
      const ck = cand.indexOf(chosen);
      agent.lastValue = ck >= 0 && n[ck] > 0 ? w[ck] / n[ck] : parentV;
      return chosen;
    },
  };
  return agent;
}

// ---------------------------------------------------------------------------
// Tree search (AlphaZero's PUCT). The root-only searches above judge each move
// by the position straight after it, so more simulations add nothing without
// playouts, and playouts with the entity network cost a network call per legal
// move per step. Here a simulation descends the tree, choosing each player's
// move by Q + c·P·√N/(1+n) from that player's side, and stops at the first new
// position: one value call, plus one policy call when a node is visited again.
// ---------------------------------------------------------------------------

interface TreeNode {
  s: GameState;
  /** P(win) for the searching player, from the value network (or the result). */
  v: number;
  terminal: boolean;
  actor?: PlayerId;
  moves?: Move[];
  p?: number[];
  n: number[];
  w: number[];
  kids: (TreeNode | undefined)[];
  visits: number;
}

/** A node for `s0`, skipping through forced single-move steps (passes, lone prompts). */
function treeNode(model: ValueModel, s0: GameState, me: PlayerId): TreeNode {
  let s = s0;
  let moves: Move[] | undefined;
  for (let step = 0; step < 40 && s.winner === null; step += 1) {
    const ms = legalMoves(s, whoActs(s));
    if (ms.length !== 1) {
      moves = ms;
      break;
    }
    s = ms[0]!.next;
  }
  const leaf = { n: [], w: [], kids: [], visits: 0 };
  if (s.winner !== null) return { s, v: s.winner === me ? 1 : 0, terminal: true, ...leaf };
  const v = value(model, settle(s), me);
  if (moves === undefined || moves.length === 0) return { s, v, terminal: true, ...leaf };
  return { s, v, terminal: false, moves, ...leaf };
}

/** Lazily give a node its policy prior and statistics, the second time it is reached. */
function expand(node: TreeNode, model: ValueModel, policy: PolicyModel | null, ownGoal?: number): void {
  if (node.p !== undefined) return;
  node.actor = whoActs(node.s);
  node.p = priors(node.s, node.actor, node.moves!, policy, model, ownGoal).p;
  node.n = new Array<number>(node.moves!.length).fill(0);
  node.w = new Array<number>(node.moves!.length).fill(0);
  node.kids = new Array<TreeNode | undefined>(node.moves!.length).fill(undefined);
}

/** The index maximising Q + c·P·√(N+1)/(1+n), Q from the mover's side. */
function puct(p: number[], n: number[], w: number[], visits: number, c: number, mine: boolean, fpu: number): number {
  let pick = 0;
  let best = -Infinity;
  for (let i = 0; i < p.length; i += 1) {
    const q = n[i]! > 0 ? (mine ? w[i]! / n[i]! : 1 - w[i]! / n[i]!) : fpu;
    const u = q + (c * p[i]! * Math.sqrt(visits + 1)) / (1 + n[i]!);
    if (u > best) {
      best = u;
      pick = i;
    }
  }
  return pick;
}

export function treeAgent(
  model: ValueModel,
  policy: PolicyModel | null,
  opts: { sims: number; ms: number; c: number; det: number; explore: boolean; tempTurns: number; ownGoal?: number },
  name = "tree",
): Agent {
  const agent: Agent = {
    name,
    choose(state, me, moves, r) {
      agent.lastSearch = undefined;
      if (moves.length === 1) return 0;
      const { p: rootP, rows } = priors(state, me, moves, policy, model, opts.ownGoal);
      // Self-play: Dirichlet(1) noise on the root prior, so it tries moves
      // the policy underrates.
      let prior = rootP;
      if (opts.explore) {
        const e = moves.map(() => -Math.log(Math.max(1e-12, r())));
        const t = e.reduce((a, b) => a + b, 0);
        prior = rootP.map((x, i) => 0.75 * x + (0.25 * e[i]!) / t);
      }
      const visits = new Array<number>(moves.length).fill(0);
      const wins = new Array<number>(moves.length).fill(0);
      const deadline = performance.now() + opts.ms;
      const trees = Math.max(1, Math.min(opts.det, opts.sims));
      const per = Math.max(1, Math.floor(opts.sims / trees));
      const seed = Math.floor(r() * 2 ** 31);
      const parentV = value(model, settle(state), me);
      let sims = 0;
      for (let t = 0; t < trees; t += 1) {
        // Hidden cards re-dealt once per tree; my moves replayed on that deal.
        const start = determinize(state, me, rng(seed + t * 7919));
        const rootKid = (i: number): TreeNode => {
          let s = start;
          for (const a of moves[i]!.actions) {
            const res = applyAction(s, a);
            if (!res.ok) return treeNode(model, moves[i]!.next, me);
            s = res.state;
          }
          return treeNode(model, s, me);
        };
        const kids = new Array<TreeNode | undefined>(moves.length).fill(undefined);
        const rn = new Array<number>(moves.length).fill(0);
        const rw = new Array<number>(moves.length).fill(0);
        let rootVisits = 0;
        for (let k = 0; k < per; k += 1) {
          if (sims >= moves.length && performance.now() > deadline) break;
          sims += 1;
          const pick = puct(prior, rn, rw, rootVisits, opts.c, true, parentV - 0.05);
          const path: [TreeNode, number][] = [];
          let v: number;
          const first = kids[pick];
          if (first === undefined) {
            const made = rootKid(pick);
            kids[pick] = made;
            v = made.v;
          } else {
            // Descend until a new position or the end of the game.
            let node: TreeNode = first;
            for (;;) {
              if (node.terminal) {
                v = node.v;
                break;
              }
              expand(node, model, policy, opts.ownGoal);
              const mine = node.actor === me;
              const i = puct(node.p!, node.n, node.w, node.visits, opts.c, mine, (mine ? node.v : 1 - node.v) - 0.05);
              path.push([node, i]);
              const next = node.kids[i];
              if (next === undefined) {
                const made = treeNode(model, node.moves![i]!.next, me);
                node.kids[i] = made;
                v = made.v;
                break;
              }
              node = next;
            }
          }
          for (const [nd, i] of path) {
            nd.n[i] = nd.n[i]! + 1;
            nd.w[i] = nd.w[i]! + v;
            nd.visits += 1;
          }
          rn[pick] = rn[pick]! + 1;
          rw[pick] = rw[pick]! + v;
          rootVisits += 1;
        }
        for (let i = 0; i < moves.length; i += 1) {
          visits[i] = visits[i]! + rn[i]!;
          wins[i] = wins[i]! + rw[i]!;
        }
      }
      SEARCH_STATS.decisions += 1;
      SEARCH_STATS.sims += sims;
      const total = visits.reduce((a, b) => a + b, 0) || 1;
      const q = (i: number) => (visits[i]! > 0 ? wins[i]! / visits[i]! : 0);
      let chosen = 0;
      if (opts.explore && state.turn.number <= opts.tempTurns) {
        // Early self-play moves are sampled by visit share, for variety.
        let t = r() * total;
        chosen = moves.length - 1;
        for (let i = 0; i < moves.length; i += 1) {
          t -= visits[i]!;
          if (t <= 0) {
            chosen = i;
            break;
          }
        }
      } else {
        for (let i = 1; i < moves.length; i += 1) {
          if (visits[i]! > visits[chosen]! || (visits[i] === visits[chosen] && q(i) > q(chosen))) chosen = i;
        }
      }
      const qc = visits[chosen]! > 0 ? q(chosen) : parentV;
      // Training target: at a few dozen simulations, visit counts are mostly
      // the prior plus the root noise, so the network would learn its own
      // guesses back. Gumbel AlphaZero's improved policy instead moves the
      // (noise-free) prior by each move's searched value, the parent's value
      // standing in for moves the search never tried.
      const maxVisits = Math.max(...visits);
      const improved = softmaxOf(
        rootP.map((x, i) => Math.log(Math.max(x, 1e-9)) + (C_VISIT + maxVisits) * C_SCALE * (visits[i]! > 0 ? q(i) : parentV)),
      );
      agent.lastSearch = { rows, target: improved, q: qc };
      agent.lastValue = qc;
      return chosen;
    },
  };
  return agent;
}

/** Forget per-agent models loaded by path, so a rewritten file is re-read. */
export function clearModelCache(): void {
  modelCache.clear();
}

// ---------------------------------------------------------------------------
// Gumbel search (Danihelka et al., "Policy improvement by planning with
// Gumbel", the Gumbel AlphaZero/MuZero root): sample Gumbel noise on the
// policy's logits, keep the top-m moves, and run Sequential Halving — each
// round splits the budget evenly over the survivors and drops the weaker half
// by g + logit + σ(q). Strong with small budgets, and it gives a principled
// improved-policy training target: softmax(logit + σ(completed q)).
// ---------------------------------------------------------------------------

/** Searched decisions and simulations run, for measuring what a time budget buys. */
export const SEARCH_STATS = { decisions: 0, sims: 0 };

const C_VISIT = 50;
const C_SCALE = 0.1;

function gumbelNoise(r: Rng): number {
  const u = Math.min(1 - 1e-12, Math.max(1e-12, r()));
  return -Math.log(-Math.log(u));
}

export function gumbelAgent(
  model: ValueModel,
  policy: PolicyModel | null,
  opts: { sims: number; m: number; depth: number; eps: number; ms: number; explore: boolean; cheat: boolean; netRollout?: boolean; reply?: boolean },
  name = "gumbel",
): Agent {
  const agent: Agent = {
    name,
    choose(state, me, moves, r) {
      agent.lastSearch = undefined;
      if (moves.length === 1) return 0;
      const { p, rows } = priors(state, me, moves, policy, model);
      const logits = p.map((x) => Math.log(Math.max(x, 1e-9)));
      const g = moves.map(() => (opts.explore ? gumbelNoise(r) : 0));
      const n = new Array(moves.length).fill(0);
      const w = new Array(moves.length).fill(0);
      const parentV = value(model, state, me);
      const q = (i: number) => (n[i] > 0 ? w[i] / n[i] : parentV);
      const maxN = () => Math.max(...n);
      const sigma = (qi: number) => (C_VISIT + maxN()) * C_SCALE * qi;
      let alive = moves.map((_, i) => i).sort((a, b) => g[b]! + logits[b]! - (g[a]! + logits[a]!)).slice(0, Math.min(opts.m, moves.length));
      const rounds = Math.max(1, Math.ceil(Math.log2(alive.length)));
      const deadline = performance.now() + opts.ms;
      const seed = Math.floor(r() * 2 ** 31);
      let sim = 0;
      for (let round = 0; round < rounds && alive.length > 1; round += 1) {
        const per = Math.max(1, Math.floor(opts.sims / (rounds * alive.length)));
        for (const i of alive) {
          for (let k = 0; k < per; k += 1) {
            if (sim >= alive.length && performance.now() > deadline) break;
            const rr = rng(seed + sim * 7919);
            sim += 1;
            const start = opts.cheat ? state : determinize(state, me, rr);
            w[i] += simulate(model, start, me, moves[i]!, opts, rr);
            n[i] += 1;
          }
        }
        alive = alive.sort((a, b) => g[b]! + logits[b]! + sigma(q(b)) - (g[a]! + logits[a]! + sigma(q(a)))).slice(0, Math.max(1, Math.ceil(alive.length / 2)));
      }
      SEARCH_STATS.decisions += 1;
      SEARCH_STATS.sims += sim;
      const chosen = alive[0]!;
      // Improved policy target over every move: unvisited moves get the
      // "completed" value (the parent's value estimate) in place of q.
      const improved = softmaxOf(moves.map((_, i) => logits[i]! + sigma(q(i))));
      agent.lastSearch = { rows, target: improved, q: q(chosen) };
      agent.lastValue = q(chosen);
      return chosen;
    },
  };
  return agent;
}

function softmaxOf(zs: number[]): number[] {
  const mx = Math.max(...zs);
  const es = zs.map((z) => Math.exp(z - mx));
  const s = es.reduce((a, b) => a + b, 0);
  return es.map((e) => e / s);
}
