/**
 * The TypeScript half of `rb-sim`'s differential checks (port/SIM.md).
 *
 *   npx tsx sim/cli/sim-diff.ts games --games 348 --from 0 --seed 70000 --out games.jsonl
 *   npx tsx sim/cli/sim-diff.ts decks --seed 90000 --out deck-oracle.jsonl
 *   npx tsx sim/cli/sim-diff.ts matches --from 0 --count 55 --seed 80000 --out bo3-matches.jsonl
 *
 * `matches`: whole best-of-three Matches (sim-diff-matches.ts).
 *
 * `games` plays seeded random-agent games on random legal decks, cycling
 * through every Legend in both seats, and writes one line per game: the deck
 * text, the start and end state hashes, the winner, and a hash of every
 * decision (pick, kind, label, the state hash after each action, the legal-move
 * summary). `--from` lets several processes split one run. It records through
 * `recordTrace`, so a game that disagrees can be recorded in full with
 * `trace-record.ts --seed S --decks random:A,random:B --agents random,random`.
 *
 * `decks` writes `validateSpec` and `sideboarded` verdicts for random decks and
 * broken variants of them, the specs inline, and the same `randomDeck` draws.
 *
 * Run with tsx, never under vitest: `randomDeck` draws from the pool in order,
 * and that order differs under vitest (port/CARDS.md).
 */
import { writeFileSync } from "node:fs";
import { randomAgent } from "../agents/index.js";
import { CARD_POOL, eligibleMain, isSignature, legends } from "../cards.js";
import { clone, randomDeck, sideboarded, validateSpec } from "../deck.js";
import type { DeckSpec } from "../deck.js";
import { BANNED_CARDS } from "../engine.js";
import { mix, rng } from "../rng.js";
import { deckFor } from "../referee/cli-common.js";
import { recordTrace } from "../referee/trace.js";
import type { TraceLine } from "../referee/trace.js";
import { fnv64, hashLines } from "../../engine/referee/canon.js";
import { num, parseArgs } from "./args.js";
import { recordMatches } from "./sim-diff-matches.js";

const mode = process.argv[2] ?? "games";
const args = parseArgs(process.argv.slice(3));
const legendIds = legends().map((c) => c.id);

function playGames(): void {
  const games = num(args.games, legendIds.length);
  const from = num(args.from, 0);
  const base = num(args.seed, 70000);
  const out: string[] = [];
  for (let g = from; g < from + games; g += 1) {
    const seed = base + g;
    const pair: [string, string] = [legendIds[g % legendIds.length]!, legendIds[(g * 7 + 3) % legendIds.length]!];
    const decks: [DeckSpec, DeckSpec] = [deckFor(`random:${pair[0]}`, seed, 0), deckFor(`random:${pair[1]}`, seed, 1)];
    let start = "";
    const stepLines: string[] = [];
    const end = recordTrace({
      seed,
      decks,
      agents: [randomAgent(), randomAgent()],
      agentSpecs: ["random", "random"],
      write: (line: TraceLine) => {
        if (line.type === "start") start = line.h;
        if (line.type === "step") {
          stepLines.push(`${line.i}|${line.actor}|${line.pick}|${line.kind}|${line.label}|${line.h.join(",")}|${line.next}|${line.lm.n}|${line.lm.h}|${line.lm.o}`);
        }
      },
    });
    out.push(
      JSON.stringify({
        g,
        seed,
        legends: pair,
        decks: decks.map((d) => fnv64(JSON.stringify(d))),
        start,
        steps: end.steps,
        reason: end.reason,
        winner: end.winner,
        points: end.points,
        turn: end.turn,
        h: end.h,
        ...(end.error !== undefined ? { error: end.error } : {}),
        decisions: hashLines(stepLines),
      }),
    );
    console.log(`game ${g} seed ${seed} ${pair.join(" v ")}: ${end.steps} steps, ${end.reason}${end.error !== undefined ? ` (${end.error})` : ""}`);
  }
  writeFileSync(args.out ?? "sim-diff-games.jsonl", `${out.join("\n")}\n`);
}

/** The cases: what a list can get wrong, and each thing `sideboarded` checks. */
function deckCases(): void {
  const base = num(args.seed, 90000);
  const lines: string[] = [];
  const write = (row: unknown): void => {
    lines.push(JSON.stringify(row));
  };
  const check = (kind: string, spec: DeckSpec): void => write({ kind, spec, errors: validateSpec(spec) });

  // The same draws: Rust repeats `randomDeck` and must get this text and this verdict.
  legendIds.forEach((legend, i) => {
    const seed = mix(base + i, 7);
    const spec = randomDeck(rng(seed), legend);
    write({ kind: "random", seed, legend, spec, errors: validateSpec(spec) });
  });
  for (let i = 0; i < 40; i += 1) {
    const seed = mix(base + 1000 + i, 7);
    const spec = randomDeck(rng(seed));
    write({ kind: "random", seed, spec, errors: validateSpec(spec) });
  }

  const banned = [...CARD_POOL.values()].find((c) => BANNED_CARDS.includes(c.name))!;
  const neeko = [...CARD_POOL.values()].find((c) => (c.legendChoices ?? 0) > 0);
  const otherLegends = legendIds.slice(0, 5);
  legendIds.slice(0, 6).forEach((legend, i) => {
    const r = rng(mix(base + 2000 + i, 7));
    const spec = randomDeck(r, legend);
    const ids = Object.keys(spec.main).filter((id) => id !== spec.champion);
    const first = ids[0]!;
    const variant = (edit: (s: DeckSpec) => void): DeckSpec => {
      const s = clone(spec);
      edit(s);
      return s;
    };
    check("short", variant((s) => { delete s.main[first]; }));
    check("fourthCopy", variant((s) => { s.main[first] = 4; }));
    check("unknownCard", variant((s) => { s.main["no-such-card"] = 1; }));
    check("unknownBattlefield", variant((s) => { s.battlefields[0] = "no-such-battlefield"; }));
    check("badRuneDomain", variant((s) => { s.runes = { ...s.runes, nope: 1 } as DeckSpec["runes"]; }));
    check("runeCount", variant((s) => { const d = Object.keys(s.runes)[0] as keyof DeckSpec["runes"]; s.runes[d] = (s.runes[d] ?? 0) + 1; }));
    check("banned", variant((s) => { s.main[banned.id] = 1; }));
    check("championAbsent", variant((s) => { delete s.main[s.champion]; }));
    check("sameBattlefields", variant((s) => { s.battlefields[1] = s.battlefields[0]!; }));
    check("extraLegends", variant((s) => { s.extraLegends = otherLegends; }));
    if (neeko !== undefined) {
      check("neekoExtra", variant((s) => { s.main[neeko.id] = 1; s.extraLegends = otherLegends.slice(0, 2); }));
      check("neekoTooMany", variant((s) => { s.main[neeko.id] = 1; s.extraLegends = otherLegends; }));
      check("neekoDuplicate", variant((s) => { s.main[neeko.id] = 1; s.extraLegends = [otherLegends[0]!, otherLegends[0]!]; }));
      check("neekoNotALegend", variant((s) => { s.main[neeko.id] = 1; s.extraLegends = [first]; }));
      check("neekoInSideboard", variant((s) => { s.sideboard = { [neeko.id]: 1 }; s.extraLegends = otherLegends.slice(0, 1); }));
    }

    // Sideboards: ten legal cards not in the main deck, then what breaks one.
    const fresh = eligibleMain(CARD_POOL.get(legend)!).filter((c) => spec.main[c.id] === undefined && !isSignature(c)).map((c) => c.id);
    const side: Record<string, number> = {};
    for (const id of fresh.slice(0, 10)) side[id] = 1;
    const registered = variant((s) => { s.sideboard = side; });
    check("sideboard", registered);
    check("sideboardTooBig", variant((s) => { s.sideboard = { ...side, [fresh[10]!]: 1 }; }));
    check("sideboardCopies", variant((s) => { s.sideboard = { [first]: 3 }; }));
    check("sideboardBattlefield", variant((s) => { s.sideboard = { [s.battlefields[0]!]: 1 }; }));
    check("sideboardUnknown", variant((s) => { s.sideboard = { "no-such-card": 1 }; }));
    check("sideboardBanned", variant((s) => { s.sideboard = { [banned.id]: 1 }; }));
    const swap = (kind: string, swaps: [string, string][], champion?: string): void => {
      const { spec: after, errors } = sideboarded(registered, swaps, champion);
      write({ kind: "sideboarded", case: kind, spec: registered, swaps, ...(champion !== undefined ? { champion } : {}), after, errors });
    };
    const inCard = fresh[0]!;
    swap("one", [[inCard, first]]);
    swap("two", [[inCard, first], [fresh[1]!, ids[1]!]]);
    swap("notInSideboard", [[first, ids[1]!]]);
    swap("notInMain", [[inCard, fresh[1]!]]);
    swap("champion", [], spec.champion);
    swap("championGone", [[inCard, spec.champion]]);
    swap("championUnknown", [], "no-such-card");
    swap("backAndForth", [[inCard, first], [first, inCard]]);
  });
  writeFileSync(args.out ?? "deck-oracle.jsonl", `${lines.join("\n")}\n`);
  console.log(`${lines.length} cases`);
}

if (mode === "games") playGames();
else if (mode === "decks") deckCases();
else if (mode === "matches") recordMatches(args);
else throw new Error(`unknown mode '${mode}' (games, decks, matches)`);
