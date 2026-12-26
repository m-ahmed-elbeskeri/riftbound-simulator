/**
 * `npm run viewer` — a local web app for watching what the simulator does:
 *
 *   - every run folder (gauntlets, evolutions, training, live games)
 *   - any logged game replayed on a board, move by move, with the win-chance line
 *   - evolution and training progress charts
 *   - "play now": start a fresh game between any two decks and agents
 *
 * Games are replayed from their seed + actions through the engine on request,
 * so nothing extra has to be logged for the viewer to work.
 */
import { createServer } from "node:http";
import type { ServerResponse } from "node:http";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, stockDecks } from "../deck.js";
import { card } from "../cards.js";
import type { DeckSpec } from "../deck.js";
import type { GameRecord } from "../game.js";
import { PROPER_DECKS, RunDir, loadGames, readJsonl, resolveDeck } from "../logs.js";
import { GamePool } from "../pool.js";
import { CARD_ART } from "../../engine/src/ui/card-art.js";
import { builderApi } from "./builder-api.js";
import { framesOf } from "./frames.js";
import { sessionResult, act, debugSessions, endSession, groupMove, newSession, startSession, viewWithCoach } from "./human.js";
import { knownNetworks } from "./netbot.js";
import { matchAct, matchView, newMatch } from "./match.js";
import type { GameHost, MatchAction, Side } from "./match.js";

/** Games of a Match are ordinary two-person sessions: the first player creates, and is p1. */
const MATCH_HOST: GameHost = {
  start: ({ first, second, firstBattlefield, secondBattlefield, seed }) =>
    newSession({ deck: first, botDeck: second, bot: "human", seat: 0, seed, autoPass: true, autoEnd: false, battlefield: firstBattlefield, otherBattlefield: secondBattlefield }),
  result: sessionResult,
  finished: (record) => new RunDir("human", "matches").append("matches.jsonl", record),
};

const PORT = Number(process.env.PORT ?? 5174);
/** Tokens the gallery prints under a variant name. Sand Soldier, Mech and Tentacle have no printed art. */
const TOKEN_ART: Record<string, string> = {
  Recruit: "https://cmsassets.rgpub.io/sanity/images/dsfx7636/game_data_live/08b9ccf225fc2ae9eb9b5668e5361b09789210ee-744x1039.png?accountingTag=RB",
  // SFD-T02 isn't in Riot's gallery; riftbound.gg hosts the printed token.
  "Sand Soldier": "https://static.dotgg.gg/riftbound/cards/SFD-T02.webp",
};
const ROOT = resolve(".");
const HTML = join(ROOT, "sim", "viewer", "index.html");

const gameCache = new Map<string, { mtime: number; games: GameRecord[] }>();
function gamesOf(run: string): GameRecord[] {
  const dir = join("runs", run);
  const file = join(dir, "games.jsonl");
  if (!existsSync(file)) return [];
  const mtime = statSync(file).mtimeMs;
  const hit = gameCache.get(run);
  if (hit && hit.mtime === mtime) return hit.games;
  const games = loadGames(file);
  gameCache.set(run, { mtime, games });
  return games;
}

function runKind(dir: string): string {
  if (existsSync(join(dir, "candidates.jsonl"))) return "evolve";
  if (existsSync(join(dir, "iterations.jsonl"))) return "train";
  if (existsSync(join(dir, "insights.md"))) return "insights";
  if (existsSync(join(dir, "games.jsonl"))) return "games";
  return "other";
}

function listRuns() {
  if (!existsSync("runs")) return [];
  return readdirSync("runs")
    .filter((d) => statSync(join("runs", d)).isDirectory())
    .map((d) => ({ name: d, kind: runKind(join("runs", d)), mtime: statSync(join("runs", d)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
}

function runDetail(run: string) {
  const dir = join("runs", run);
  const read = (f: string) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), "utf8") : null);
  const games = gamesOf(run).map((g, i) => ({
    i,
    decks: [g.decks[0].name, g.decks[1].name],
    agents: g.agents,
    winner: g.winner,
    points: g.points,
    turns: g.turns,
    seed: g.seed,
    replayable: g.moves.length > 0,
    tags: [...new Set(g.highlights.map((h) => h.tag))],
    score: g.highlights.length,
  }));
  let evolution = null;
  const cands = readJsonl<{ gen: number; id: string; rate: number; games: number; origin: string }>(join(dir, "candidates.jsonl"));
  if (cands.length > 0) {
    const byGen = new Map<number, typeof cands>();
    for (const c of cands) byGen.set(c.gen, [...(byGen.get(c.gen) ?? []), c]);
    evolution = [...byGen].map(([gen, cs]) => {
      const sorted = [...cs].sort((a, b) => b.rate - a.rate);
      const stock = cs.find((c) => c.origin === "stock list");
      return {
        gen,
        best: sorted[0]!.rate,
        bestId: sorted[0]!.id,
        bestOrigin: sorted[0]!.origin,
        mean: cs.reduce((a, c) => a + c.rate, 0) / cs.length,
        stock: stock?.rate ?? null,
        all: cs.map((c) => c.rate),
      };
    });
  }
  const training = readJsonl<Record<string, unknown>>(join(dir, "iterations.jsonl"));
  return {
    name: run,
    kind: runKind(dir),
    report: read("report.md") ?? read("insights.md") ?? read("model.md"),
    highlights: read("highlights.md"),
    bestDeck: read("best-deck.json") !== null ? describe(JSON.parse(read("best-deck.json")!) as DeckSpec) : null,
    updated: Math.max(0, ...readdirSync(dir).map((f) => statSync(join(dir, f)).mtimeMs)),
    games,
    evolution,
    training: training.length > 0 ? training : null,
  };
}

/**
 * The field after the 2026-11-23 bans (`python -m rift.bans --since 2026-11-14`): each Legend's best list from the
 * events played under the bans, and any other deck `ranking.json` places (the deck builder's). Only the Legends
 * with a top list since the bans have a weight, and only those (and ranked decks) are offered. In order of strength
 * once `ranking.json` is there (written from the post-ban matrix: `rank`, `note`), else by the Legend's share of
 * the top lists since the bans (`weights.json`). The first field after the bans, `decks/postban-2026-11-23`, was
 * repaired from the lists played before them.
 */
const POSTBAN = "decks/postban-2026-12-26";
/** The deck finder's best builds (`python -m rift.deck_finder`, plan C11), its README's table giving each one's rate. */
const FOUND = "decks/found-2026-11-15";

function postbanDecks(): { ref: string; spec: DeckSpec; group: string; order: number; note: string }[] {
  const read = (f: string) => {
    try {
      return JSON.parse(readFileSync(join(POSTBAN, f), "utf8")) as Record<string, unknown>;
    } catch {
      return null;
    }
  };
  const weights = (read("weights.json") ?? {}) as Record<string, number>;
  const ranking = read("ranking.json") as Record<string, { rank: number; note: string }> | null;
  const out: { ref: string; spec: DeckSpec; group: string; order: number; note: string }[] = [];
  // The field's decks, and any other the ranking placed (the deck builder's, say).
  const stems = new Set([...Object.keys(weights).filter((k) => weights[k]! > 0), ...Object.keys(ranking ?? {})]);
  for (const stem of stems) {
    const weight = weights[stem] ?? 0;
    if (!existsSync(join(POSTBAN, `${stem}.json`))) continue;
    try {
      const spec = resolveDeck(`${POSTBAN}/${stem}.json`);
      const ranked = ranking?.[stem];
      out.push({
        ref: `${POSTBAN}/${stem}.json`,
        spec,
        group: "postban",
        order: ranked?.rank ?? 1000 - weight * 100,
        note: (ranked?.note ?? `${Math.round(weight * 100)}% of the top lists since the bans`) + (stem.endsWith("-repaired") ? " · repaired" : stem.startsWith("built-") ? " · built by the deck builder" : ""),
      });
    } catch {
      // A file that is not a deck is not offered.
    }
  }
  return out.sort((a, b) => a.order - b.order);
}

/**
 * The deck finder's decks, first in the post-ban list: each Legend's best found build (`found-*`), then the new ones
 * built from nothing (`new-*`), in the order of their rate in its check (README.md's table).
 */
function foundDecks(): { ref: string; spec: DeckSpec; group: string; order: number; note: string }[] {
  let readme = "";
  try {
    readme = readFileSync(join(FOUND, "README.md"), "utf8");
  } catch {
    return [];
  }
  const out: { ref: string; spec: DeckSpec; group: string; order: number; note: string }[] = [];
  for (const m of readme.matchAll(/^\| `([^`]+\.json)` \| [^|]+ \| (found|new) \| ([\d.]+)% \|\r?$/gm)) {
    const [, file, kind, rate] = m;
    try {
      const spec = resolveDeck(`${FOUND}/${file}`);
      out.push({
        ref: `${FOUND}/${file}`,
        spec,
        group: "postban",
        order: (kind === "found" ? -200 : -100) - Number(rate) / 100,
        note: `${kind === "found" ? "Found by the deck finder" : "New, built from nothing by the deck finder"} · ${Math.round(Number(rate))}% in its check (best of three, a few points high)`,
      });
    } catch {
      // A file that is not a deck is not offered.
    }
  }
  return out;
}

function deckOptions(): { ref: string; name: string; legendName: string; championName: string; cards: { name: string; n: number; type: string; cost: number }[]; battlefieldNames: string[]; text: string; spec: DeckSpec; proper?: string; group?: string; order?: number; note?: string }[] {
  const stock: { ref: string; spec: DeckSpec; proper?: string }[] = stockDecks().map((spec, i) => ({ ref: String(i), spec }));
  // The proper decks (sim/playtest/PLAYTEST.md) are marked with their alias, so the play
  // menu can offer just those; one that isn't a stock list (Irelia) is added under its alias.
  for (const alias of PROPER_DECKS) {
    const spec = resolveDeck(alias);
    const same = stock.find((d) => d.spec.name === spec.name && d.spec.legend === spec.legend);
    if (same !== undefined) same.proper = alias;
    else stock.push({ ref: alias, spec, proper: alias });
  }
  const folder = (dir: string) =>
    existsSync(dir)
      ? readdirSync(dir)
          .filter((f) => f.endsWith(".json"))
          .flatMap((f) => {
            // Other JSON can live next to decks (e.g. a sideboard); skip anything that isn't one.
            try {
              const spec = resolveDeck(`${dir}/${f}`);
              if (typeof spec.legend !== "string" || typeof spec.main !== "object" || spec.main === null) return [];
              describe(spec);
              return [{ ref: `${dir}/${f}`, spec }];
            } catch {
              return [];
            }
          })
      : [];
  return [...stock, ...folder("decks/evolved"), ...folder("decks/coached"), ...folder("decks/custom"), ...folder("decks/built"), ...foundDecks(), ...postbanDecks()].map(({ ref, spec, proper, group, order, note }: { ref: string; spec: DeckSpec; proper?: string; group?: string; order?: number; note?: string }) => ({
    ref,
    ...(proper !== undefined ? { proper } : {}),
    ...(group !== undefined ? { group, order, note } : {}),
    name: spec.name,
    legendName: card(spec.legend).name,
    championName: card(spec.champion).name,
    cards: Object.entries(spec.main).map(([id, n]) => ({ name: card(id).name, n, type: card(id).type, cost: card(id).cost.energy })).sort((a, b) => a.cost - b.cost || a.name.localeCompare(b.name)),
    battlefieldNames: spec.battlefields.map((b) => card(b).name),
    text: describe(spec),
    spec,
  }));
}

let pool: GamePool | null = null;
let liveSeed = Date.now() % 1_000_000;
async function playLive(a: string, b: string, agents: string[], seed?: number) {
  pool ??= new GamePool(2);
  const decks: [DeckSpec, DeckSpec] = [resolveDeck(a), resolveDeck(b)];
  const res = await pool.play({ seed: seed ?? liveSeed++, decks, agents: [agents[0]!, agents[1] ?? agents[0]!], keep: "full" });
  const run = new RunDir("live", "live");
  run.append("games.jsonl", res.rec);
  return { index: gamesOf("live").length - 1 };
}

function send(res: ServerResponse, code: number, body: unknown, type = "application/json") {
  res.writeHead(code, { "content-type": type, "cache-control": "no-store" });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
}

export const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
  const p = url.pathname;
  try {
    if (p === "/" || p === "/index.html") return send(res, 200, readFileSync(HTML, "utf8"), "text/html; charset=utf-8");
    if (p === "/table.js") return send(res, 200, readFileSync(join(ROOT, "sim", "viewer", "table.js"), "utf8"), "text/javascript; charset=utf-8");
    const asset = p.match(/^\/assets\/([a-z0-9-]+\.(png|webm|jpg))$/);
    if (asset) {
      const type = asset[2] === "webm" ? "video/webm" : asset[2] === "jpg" ? "image/jpeg" : "image/png";
      const body = readFileSync(join(ROOT, "sim", "viewer", "assets", asset[1]!));
      // Browsers stream video with Range requests; answer them with 206s.
      const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
      if (range) {
        const start = range[1] ? Number(range[1]) : 0;
        const end = range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1;
        res.writeHead(206, {
          "content-type": type,
          "content-range": `bytes ${start}-${end}/${body.length}`,
          "accept-ranges": "bytes",
          "content-length": end - start + 1,
          "cache-control": "max-age=86400",
        });
        res.end(body.subarray(start, end + 1));
        return;
      }
      res.writeHead(200, { "content-type": type, "content-length": body.length, "accept-ranges": "bytes", "cache-control": "max-age=86400" });
      res.end(body);
      return;
    }
    if (p === "/builder") return send(res, 200, readFileSync(join(ROOT, "sim", "viewer", "builder.html"), "utf8"), "text/html; charset=utf-8");
    const staticFile = p.match(/^\/(menu|table|theme|builder|md|play)\.(js|css)$/);
    if (staticFile) {
      const type = staticFile[2] === "js" ? "text/javascript; charset=utf-8" : "text/css; charset=utf-8";
      return send(res, 200, readFileSync(join(ROOT, "sim", "viewer", `${staticFile[1]}.${staticFile[2]}`), "utf8"), type);
    }
    if (p === "/theme.css") return send(res, 200, readFileSync(join(ROOT, "sim", "viewer", "theme.css"), "utf8"), "text/css; charset=utf-8");
    if (p === "/table.css") return send(res, 200, readFileSync(join(ROOT, "sim", "viewer", "table.css"), "utf8"), "text/css; charset=utf-8");
    if (p === "/api/machine") {
      // The self-taught bot's state, for the main menu.
      // models/current holds the champion the game plays; source.txt names the run it came from.
      const current = "models/current";
      const src = join(current, "source.txt");
      const dir = existsSync(src) ? readFileSync(src, "utf8").trim() : current;
      const gens = existsSync(dir) ? readdirSync(dir).filter((f) => /^gen\d+-policy\.json$/.test(f)).length : 0;
      const hasPolicy = existsSync(join(current, "best-policy.json"));
      const runs = listRuns().filter((r) => r.kind === "train" || r.name.startsWith("exit"));
      const latest = runs[0];
      let lastIter: unknown = null;
      if (latest && existsSync(join("runs", latest.name, "iterations.jsonl"))) {
        const lines = readFileSync(join("runs", latest.name, "iterations.jsonl"), "utf8").trim().split(String.fromCharCode(10)).filter(Boolean);
        if (lines.length) lastIter = JSON.parse(lines[lines.length - 1]!);
      }
      return send(res, 200, { generation: gens, trained: hasPolicy, training: latest ? (Date.now() - latest.mtime < 10 * 60_000) : false, lastIter });
    }
    if (p === "/api/runs") return send(res, 200, listRuns());
    if (p === "/api/decks") return send(res, 200, deckOptions());
    if (p === "/api/art") return send(res, 200, { ...CARD_ART, ...TOKEN_ART });
    if (p === "/api/debug/sessions") return send(res, 200, debugSessions());
    // Trained networks the bot can be (`net:<checkpoint>`, netbot.ts).
    if (p === "/api/networks") return send(res, 200, knownNetworks());
    if (p.startsWith("/api/builder/")) {
      let body = "";
      for await (const chunk of req) body += chunk;
      const reply = await builderApi(req.method ?? "GET", p, url.searchParams, body ? (JSON.parse(body) as Record<string, unknown>) : {});
      return send(res, reply.status, reply.body);
    }
    if (p.startsWith("/api/match")) {
      let body = "";
      for await (const chunk of req) body += chunk;
      const data = body ? (JSON.parse(body) as Record<string, unknown>) : {};
      const side: Side = data.as === "b" ? "b" : "a";
      if (p === "/api/match/new") {
        const id = newMatch(MATCH_HOST, resolveDeck(String(data.deckA)), resolveDeck(String(data.deckB)), typeof data.seed === "number" ? data.seed : undefined);
        return send(res, 200, matchView(MATCH_HOST, id, "a"));
      }
      const mm = p.match(/^\/api\/match\/([^/]+)(\/act)?$/);
      if (mm) {
        if (mm[2] === "/act") matchAct(MATCH_HOST, mm[1]!, side, data.action as MatchAction);
        return send(res, 200, matchView(MATCH_HOST, mm[1]!, side));
      }
    }
    if (p.startsWith("/api/human")) {
      let body = "";
      for await (const chunk of req) body += chunk;
      const data = body ? (JSON.parse(body) as Record<string, unknown>) : {};
      const hints = url.searchParams.get("hints") === "1";
      // The last step the browser has drawn: the steps after it come back to be replayed.
      const sinceParam = url.searchParams.get("since");
      const since = sinceParam !== null && /^\d+$/.test(sinceParam) ? Number(sinceParam) : undefined;
      if (p === "/api/human/new") {
        const id = await startSession({
          deck: resolveDeck(String(data.deck)),
          botDeck: resolveDeck(String(data.botDeck)),
          bot: String(data.bot ?? "greedy"),
          seat: data.seat === 1 ? 1 : 0,
          ...(typeof data.seed === "number" ? { seed: data.seed } : {}),
          autoPass: data.autoPass !== false,
          autoEnd: data.autoEnd !== false,
          ...(typeof data.battlefield === "string" && data.battlefield !== "random" ? { battlefield: data.battlefield } : {}),
        });
        return send(res, 200, await viewWithCoach(id, hints));
      }
      const m = p.match(/^\/api\/human\/([^/]+)(\/move|\/end|\/group)?$/);
      if (m) {
        const id = m[1]!;
        // Two-person games: each request says which seat it speaks for.
        const as = data.as === "p1" || data.as === "p2" ? data.as : undefined;
        if (m[2] === "/move") await act(id, Number(data.i), as);
        if (m[2] === "/group") await groupMove(id, (data.uids as string[]) ?? [], String(data.where));
        if (m[2] === "/end") {
          endSession(id);
          return send(res, 200, { ok: true });
        }
        return send(res, 200, await viewWithCoach(id, hints, as, since));
      }
    }
    const runMatch = p.match(/^\/api\/run\/([^/]+)$/);
    if (runMatch) return send(res, 200, runDetail(decodeURIComponent(runMatch[1]!)));
    const gameMatch = p.match(/^\/api\/game\/([^/]+)\/(\d+)$/);
    if (gameMatch) {
      const rec = gamesOf(decodeURIComponent(gameMatch[1]!))[Number(gameMatch[2])];
      if (!rec) return send(res, 404, { error: "no such game" });
      if (rec.moves.length === 0) return send(res, 400, { error: "this game was logged as a summary only (no moves) — only full records replay" });
      return send(res, 200, {
        meta: { decks: rec.decks.map((d) => ({ name: d.name, text: describe(d) })), agents: rec.agents, winner: rec.winner, seed: rec.seed, highlights: rec.highlights, points: rec.points, turns: rec.turns },
        frames: framesOf(rec),
      });
    }
    if (p === "/api/live" && req.method === "POST") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const { a, b, agents, seed } = JSON.parse(body) as { a: string; b: string; agents: string[]; seed?: number };
      return send(res, 200, await playLive(a, b, agents, seed));
    }
    return send(res, 404, { error: "not found" });
  } catch (err) {
    return send(res, 500, { error: (err as Error).message });
  }
});

server.listen(PORT, () => {
  console.log(`Riftbound viewer: http://localhost:${PORT}`);
});
