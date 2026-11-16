/**
 * The tournament list importer (`sim/cli/import-decklists.ts`) and the lists it
 * wrote: names map to engine ids exactly, a list is never completed, and the
 * TypeScript validator agrees with what `rb-deck-pool` put in the manifest.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TIER_FOLDER, cardIndex, convert, entries, fileStem, foldLookalikes, inField, parseSource, rankOf } from "./decklists.js";
import type { SourceEvent, SourceList } from "./decklists.js";
import { validateSpec } from "./deck.js";
import type { DeckSpec } from "./deck.js";

const index = cardIndex();

// A legal Kennen list. Its Nocturne, Horrifying and Rhasa the Sunderer, banned
// on 23 Nov 2026, became Salvage and Shadow Order Disciple.
const KENNEN = `
# a comment
event: Test Open
slug: test-open
date: 2026-10-24
players: 100
source: https://example.com/event

list: 1st 8-0-0 | Nаm Dаng
url: https://example.com/deck
L: 1 Kennen, Heart of the Tempest
C: 1 Kennen, Storm of Shuriken
R: 9 Chaos Rune; 3 Order Rune
B: 1 Minefield; 1 Ruined Monastery; 1 Zaun Warrens
M: 2 Bedeviling Stranger; 3 Traveling Merchant; 3 Trifarian Captain; 1 Ezreal, Prodigy; 2 Fizz, Trickster; 2 Tornado Warrior; 2 Salvage; 3 Tail-Cloaked Matriarch; 3 Shadow Order Disciple; 3 Seal of Discord; 2 Last Rites; 2 Gust; 3 Lightning Rush; 1 Flash; 2 Ride the Wind; 2 Switcheroo; 1 Shadows of the Past; 2 Star-Crossed
S: 1 Abandon; 2 An Offer You Can't Refuse
`;

function only(text: string): { event: SourceEvent; list: SourceList } {
  const event = parseSource(text)[0]!;
  return { event, list: event.lists[0]! };
}

describe("reading a source file", () => {
  it("reads entries written by name or by code, with the commas of card names intact", () => {
    expect(entries("3 Fizz, Trickster; 2 Gust")).toEqual([
      { n: 3, what: "Fizz, Trickster" },
      { n: 2, what: "Gust" },
    ]);
    expect(entries("1 RAD-149, 3 VEN-044")).toEqual([
      { n: 1, what: "RAD-149" },
      { n: 3, what: "VEN-044" },
    ]);
    expect(entries(undefined)).toEqual([]);
  });

  it("refuses a field it does not know, rather than dropping a section", () => {
    expect(() => parseSource("event: x\nslug: y\nlist: 1st | p\nQ: 1 Gust")).toThrow(/unknown field/);
  });

  it("folds the lookalike letters sites put in player names", () => {
    expect(foldLookalikes("Nаm Dаng")).toBe("Nam Dang");
    expect(foldLookalikes("Dаn’s")).toBe("Dan's");
    expect(foldLookalikes("쓰레기캔")).toBe("쓰레기캔");
  });
});

describe("the rule for the field", () => {
  it("reads a placing", () => {
    expect(rankOf("1st 12-0-2")).toBe(1);
    expect(rankOf("Top8")).toBe(8);
    expect(rankOf("Top 16 3-1-0")).toBe(16);
    expect(rankOf("121st 6-5-0")).toBe(121);
    expect(rankOf("41.2k views")).toBe(Number.POSITIVE_INFINITY);
  });

  it("is top 8 from 32 players, the top three from 16, nothing below", () => {
    expect(inField(1, "8th", 32)).toBe(true);
    expect(inField(1, "Top8", 755)).toBe(true);
    expect(inField(1, "9th", 755)).toBe(false);
    expect(inField(1, "3rd", 16)).toBe(true);
    expect(inField(1, "4th", 31)).toBe(false);
    expect(inField(1, "1st", 15)).toBe(false);
    expect(inField(2, "1st", 755)).toBe(false);
    expect(inField(1, "1st", undefined)).toBe(false);
  });
});

describe("converting a list", () => {
  it("maps names to ids, keeps the source's order, and writes the provenance", () => {
    const { event, list } = only(KENNEN);
    const { deck, errors, skipped } = convert(event, list, index);
    expect(skipped).toBeUndefined();
    expect(errors).toEqual([]);
    expect(deck!.legend).toBe("heart-of-the-tempest");
    expect(deck!.champion).toBe("kennen-storm-of-shuriken");
    // The main deck's key order decides shuffles: the Champion's own section, then as written.
    expect(Object.keys(deck!.main).slice(0, 3)).toEqual(["kennen-storm-of-shuriken", "bedeviling-stranger", "traveling-merchant"]);
    expect(Object.keys(deck!.runes)).toEqual(["chaos", "order"]);
    expect(deck!.sideboard).toEqual({ abandon: 1, "an-offer-you-cant-refuse": 2 });
    expect(deck).toMatchObject({ source: "https://example.com/deck", event: "Test Open", date: "2026-10-24", players: 100, placing: "1st 8-0-0", player: "Nam Dang", tier: 1, field: true });
  });

  it("adds a Champion's own section to the copies in the main deck", () => {
    const text = KENNEN.replace("2 Star-Crossed\n", "1 Star-Crossed; 1 Kennen, Storm of Shuriken\n");
    const { event, list } = only(text);
    const { deck } = convert(event, list, index);
    expect(deck!.main["kennen-storm-of-shuriken"]).toBe(2);
  });

  it("reads card codes, and a Champion named without a count is one entry of the main deck", () => {
    const text = `event: x
slug: x
date: 2026-10-25
players: 105
source: https://example.com/x
list: 1st | p
L: 1 UNL-189
C: Lillia, Fae Fawn
R: 7 Calm Rune, 5 Mind Rune
B: 1 SFD-217, 1 UNL-205, 1 UNL-209
M: 1 UNL-082, 3 OGN-043, 3 OGN-045, 3 OGN-058, 3 OGN-060, 3 OGN-095, 3 OGN-103, 3 UNL-069, 3 UNL-078, 3 UNL-083, 2 OGN-046, 2 SFD-042, 2 RAD-032, 1 OGN-092, 1 OGN-093, 1 OGN-097, 1 OGN-123, 1 SFD-036, 1 SFD-053
`;
    const { event, list } = only(text);
    const { deck, errors } = convert(event, list, index);
    expect(errors).toEqual([]);
    expect(deck!.legend).toBe("bashful-bloom");
    expect(deck!.main["lillia-fae-fawn"]).toBe(1);
    expect(deck!.sideboard).toBeUndefined();
  });

  it("skips a list it cannot read in full, and says why; it never completes one", () => {
    const short = only(KENNEN.replace("2 Star-Crossed\n", "1 Star-Crossed\n"));
    expect(convert(short.event, short.list, index).skipped).toMatch(/main deck holds 39/);
    const unknown = only(KENNEN.replace("2 Star-Crossed", "2 No Such Card"));
    expect(convert(unknown.event, unknown.list, index).skipped).toMatch(/not in the engine: No Such Card/);
    const noRunes = only(KENNEN.replace("R: 9 Chaos Rune; 3 Order Rune\n", ""));
    expect(convert(noRunes.event, noRunes.list, index).skipped).toMatch(/rune deck holds 0/);
    const noBf = only(KENNEN.replace("1 Minefield; ", ""));
    expect(convert(noBf.event, noBf.list, index).skipped).toMatch(/2 battlefields/);
  });

  it("passes on what the validator says about a complete list", () => {
    const { event, list } = only(KENNEN.replace("; 2 Star-Crossed\n", "\n").replace("2 Gust;", "4 Gust;"));
    const { deck, errors } = convert(event, list, index);
    expect(deck).toBeDefined();
    expect(errors).toContain("tooManyCopies");
  });

  it("records Neeko's chosen legends when a source names them, and skips a Neeko list that does not", () => {
    const named = only(KENNEN.replace("S: 1 Abandon", "X: 1 Rengar, Pridestalker; 1 Vex, Gloomist\nS: 1 Abandon"));
    expect(convert(named.event, named.list, index).deck!.extraLegends).toEqual(["pridestalker", "gloomist"]);
    const silent = only(KENNEN.replace("S: 1 Abandon", "S: 1 Neeko, Blending In; 1 Abandon"));
    expect(convert(silent.event, silent.list, index).skipped).toMatch(/does not name them/);
  });

  it("names a file by event, place and Legend, and keeps two of a placing apart", () => {
    const { event, list } = only(KENNEN);
    const taken = new Set<string>();
    expect(fileStem(event, list, "heart-of-the-tempest", taken)).toBe("test-open-1st-heart-of-the-tempest");
    expect(fileStem(event, list, "heart-of-the-tempest", taken)).toBe("test-open-1st-heart-of-the-tempest-2");
    expect(fileStem({ ...event, tier: 2 }, list, "loose-cannon", taken)).toBe("loose-cannon");
  });
});

interface Manifest {
  train: { source: string; legend: string; tier: number; field?: boolean; legendLists: number; deck: DeckSpec }[];
  heldout: { source: string; legend: string; deck: DeckSpec }[];
  exam: { source: string }[];
  illegal: { source: string; errors: string[] }[];
  legendsMissing: string[];
}

describe("the lists in decks/tournament", () => {
  const manifest = JSON.parse(readFileSync("decks/pool/manifest.json", "utf8")) as Manifest;
  // The tier folders, and the stand-ins for lists a ban made illegal (`python -m rift.repair_pool`).
  const folders = [...Object.values(TIER_FOLDER), "repaired"].map((f) => join("decks/tournament", f).replaceAll("\\", "/"));
  const files = folders.filter((folder) => existsSync(folder)).flatMap((folder) =>
    readdirSync(folder)
      .filter((f) => f.endsWith(".json"))
      .map((f) => `${folder}/${f}`),
  );
  const pooled = new Set([...manifest.train, ...manifest.heldout].map((d) => d.source));
  const illegal = new Set(manifest.illegal.map((d) => d.source));

  it("a list a ban made illegal has a repaired stand-in in the pool", () => {
    const repaired = files.filter((f) => f.startsWith("decks/tournament/repaired/"));
    const played = new Map(repaired.map((f) => [JSON.parse(readFileSync(f, "utf8")).played as string, f]));
    for (const d of manifest.illegal.filter((d) => d.source.startsWith("decks/tournament/"))) {
      if (!d.errors.every((e) => e.startsWith("bannedCard"))) continue;
      const standIn = played.get(d.source);
      expect(standIn, `${d.source} has no repaired stand-in`).toBeDefined();
      expect(pooled.has(standIn!), `${standIn} is not in the pool`).toBe(true);
    }
    for (const f of repaired) expect(illegal.has(JSON.parse(readFileSync(f, "utf8")).played), `${f} stands in for a legal list`).toBe(true);
  });

  it("are all in the manifest, in train, heldout or illegal, and the two validators agree", () => {
    expect(files.length).toBeGreaterThan(40);
    for (const file of files) {
      const errors = validateSpec(JSON.parse(readFileSync(file, "utf8")) as DeckSpec);
      if (errors.length > 0) expect(illegal.has(file), `${file}: ${errors.join(", ")}`).toBe(true);
      else expect(pooled.has(file), `${file} is legal to TypeScript and not in the pool`).toBe(true);
    }
  });

  it("carry their provenance and a date in the Radiance format", () => {
    for (const file of files) {
      const deck = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
      for (const key of ["source", "event", "date", "placing", "player", "tier"]) expect(deck[key], `${file}: ${key}`).toBeDefined();
      if (deck.tier === 1) {
        expect(typeof deck.players, file).toBe("number");
        expect((deck.date as string) >= "2026-10-16", `${file} is from before Radiance`).toBe(true);
      }
    }
  });

  it("are what the manifest holds, sideboards and order included", () => {
    for (const d of [...manifest.train, ...manifest.heldout]) {
      const file = JSON.parse(readFileSync(d.source, "utf8")) as DeckSpec;
      expect(Object.keys(d.deck.main)).toEqual(Object.keys(file.main));
      expect(d.deck.main).toEqual(file.main);
      expect(d.deck.sideboard).toEqual(file.sideboard);
    }
  });

  it("the exam stays decks/exam", () => {
    const exam = readdirSync("decks/exam").map((f) => `decks/exam/${f}`);
    expect(manifest.exam.map((d) => d.source).sort()).toEqual(exam.sort());
  });
});
