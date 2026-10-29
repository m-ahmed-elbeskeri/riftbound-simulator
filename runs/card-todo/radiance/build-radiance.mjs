/**
 * Builds the Radiance (RAD) card list from two public sources and writes:
 *
 *   engine/reference/riftbound-cards-full.json    RAD printings (and Vendetta's
 *                                                 nine new alternate arts) appended
 *   engine/reference/radiance-overrides.json      every field not taken from the
 *                                                 official gallery, and why
 *   engine/reference/radiance-piltoverarchive.json  the second source, trimmed
 *   runs/card-todo/<group>-rad.json               one list per implementation group
 *
 * Sources (see engine/reference/CARD-DATA-SOURCE.md):
 *   gallery-cards.json  the official card gallery page's embedded card list
 *   pa-rad.json         piltoverarchive.com's public card list for the set
 *
 * The gallery is the authority for wording and numbers. Its type, domain and
 * tag fields are wrong or empty on about sixty Radiance cards (a spell marked
 * gear, a Fury card marked Chaos), so those three come from piltoverarchive,
 * which agrees with the set's number blocks (Fury 1-23, Calm 24-46, Mind 47-69,
 * Body 70-92, Chaos 93-115, Order 116-138) on every card and with each card's
 * own text and stats. The four official errata (2026-10-09) are applied.
 *
 * Usage: node build-radiance.mjs <dir holding gallery-cards.json and pa-rad.json>
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../..");
const src = process.argv[2];
if (!src) throw new Error("pass the directory holding gallery-cards.json and pa-rad.json");

const REF = path.join(root, "engine/reference/riftbound-cards-full.json");
const gallery = JSON.parse(fs.readFileSync(path.join(src, "gallery-cards.json"), "utf8"));
const pa = JSON.parse(fs.readFileSync(path.join(src, "pa-rad.json"), "utf8"));
const ref = JSON.parse(fs.readFileSync(REF, "utf8"));

/** Official errata, "Radiance Errata Updates" (playriftbound.com, 2026-10-09): old wording to new. */
const ERRATA = {
  "Elnuk Herd": ["give another friendly unit +3", "give a friendly unit +3"],
  "Forbidden Technique": [". Banish this.", ". Then banish this."],
  "Last Caress": ["this turn (even from face down) can", "this turn, even from face down, can"],
  "Neeko, Blending In": ["choose 3 different legends", "choose up to 3 different legends"],
};
/** Slips in the gallery text itself: wrong text, the right text, and how we know. */
const TYPOS = {
  "Rousing Display": ["play four to your base instead.disa", "play four to your base instead.", "stray fragment in the gallery text; piltoverarchive has the sentence without it"],
  "Runeblade Anvil": [":rb_energy_2::rb_rune_chaos:, :rb_exhaust:", ":rb_energy_2::rb_rune_fury:, :rb_exhaust:", "the printed card (official card image, RAD-012) shows the Fury symbol; piltoverarchive agrees"],
};

const fullName = (g) => (g.subtitle ? `${g.name}, ${g.subtitle}` : g.name);
const paCode = (g) => g.publicCode.replace(/\/\d+$/, "").replace("*", "");
const paBy = new Map(pa.map((v) => [v.variantNumber, v]));
const html = (g, key = "text") => (g[key] && g[key].richText && g[key].richText.body) || "";
const plain = (s) => s.replace(/<br\s*\/?>/g, "\n").replace(/<\/p>\s*<p>/g, "\n").replace(/<\/li>\s*<li>/g, "\n")
  .replace(/<li>/g, "\n- ").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&")
  .replace(/&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/\n{2,}/g, "\n").trim();

// Objects in the gallery's own shape, reused so corrected records look like their neighbours.
const typeObj = new Map(), superObj = new Map(), domainObj = new Map();
for (const c of [...ref, ...gallery]) {
  for (const t of c.cardType.type || []) if (!typeObj.has(t.id)) typeObj.set(t.id, t);
  for (const t of c.cardType.superType || []) if (!superObj.has(t.id)) superObj.set(t.id, t);
  for (const d of (c.domain && c.domain.values) || []) if (!domainObj.has(d.id)) domainObj.set(d.id, d);
}

const overrides = [];
const note = (g, field, from, to, why) => overrides.push({ publicCode: g.publicCode, name: fullName(g), field, gallery: from, used: to, source: why });

const refIds = new Set(ref.map((c) => c.id));
const refNames = new Set(ref.map((c) => c.name));
const added = [];
const cards = new Map(); // full name -> list record, from the card's main printing

const isMain = (g) => /^RAD-\d{3}\/167$/.test(g.publicCode) && g.collectorNumber <= 167;

for (const g of gallery) {
  const set = g.set.value.id;
  if (set !== "RAD" && !(set === "VEN" && !refIds.has(g.id))) continue;
  if (refIds.has(g.id)) continue;
  const rec = structuredClone(g);
  rec.name = fullName(g); // the file's older records carry "Name, Subtitle" in one field
  if (set === "VEN") {
    // A new alternate art of an older card: its tags should be the original printing's. One of the
    // nine (Curator of the Sands) carries its champion unit's tags in the gallery.
    const orig = ref.find((c) => c.name === rec.name);
    const mine = ((g.tags && g.tags.tags) || []).slice().sort().join(",");
    const theirs = orig ? ((orig.tags && orig.tags.tags) || []).slice().sort().join(",") : mine;
    if (orig && mine !== theirs) {
      note(g, "tags", (g.tags && g.tags.tags) || [], (orig.tags && orig.tags.tags) || [], `the card's original printing, ${orig.publicCode}`);
      if (orig.tags) rec.tags = structuredClone(orig.tags); else delete rec.tags;
    }
  }
  if (set === "RAD") {
    const v = paBy.get(paCode(g));
    const isRune = (g.cardType.type || []).some((t) => t.id === "rune");
    if (v && !isRune) {
      const c = v.card;
      const type = c.type.toLowerCase();
      const sup = c.super ? [c.super.toLowerCase()] : [];
      const galleryType = (g.cardType.type || []).map((t) => t.id).join("+");
      if (galleryType !== type) note(g, "cardType", galleryType || null, type, "piltoverarchive; matches the card's text and stats");
      rec.cardType = { label: "Card Type", type: [typeObj.get(type)] };
      if (sup.length) rec.cardType.superType = sup.map((s) => superObj.get(s));

      const want = c.colors.map((k) => k.name.toLowerCase());
      const domains = want.length ? want : ["colorless"];
      const galleryDomain = ((g.domain && g.domain.values) || []).map((d) => d.id).join("+");
      if (galleryDomain !== domains.join("+")) note(g, "domain", galleryDomain || null, domains.join("+"), "piltoverarchive; matches the set's number blocks");
      rec.domain = { label: "Domain", values: domains.map((d) => domainObj.get(d)) };

      // Tags: piltoverarchive's, plus the gallery's "Device" on gear (piltoverarchive omits that tag).
      const galleryTags = (g.tags && g.tags.tags) || [];
      const tags = [...(c.tags || [])].map((t) => (t === "Heimerdiner" ? "Heimerdinger" : t));
      if (type === "gear" && galleryTags.includes("Device") && !tags.includes("Device")) tags.push("Device");
      if ([...galleryTags].sort().join(",") !== [...tags].sort().join(",")) note(g, "tags", galleryTags, tags, "piltoverarchive (plus the gallery's Device tag on gear)");
      if (tags.length) rec.tags = { label: "Tags", tags }; else delete rec.tags;

      // Equipment: the gallery files the bonus under might on some records.
      if (type === "gear" && (c.mightBonus || 0) > 0 && !rec.mightBonus) {
        rec.mightBonus = { label: "Might Bonus", value: { id: c.mightBonus, label: `+${c.mightBonus}` } };
        note(g, "mightBonus", g.might ? g.might.value.id : null, c.mightBonus, "piltoverarchive; Equipment's bonus");
      }
      if (type !== "unit" && rec.might) { delete rec.might; }
      if (type === "unit" && g.might && c.might != null && g.might.value.id !== c.might && isMain(g) === false) {
        // An alternate printing that disagrees with the main one (Kai'Sa, Rebel's showcase): use the main printing's.
        note(g, "might", g.might.value.id, c.might, "the card's main printing");
        rec.might = { ...g.might, value: { ...g.might.value, id: c.might, label: String(c.might) } };
      }
    }
    const fix = ERRATA[rec.name];
    if (fix && rec.text && rec.text.richText) {
      const before = rec.text.richText.body;
      if (before.includes(fix[0])) {
        rec.text.richText.body = before.replace(fix[0], fix[1]);
        note(g, "text", fix[0], fix[1], "official errata, Radiance Errata Updates 2026-10-09");
      } else if (!before.includes(fix[1])) {
        throw new Error(`errata for ${rec.name}: neither wording found`);
      }
    }
    const typo = TYPOS[rec.name];
    if (typo && rec.text && rec.text.richText && rec.text.richText.body.includes(typo[0])) {
      rec.text.richText.body = rec.text.richText.body.replace(typo[0], typo[1]);
      note(g, "text", typo[0], typo[1], typo[2]);
    }
    // Alternate-art printings drop reminder text; the list uses the main printing.
    if (isMain(g) && !refNames.has(rec.name) && !isRune) {
      const item = {
        name: rec.name,
        set: "RAD",
        cardType: rec.cardType.type.map((t) => t.id),
        ...(rec.cardType.superType ? { superType: rec.cardType.superType.map((t) => t.id) } : {}),
        publicCode: rec.publicCode,
        domain: rec.domain.values.map((d) => d.id),
        text: plain(html(rec)),
        ...(html(rec, "effect") ? { effect: plain(html(rec, "effect")) } : {}),
        ...(rec.mightBonus ? { mightBonus: rec.mightBonus.value.id } : {}),
        ...(rec.energy ? { energy: rec.energy.value.id } : {}),
        ...(rec.might ? { might: rec.might.value.id } : {}),
        ...(rec.power ? { power: rec.power.value.id } : {}),
        ...(rec.tags ? { tags: rec.tags } : {}),
        rarity: rec.rarity.value.id,
      };
      cards.set(rec.name, item);
    }
  }
  added.push(rec);
}

// Three older cards whose wording changed in the gallery since the file was fetched.
const galleryById = new Map(gallery.map((c) => [c.id, c]));
const refreshed = [];
for (const c of ref) {
  const g = galleryById.get(c.id);
  if (!g || (c.cardType.type || []).some((t) => t.id === "rune")) continue;
  if (html(g) && html(g) !== html(c)) { refreshed.push(`${c.publicCode} ${c.name}`); c.text = g.text; }
}

const GROUPS = [
  ["fury-rad", (n) => n >= 1 && n <= 23], ["calm-rad", (n) => n >= 24 && n <= 46], ["mind-rad", (n) => n >= 47 && n <= 69],
  ["body-rad", (n) => n >= 70 && n <= 92], ["chaos-rad", (n) => n >= 93 && n <= 115], ["order-rad", (n) => n >= 116 && n <= 138],
  ["multi-rad", (n) => n >= 139 && n <= 156], ["neutral-rad", (n) => n >= 157 && n <= 167],
];
const num = (c) => +c.publicCode.match(/RAD-(\d{3})/)[1];
const summary = {};
for (const [group, inRange] of GROUPS) {
  const list = [...cards.values()].filter((c) => inRange(num(c))).sort((a, b) => num(a) - num(b));
  fs.writeFileSync(path.join(root, `runs/card-todo/${group}.json`), JSON.stringify(list, null, 1) + "\n");
  summary[group] = list.length;
}

fs.writeFileSync(REF, JSON.stringify([...ref, ...added]));
fs.writeFileSync(path.join(root, "engine/reference/radiance-overrides.json"), JSON.stringify(overrides, null, 1) + "\n");
const seen = new Set();
const paTrim = pa.filter((v) => !seen.has(v.card.id) && seen.add(v.card.id)).map((v) => ({
  variantNumber: v.variantNumber, name: v.card.name, type: v.card.type, super: v.card.super, colors: v.card.colors.map((k) => k.name),
  tags: v.card.tags, energy: v.card.energy, might: v.card.might, power: v.card.power, mightBonus: v.card.mightBonus,
  description: v.card.description, effect: v.card.effect, attachText: v.card.attachText,
}));
fs.writeFileSync(path.join(root, "engine/reference/radiance-piltoverarchive.json"), JSON.stringify(paTrim, null, 1) + "\n");

console.log("printings appended:", added.length, "| reference now", ref.length + added.length);
console.log("new cards by group:", summary, "total", Object.values(summary).reduce((a, b) => a + b, 0));
console.log("overrides:", overrides.length, Object.entries(overrides.reduce((m, o) => ((m[o.field] = (m[o.field] || 0) + 1), m), {})));
console.log("older cards refreshed:", refreshed.join("; "));
const have = new Set([...cards.values()].map(num));
console.log("main numbers with no card:", Array.from({ length: 167 }, (_, i) => i + 1).filter((n) => !have.has(n)).join(","));
