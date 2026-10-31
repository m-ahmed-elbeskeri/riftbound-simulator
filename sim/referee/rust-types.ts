/**
 * Phase A2 of the v2 plan: Rust types for the card data, generated from the
 * engine's own TypeScript types, so the two cannot drift apart by hand. It
 * starts at `CardInstance` (engine/src/state.ts) and follows every type it
 * reaches: abilities, effects, conditions, filters, costs.
 *
 * How TypeScript shapes become serde shapes:
 * - a union of objects that all carry a string-literal tag (`op`, `kind`,
 *   `type`, ...) becomes an internally tagged enum, one variant per tag value;
 * - a union of string literals becomes a plain enum, each variant renamed to
 *   its literal;
 * - any other union becomes an untagged enum (objects first, strictest
 *   first, then literals, then primitives);
 * - `Record<K, V>` and `Partial<Record<K, V>>` become `IndexMap<Str, V>`,
 *   because the engine reads some of them in key order (port/DETERMINISM.md);
 * - an optional property becomes `Option<T>`, skipped when absent;
 * - `number` becomes `i64` (the export holds no fractions; the round-trip
 *   test would catch one), `true` alone becomes `True`, `boolean` is `bool`;
 * - a type that contains itself (other than through a Vec or a map) is boxed.
 * Every struct and variant denies unknown fields, so a field the generator
 * missed fails the round-trip test instead of being dropped.
 * Doc comments, with their rule citations, are carried over.
 *
 * `sim/cli/gen-rust-types.ts` writes the file; `sim/port-data.test.ts` fails
 * when the committed file is out of date.
 */
import { readdirSync } from "node:fs";
import ts from "typescript";

export const RUST_TYPES_FILE = "riftbound-rs/crates/rb-data/src/generated.rs";
const ENGINE_DIR = "engine/src";
/** Files in engine/src that are not rules: text and views for the UI. */
const NOT_RULES = new Set(["view.ts", "event-text.ts"]);
/** Exported types with no JSON shape (they hold functions); listed with why. */
const SKIP_TYPES = new Set<string>([]);
/** Discriminant keys, most likely first. */
const TAG_KEYS = ["op", "kind", "type", "on", "target", "layer", "mode", "scope", "what", "when", "is"];
const RUST_KEYWORDS = new Set(
  "as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while abstract become box do final macro override priv typeof unsized virtual yield try".split(" "),
);

/** Set by each `generateRustTypes` run; every helper below reads it. */
let checker: ts.TypeChecker;

// ---------------------------------------------------------------------------
// A small Rust type model, so recursion can be boxed after everything is known.

type RType =
  | { k: "prim"; s: string }
  | { k: "ref"; name: string }
  | { k: "vec"; of: RType }
  | { k: "map"; of: RType }
  | { k: "opt"; of: RType }
  | { k: "tuple"; items: RType[] }
  | { k: "box"; of: RType }
  | { k: "shared"; of: RType };

interface Field {
  name: string;
  json: string;
  type: RType;
  optional: boolean;
  doc: string[];
}
type Def =
  | { kind: "struct"; name: string; doc: string[]; fields: Field[] }
  | { kind: "strEnum"; name: string; doc: string[]; values: { variant: string; json: string; doc: string[] }[] }
  | { kind: "tagged"; name: string; doc: string[]; tag: string; variants: { variant: string; json: string; doc: string[]; fields: Field[] }[] }
  | { kind: "untagged"; name: string; doc: string[]; variants: { variant: string; type: RType }[] };

const defs = new Map<string, Def>();
const nameOfType = new Map<number, string>();
const RESERVED = ["True", "False", "IndexMap", "Option", "Vec", "Box", "String", "Str"];
const used = new Set<string>(RESERVED);
const problems: string[] = [];

const typeId = (t: ts.Type): number => (t as unknown as { id: number }).id;
const pascal = (s: string): string => {
  const words = s.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[^A-Za-z0-9]+/).filter(Boolean);
  const p = words.map((w) => w[0]!.toUpperCase() + w.slice(1)).join("");
  // `Self` is the one capitalised Rust keyword a literal can turn into ("self").
  return p === "" ? "Empty" : p === "Self" ? "SelfRef" : /^[0-9]/.test(p) ? `N${p}` : p;
};
const snake = (s: string): string => {
  const out = s.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/([A-Z])([A-Z][a-z])/g, "$1_$2").replace(/[^A-Za-z0-9_]/g, "_").toLowerCase();
  const id = /^[0-9]/.test(out) ? `n${out}` : out;
  return RUST_KEYWORDS.has(id) ? `r#${id}` : id;
};
const uniqueName = (want: string): string => {
  let name = want;
  for (let n = 2; used.has(name); n += 1) name = `${want}${n}`;
  used.add(name);
  return name;
};

function docLines(text: string): string[] {
  return text
    .split("\n")
    .map((l) => l.replace(/^\s*\*\s?/, "").replace(/\s+$/, ""))
    .filter((l, i, all) => !(l === "" && (i === 0 || i === all.length - 1)));
}
function symbolDoc(sym: ts.Symbol | undefined): string[] {
  if (sym === undefined) return [];
  return docLines(ts.displayPartsToString(sym.getDocumentationComment(checker)));
}
/** The `/** … *\/` right before a union member (before its `|`), which TypeScript does not attach to it. */
function leadingDoc(node: ts.Node | undefined): string[] {
  if (node === undefined) return [];
  const text = node.getSourceFile().text;
  let end = node.getStart();
  let before = text.slice(0, end).trimEnd();
  if (before.endsWith("|")) before = before.slice(0, -1).trimEnd();
  if (!before.endsWith("*/")) return [];
  const start = before.lastIndexOf("/**");
  if (start < 0) return [];
  end = before.length;
  return docLines(before.slice(start + 3, end - 2));
}

const isUndefined = (t: ts.Type): boolean => (t.flags & ts.TypeFlags.Undefined) !== 0 || (t.flags & ts.TypeFlags.Void) !== 0;
const isNull = (t: ts.Type): boolean => (t.flags & ts.TypeFlags.Null) !== 0;
const isTrue = (t: ts.Type): boolean => (t.flags & ts.TypeFlags.BooleanLiteral) !== 0 && (t as unknown as { intrinsicName: string }).intrinsicName === "true";
const isFalse = (t: ts.Type): boolean => (t.flags & ts.TypeFlags.BooleanLiteral) !== 0 && (t as unknown as { intrinsicName: string }).intrinsicName === "false";
const members = (t: ts.Type): ts.Type[] => (t.isUnion() ? t.types : [t]);
const withoutUndefined = (t: ts.Type): ts.Type[] => members(t).filter((m) => !isUndefined(m));

/** A user type's own name: an alias or interface declared in the engine, not a utility type. */
function declaredName(t: ts.Type): string | undefined {
  const fromEngine = (s: ts.Symbol | undefined): boolean => s?.declarations?.some((d) => d.getSourceFile().fileName.includes("engine/src")) === true;
  const args = (list: readonly ts.Type[] | undefined): string => (list ?? []).map((a) => pascal(checker.typeToString(a))).join("");
  if (t.aliasSymbol !== undefined && fromEngine(t.aliasSymbol)) return pascal(t.aliasSymbol.name) + args(t.aliasTypeArguments);
  const sym = t.getSymbol();
  if (sym !== undefined && (sym.flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.Class)) !== 0 && fromEngine(sym)) {
    return pascal(sym.name) + args((t as ts.TypeReference).typeArguments);
  }
  return undefined;
}

function isRecordLike(t: ts.Type): boolean {
  if (!(t.flags & ts.TypeFlags.Object)) return false;
  const s = checker.typeToString(t, undefined, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.InTypeAlias);
  if (/^(Partial<)?(Readonly<)?Record</.test(s)) return true;
  const alias = t.aliasSymbol?.name;
  if (alias === "Record") return true;
  if (alias === "Partial" && t.aliasTypeArguments?.[0]?.aliasSymbol?.name === "Record") return true;
  return checker.getPropertiesOfType(t).length === 0 && checker.getIndexInfosOfType(t).length > 0;
}

function propsOf(t: ts.Type, owner: string, skip?: string): Field[] {
  return checker.getPropertiesOfType(t).filter((p) => p.name !== skip).map((p) => {
    const decl = p.valueDeclaration ?? p.declarations?.[0];
    const pt = decl !== undefined ? checker.getTypeOfSymbolAtLocation(p, decl) : checker.getTypeOfSymbol(p);
    const ms = members(pt);
    const optional = (p.flags & ts.SymbolFlags.Optional) !== 0 || ms.some(isUndefined);
    const inner = ms.filter((m) => !isUndefined(m));
    const type = rust(inner.length === 1 ? inner[0]! : unionOf(inner, pt), owner + pascal(p.name));
    return { name: snake(p.name), json: p.name, type, optional, doc: symbolDoc(p) };
  });
}

/** A union type made of these members (to hand the remainder of a union back to `rust`). */
function unionOf(ms: ts.Type[], whole: ts.Type): ts.Type {
  if (ms.length === members(whole).length) return whole;
  // `PlayerId | null` without its null is `PlayerId`: reuse the named union
  // with exactly these members rather than inventing a twin of it.
  const named = namedUnions.get(membersKey(ms));
  if (named !== undefined) return named;
  return { ...whole, types: ms, isUnion: () => true, flags: ts.TypeFlags.Union, aliasSymbol: undefined, getSymbol: () => undefined } as unknown as ts.Type;
}
const membersKey = (ms: readonly ts.Type[]): string => ms.map(typeId).sort((a, b) => a - b).join(",");
/** Every exported union type alias, by its members: what `unionOf` looks a remainder up in. */
const namedUnions = new Map<string, ts.Type>();

function rust(t: ts.Type, hint: string): RType {
  let ms = withoutUndefined(t);
  if (ms.some(isNull)) {
    const rest = ms.filter((m) => !isNull(m));
    return { k: "opt", of: rust(rest.length === 1 ? rest[0]! : unionOf(rest, t), hint) };
  }
  if (ms.some(isTrue) && ms.some(isFalse)) {
    ms = ms.filter((m) => !isTrue(m) && !isFalse(m));
    if (ms.length === 0) return { k: "prim", s: "bool" };
    problems.push(`${hint}: boolean mixed with other types`);
  }
  if (ms.length > 1) return union(ms, t, hint);
  const one = ms[0]!;
  const f = one.flags;
  if (f & ts.TypeFlags.String || f & ts.TypeFlags.TemplateLiteral) return { k: "prim", s: "String" };
  if (f & ts.TypeFlags.Number || f & ts.TypeFlags.NumberLiteral) return { k: "prim", s: "i64" };
  if (f & ts.TypeFlags.Boolean) return { k: "prim", s: "bool" };
  if (isTrue(one)) return { k: "prim", s: "True" };
  if (isFalse(one)) return { k: "prim", s: "False" };
  if (f & ts.TypeFlags.StringLiteral) return union([one], one, hint);
  if (f & ts.TypeFlags.Any || f & ts.TypeFlags.Unknown) {
    problems.push(`${hint}: any/unknown`);
    return { k: "prim", s: "serde_json::Value" };
  }
  if (checker.isArrayType(one)) return { k: "vec", of: rust(checker.getTypeArguments(one as ts.TypeReference)[0]!, hint) };
  if (checker.isTupleType(one)) {
    return { k: "tuple", items: checker.getTypeArguments(one as ts.TypeReference).map((a, i) => rust(a, `${hint}${i}`)) };
  }
  if (f & ts.TypeFlags.Intersection) return structDef(one, hint);
  if (f & ts.TypeFlags.Object) {
    if (isRecordLike(one)) {
      const props = checker.getPropertiesOfType(one);
      const value = props.length > 0 ? checker.getTypeOfSymbol(props[0]!) : checker.getIndexInfosOfType(one)[0]!.type;
      const vs = withoutUndefined(value);
      return { k: "map", of: rust(vs.length === 1 ? vs[0]! : unionOf(vs, value), `${hint}Value`) };
    }
    if (one.getCallSignatures().length > 0) problems.push(`${hint}: function type`);
    return structDef(one, hint);
  }
  problems.push(`${hint}: unsupported type ${checker.typeToString(one)}`);
  return { k: "prim", s: "serde_json::Value" };
}

function named(t: ts.Type, hint: string): { name: string; fresh: boolean } {
  const id = typeId(t);
  const known = nameOfType.get(id);
  if (known !== undefined) return { name: known, fresh: false };
  const name = uniqueName(declaredName(t) ?? hint);
  nameOfType.set(id, name);
  return { name, fresh: true };
}

function structDef(t: ts.Type, hint: string): RType {
  const { name, fresh } = named(t, hint);
  if (fresh) {
    defs.set(name, { kind: "struct", name, doc: symbolDoc(t.aliasSymbol ?? t.getSymbol()), fields: [] });
    (defs.get(name) as Extract<Def, { kind: "struct" }>).fields = [...propsOf(t, name), ...(UNDECLARED_FIELDS[name] ?? [])];
  }
  return { k: "ref", name };
}

/**
 * `GameState`'s fields that are copy-on-write in Rust (`Shared`, plan A7):
 * TypeScript shares them between states by building new objects around them,
 * and the layer memo is keyed by their identity, as in `layers.ts`. A card is
 * shared on its own too, so adding a token does not copy every card.
 */
const SHARED_STATE_FIELDS = new Set(["turnOrder", "players", "cards", "permanents", "runes", "battlefields", "battlefieldOrder", "facedown", "playedThisTurn", "triggeredThisTurn", "pendingDiscounts", "revealed", "damageReplacements", "chain", "tasks", "modifiers", "delayed", "mightSeen", "reductionsSeen"]);

/**
 * The same for parts of other values: a seat's long zones, which an action
 * changes one at a time; a card's abilities, which the layers hand out on every
 * read of its characteristics.
 */
const SHARED_FIELDS: Record<string, Set<string>> = {
  PlayerState: new Set(["mainDeck", "hand", "trash", "banished", "runeDeck", "runes"]),
  CardInstance: new Set(["abilities"]),
  Characteristics: new Set(["abilities"]),
  TriggerHarvest: new Set(["triggeredThisTurn"]),
};

function shareStateFields(): void {
  const state = defs.get("GameState");
  if (state === undefined || state.kind !== "struct") throw new Error("no GameState to share");
  for (const field of state.fields) {
    if (!SHARED_STATE_FIELDS.has(field.json)) continue;
    const inner: RType = field.json === "cards" && field.type.k === "map" ? { k: "map", of: { k: "shared", of: field.type.of } } : field.type;
    field.type = { k: "shared", of: inner };
  }
  for (const [name, fields] of Object.entries(SHARED_FIELDS)) {
    const def = defs.get(name);
    if (def === undefined || def.kind !== "struct") throw new Error(`no ${name} to share`);
    for (const field of def.fields) {
      if (fields.has(field.json)) field.type = { k: "shared", of: field.type };
    }
  }
}

/**
 * Fields the engine passes at run time that its TypeScript type does not
 * declare (a spread into an object literal escapes TypeScript's excess
 * property check), so the Rust type must carry them too. Each is verified by
 * reading the engine; none changes what a recorded state holds.
 */
const UNDECLARED_FIELDS: Record<string, Field[]> = {
  EffectContext: [
    {
      name: "source_alone",
      json: "sourceAlone",
      type: { k: "prim", s: "bool" },
      optional: true,
      doc: [
        "Not declared on `EffectContext` in TypeScript, but passed to `execute` when",
        "a trigger resolves (actions.ts:2653) and read by conditions through",
        "`ConditionContext.sourceAlone` (conditions.ts:358, 443): whether a source",
        "that has died had no other friendly unit beside it then.",
      ],
    },
  ],
  // `Union.variant`: a tagged enum's variant. `returnFromTrash` resumes as
  // `{ ...effect, op: "takeFromTrash" }` (abilities.ts:7639), the only spread
  // in abilities.ts that changes an effect's op, so this field travels with it.
  "Effect.takeFromTrash": [
    {
      name: "or_card_type",
      json: "orCardType",
      type: { k: "ref", name: "CardType" },
      optional: true,
      doc: [
        "Not declared on `takeFromTrash` in TypeScript, but carried over from",
        "`returnFromTrash` by a spread (abilities.ts:7639) and read by `trashCandidates`:",
        "Guardian of the Passage's \"a unit **or gear**\".",
      ],
    },
  ],
};

/** A member's shape as text: property names with their types and optionality, sorted. */
function shapeOf(o: ts.Type): string {
  return checker
    .getPropertiesOfType(o)
    .map((p) => `${p.name}${p.flags & ts.SymbolFlags.Optional ? "?" : ""}:${checker.typeToString(checker.getTypeOfSymbol(p), undefined, ts.TypeFormatFlags.NoTruncation)}`)
    .sort()
    .join(";");
}

/**
 * Members that are the same shape written twice (`Effect` declares
 * `moveChosenTo` twice, keys in a different order) are one variant.
 */
function dedupe(objs: ts.Type[]): ts.Type[] {
  const seen = new Set<string>();
  return objs.filter((o) => {
    const shape = shapeOf(o);
    if (seen.has(shape)) {
      duplicates.add(shape.slice(0, 120));
      return false;
    }
    seen.add(shape);
    return true;
  });
}
const duplicates = new Set<string>();

function tagOf(objs: ts.Type[]): string | undefined {
  const literal = (o: ts.Type, key: string): string[] | undefined => {
    const p = checker.getPropertyOfType(o, key);
    if (p === undefined || (p.flags & ts.SymbolFlags.Optional) !== 0) return undefined;
    const vs = members(checker.getTypeOfSymbol(p));
    return vs.every((v) => v.isStringLiteral()) ? vs.map((v) => (v as ts.StringLiteralType).value) : undefined;
  };
  const keys = new Set(objs.flatMap((o) => checker.getPropertiesOfType(o).map((p) => p.name)));
  const ordered = [...TAG_KEYS.filter((k) => keys.has(k)), ...[...keys].filter((k) => !TAG_KEYS.includes(k))];
  for (const key of ordered) {
    const values = objs.map((o) => literal(o, key));
    if (values.some((v) => v === undefined)) continue;
    const all = values.flat() as string[];
    if (new Set(all).size === all.length) return key;
  }
  return undefined;
}

function union(ms: ts.Type[], whole: ts.Type, hint: string): RType {
  const { name, fresh } = named(whole, hint);
  if (!fresh) return { k: "ref", name };
  const doc = symbolDoc(whole.aliasSymbol);
  const lits = ms.filter((m) => m.isStringLiteral()) as ts.StringLiteralType[];
  const allObjs = ms.filter((m) => (m.flags & ts.TypeFlags.Object || m.flags & ts.TypeFlags.Intersection) && !checker.isArrayType(m) && !checker.isTupleType(m) && !isRecordLike(m));
  const rest = ms.filter((m) => !lits.includes(m as ts.StringLiteralType) && !allObjs.includes(m));
  const objs = dedupe(allObjs);

  if (lits.length === ms.length) {
    const seen = new Set<string>();
    defs.set(name, {
      kind: "strEnum",
      name,
      doc,
      values: lits.map((l) => {
        let variant = pascal(l.value);
        for (let n = 2; seen.has(variant); n += 1) variant = `${pascal(l.value)}${n}`;
        seen.add(variant);
        return { variant, json: l.value, doc: [] };
      }),
    });
    return { k: "ref", name };
  }

  const tag = allObjs.length === ms.length ? tagOf(objs) : undefined;
  if (tag !== undefined) {
    const def: Extract<Def, { kind: "tagged" }> = { kind: "tagged", name, doc, tag, variants: [] };
    defs.set(name, def);
    const seen = new Set<string>();
    for (const o of objs) {
      const values = members(checker.getTypeOfSymbol(checker.getPropertyOfType(o, tag)!)).map((v) => (v as ts.StringLiteralType).value);
      const memberDoc = leadingDoc(o.getSymbol()?.declarations?.[0]);
      for (const value of values) {
        let variant = pascal(value);
        for (let n = 2; seen.has(variant); n += 1) variant = `${pascal(value)}${n}`;
        seen.add(variant);
        const fields = [...propsOf(o, name + variant, tag), ...(UNDECLARED_FIELDS[`${name}.${value}`] ?? [])];
        def.variants.push({ variant, json: value, doc: memberDoc, fields });
      }
    }
    return { k: "ref", name };
  }

  // Untagged: objects (most required fields first), then a literal enum, then the rest.
  const def: Extract<Def, { kind: "untagged" }> = { kind: "untagged", name, doc, variants: [] };
  defs.set(name, def);
  const required = (o: ts.Type): number => checker.getPropertiesOfType(o).filter((p) => (p.flags & ts.SymbolFlags.Optional) === 0).length;
  const sorted = [...objs].sort((a, b) => required(b) - required(a) || checker.getPropertiesOfType(b).length - checker.getPropertiesOfType(a).length);
  // A result tagged by a boolean (`{ ok: true, ... } | { ok: false, reason }`)
  // names its halves after the tag: `ActionResult::Ok`, `ActionResult::Rejected`.
  const boolTag = (o: ts.Type): string | undefined => {
    for (const p of checker.getPropertiesOfType(o)) {
      const t = checker.getTypeOfSymbol(p);
      if (isTrue(t)) return p.name === "ok" ? "Ok" : `${pascal(p.name)}True`;
      if (isFalse(t)) return p.name === "ok" ? "Rejected" : `${pascal(p.name)}False`;
    }
    return undefined;
  };
  sorted.forEach((o, i) => {
    const type = rust(o, `${name}${boolTag(o) ?? `Obj${sorted.length > 1 ? i + 1 : ""}`}`);
    def.variants.push({ variant: type.k === "ref" ? type.name.replace(name, "") || `Obj${i + 1}` : `Obj${i + 1}`, type });
  });
  if (lits.length > 0) {
    const litName = uniqueName(`${name}Literal`);
    defs.set(litName, {
      kind: "strEnum",
      name: litName,
      doc: [],
      values: lits.map((l) => ({ variant: pascal(l.value), json: l.value, doc: [] })),
    });
    def.variants.push({ variant: "Literal", type: { k: "ref", name: litName } });
  }
  rest.forEach((r, i) => {
    const type = rust(r, `${name}Other${i + 1}`);
    const label = type.k === "prim" ? pascal(type.s.replace("i64", "Number").replace("String", "Text").replace("bool", "Flag")) : type.k === "ref" ? type.name : `Other${i + 1}`;
    def.variants.push({ variant: label, type });
  });
  const seen = new Set<string>();
  for (const v of def.variants) {
    let variant = v.variant;
    for (let n = 2; seen.has(variant); n += 1) variant = `${v.variant}${n}`;
    seen.add(variant);
    v.variant = variant;
  }
  return { k: "ref", name };
}

// ---------------------------------------------------------------------------
// Boxing: a reference that can lead back to its own definition, other than
// through a Vec or a map, needs a Box or the type would have infinite size.

function refsOf(t: RType, direct: boolean, out: Set<string>): void {
  if (t.k === "ref") {
    if (direct) out.add(t.name);
  } else if (t.k === "vec" || t.k === "map") refsOf(t.of, false, out);
  else if (t.k === "shared") refsOf(t.of, false, out);
  else if (t.k === "opt" || t.k === "box") refsOf(t.of, direct, out);
  else if (t.k === "tuple") t.items.forEach((i) => refsOf(i, direct, out));
}
function fieldTypes(d: Def): RType[] {
  if (d.kind === "struct") return d.fields.map((f) => f.type);
  if (d.kind === "tagged") return d.variants.flatMap((v) => v.fields.map((f) => f.type));
  if (d.kind === "untagged") return d.variants.map((v) => v.type);
  return [];
}
function reaches(from: string, target: string): boolean {
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur === target) return true;
    if (seen.has(cur)) continue;
    seen.add(cur);
    const d = defs.get(cur);
    if (d === undefined) continue;
    const next = new Set<string>();
    for (const t of fieldTypes(d)) refsOf(t, true, next);
    stack.push(...next);
  }
  return false;
}
function boxed(t: RType, owner: string): RType {
  if (t.k === "ref") return reaches(t.name, owner) ? { k: "box", of: t } : t;
  if (t.k === "opt") return { k: "opt", of: boxed(t.of, owner) };
  if (t.k === "tuple") return { k: "tuple", items: t.items.map((i) => boxed(i, owner)) };
  return t;
}

// ---------------------------------------------------------------------------
// Rendering.

function render(t: RType): string {
  switch (t.k) {
    case "prim":
      return t.s === "String" ? "Str" : t.s;
    case "ref":
      return t.name;
    case "vec":
      return `Vec<${render(t.of)}>`;
    case "map":
      return `IndexMap<Str, ${render(t.of)}>`;
    case "opt":
      return `Option<${render(t.of)}>`;
    case "shared":
      return `Shared<${render(t.of)}>`;
    case "box":
      return `Box<${render(t.of)}>`;
    case "tuple":
      return `(${t.items.map(render).join(", ")}${t.items.length === 1 ? "," : ""})`;
  }
}
const docOut = (doc: string[], indent: string): string => doc.map((l) => `${indent}///${l === "" ? "" : ` ${l}`}\n`).join("");
const DERIVE = "#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]";

function fieldOut(f: Field, owner: string, indent: string, pub: boolean): string {
  const ty = boxed(f.type, owner);
  const attrs: string[] = [];
  const plain = f.name.replace(/^r#/, "");
  if (plain !== f.json) attrs.push(`rename = "${f.json}"`);
  const type = f.optional && ty.k !== "opt" ? `Option<${render(ty)}>` : render(ty);
  if (f.optional) attrs.push(`default`, `skip_serializing_if = "Option::is_none"`);
  return `${docOut(f.doc, indent)}${attrs.length > 0 ? `${indent}#[serde(${attrs.join(", ")})]\n` : ""}${indent}${pub ? "pub " : ""}${f.name}: ${type},\n`;
}

function defOut(d: Def): string {
  let s = docOut(d.doc, "");
  switch (d.kind) {
    case "struct":
      s += `${DERIVE}\n#[serde(deny_unknown_fields)]\npub struct ${d.name} {\n`;
      for (const f of d.fields) s += fieldOut(f, d.name, "    ", true);
      return `${s}}\n`;
    case "strEnum":
      s += `#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]\npub enum ${d.name} {\n`;
      for (const v of d.values) s += `${docOut(v.doc, "    ")}    #[serde(rename = "${v.json}")]\n    ${v.variant},\n`;
      return `${s}}\n`;
    case "tagged":
      s += `${DERIVE}\n#[serde(tag = "${d.tag}", deny_unknown_fields)]\npub enum ${d.name} {\n`;
      for (const v of d.variants) {
        s += `${docOut(v.doc, "    ")}    #[serde(rename = "${v.json}")]\n`;
        if (v.fields.length === 0) s += `    ${v.variant} {},\n`;
        else {
          s += `    ${v.variant} {\n`;
          for (const f of v.fields) s += fieldOut(f, d.name, "        ", false);
          s += `    },\n`;
        }
      }
      return `${s}}\n`;
    case "untagged":
      s += `${DERIVE}\n#[serde(untagged)]\npub enum ${d.name} {\n`;
      for (const v of d.variants) s += `    ${v.variant}(${render(boxed(v.type, d.name))}),\n`;
      return `${s}}\n`;
  }
}

// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Function signatures, for the engine skeleton (`sim/cli/gen-rust-stubs.ts`).

/** One exported function of a rules module, as a Rust stub. */
export interface FnStub {
  module: string;
  tsName: string;
  name: string;
  line: number;
  doc: string[];
  /** The Rust signature, when one could be written; otherwise why not. */
  sig?: string;
  unsupported?: string;
  /** Not exported in TypeScript: stubbed `pub(crate)`, for the module's own helpers. */
  internal?: boolean;
}

/** A parameter type as a Rust function takes it: borrowed where it is not Copy. */
function borrowed(t: RType): string {
  switch (t.k) {
    case "prim":
      return t.s === "String" ? "&str" : t.s === "serde_json::Value" ? "&serde_json::Value" : t.s;
    case "vec":
      return `&[${render(t.of)}]`;
    case "opt":
      return `Option<${borrowed(t.of)}>`;
    default:
      return `&${render(t)}`;
  }
}

/** A type as a Rust function returns it: owned; `undefined` or `void` in it becomes `Option` or `()`. */
function owned(t: ts.Type, hint: string): string {
  const ms = members(t);
  const empty = (m: ts.Type): boolean => isUndefined(m) || (m.flags & ts.TypeFlags.Never) !== 0;
  const rest = ms.filter((m) => !empty(m));
  if (rest.length === 0) return "()";
  const inner = render(rust(rest.length === 1 ? rest[0]! : unionOf(rest, t), hint));
  return rest.length < ms.length && ms.some(isUndefined) ? `Option<${inner}>` : inner;
}

function paramType(t: ts.Type, hint: string, optional: boolean): string {
  const ms = members(t);
  const callable = ms.length === 1 && ms[0]!.getCallSignatures().length > 0 && checker.getPropertiesOfType(ms[0]!).length === 0;
  if (callable) {
    const sig = ms[0]!.getCallSignatures()[0]!;
    const args = sig.getParameters().map((p, i) => paramType(checker.getTypeOfSymbol(p), `${hint}Arg${i}`, false));
    return `&dyn Fn(${args.join(", ")}) -> ${owned(sig.getReturnType(), `${hint}Return`)}`;
  }
  const rest = ms.filter((m) => !isUndefined(m));
  const base = borrowed(rust(rest.length === 1 ? rest[0]! : unionOf(rest, t), hint));
  return optional || rest.length < ms.length ? (base.startsWith("Option<") ? base : `Option<${base}>`) : base;
}

function moduleOf(file: string): string {
  return file.replace(`${ENGINE_DIR}/`, "").replace(/\.ts$/, "").replace(/-/g, "_");
}

function stubsFor(program: ts.Program, files: string[]): FnStub[] {
  const out: FnStub[] = [];
  for (const file of files) {
    const sf = program.getSourceFile(file)!;
    const moduleSym = checker.getSymbolAtLocation(sf);
    if (moduleSym === undefined) continue;
    // Exported functions, then the module's own top-level function
    // declarations (internal helpers, which other parts of a split module
    // call: abilities.ts's effect ops).
    const exported = checker.getExportsOfModule(moduleSym);
    const internal = sf.statements
      .filter((st): st is ts.FunctionDeclaration => ts.isFunctionDeclaration(st) && st.name !== undefined && !st.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword))
      .map((st) => checker.getSymbolAtLocation(st.name!)!)
      .filter((sym) => sym !== undefined);
    for (const sym of [...exported, ...internal]) {
      const decl = sym.valueDeclaration;
      if (decl === undefined || decl.getSourceFile() !== sf) continue;
      const sigs = checker.getTypeOfSymbolAtLocation(sym, decl).getCallSignatures();
      if (sigs.length === 0) continue;
      const line = sf.getLineAndCharacterOfPosition(decl.getStart()).line + 1;
      const stub: FnStub = { module: moduleOf(file), tsName: sym.name, name: snake(sym.name), line, doc: symbolDoc(sym), ...(exported.includes(sym) ? {} : { internal: true }) };
      out.push(stub);
      if (sigs.length > 1) {
        stub.unsupported = "it has several overloads";
        continue;
      }
      const sig = sigs[0]!;
      if ((sig.getTypeParameters()?.length ?? 0) > 0) {
        stub.unsupported = "it is generic";
        continue;
      }
      const before = problems.length;
      const fnHint = pascal(sym.name);
      const params = sig.getParameters().map((p) => {
        const pd = p.valueDeclaration as ts.ParameterDeclaration | undefined;
        const pt = pd !== undefined ? checker.getTypeOfSymbolAtLocation(p, pd) : checker.getTypeOfSymbol(p);
        const optional = pd !== undefined && (pd.questionToken !== undefined || pd.initializer !== undefined);
        if (pd?.dotDotDotToken !== undefined) {
          const elem = checker.getTypeArguments(pt as ts.TypeReference)[0]!;
          return `${snake(p.name)}: &[${render(rust(elem, fnHint + pascal(p.name)))}]`;
        }
        return `${snake(p.name)}: ${paramType(pt, fnHint + pascal(p.name), optional)}`;
      });
      const ret = owned(sig.getReturnType(), `${fnHint}Result`);
      if (problems.length > before) {
        stub.unsupported = problems.splice(before).join("; ");
        continue;
      }
      stub.sig = `${stub.internal === true ? "pub(crate)" : "pub"} fn ${stub.name}(${params.join(", ")})${ret === "()" ? "" : ` -> ${ret}`}`;
    }
  }
  return out;
}

interface Generated {
  types: { text: string; summary: string; merged: string[] };
  stubs: FnStub[];
  constants: { module: string; name: string; line: number }[];
}

/** The Rust source for the engine's types (`generated.rs`). */
export function generateRustTypes(): Generated["types"] {
  return generate().types;
}

/** Every exported function of the rules modules as a Rust stub, and the exported constants to port by hand. */
export function generateRustStubs(): { stubs: FnStub[]; constants: Generated["constants"] } {
  const { stubs, constants } = generate();
  return { stubs, constants };
}

/**
 * One pass over the rules modules: every exported non-generic type, then
 * every exported function's signature (which can add types of its own), so
 * the types file and the engine skeleton share every name.
 * Throws if any exported type has no Rust shape (a function, `any`, ...).
 */
function generate(): Generated {
  const files = readdirSync(ENGINE_DIR)
    .filter((f) => f.endsWith(".ts") && !NOT_RULES.has(f))
    .sort()
    .map((f) => `${ENGINE_DIR}/${f}`);
  const program = ts.createProgram(files, {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    strict: true,
    exactOptionalPropertyTypes: true,
    skipLibCheck: true,
    noEmit: true,
  });
  checker = program.getTypeChecker();
  defs.clear();
  nameOfType.clear();
  used.clear();
  for (const reserved of RESERVED) used.add(reserved);
  problems.length = 0;
  duplicates.clear();

  // `CardInstance` first, so the card types keep the names they were given
  // when it was the only entry; then every other exported, non-generic type
  // alias or interface of the rules modules, file by file.
  const entries: { file: string; sym: ts.Symbol }[] = [];
  const constants: Generated["constants"] = [];
  for (const file of files) {
    const sf = program.getSourceFile(file);
    if (sf === undefined) throw new Error(`cannot read ${file}`);
    const moduleSym = checker.getSymbolAtLocation(sf);
    if (moduleSym === undefined) continue;
    for (const sym of checker.getExportsOfModule(moduleSym)) {
      const decl = sym.declarations?.[0];
      if (decl === undefined || decl.getSourceFile() !== sf) continue; // a re-export
      const value = sym.valueDeclaration;
      if (sym.flags & ts.SymbolFlags.Variable && value !== undefined && checker.getTypeOfSymbolAtLocation(sym, value).getCallSignatures().length === 0) {
        constants.push({ module: moduleOf(file), name: sym.name, line: sf.getLineAndCharacterOfPosition(decl.getStart()).line + 1 });
      }
      if ((sym.flags & (ts.SymbolFlags.TypeAlias | ts.SymbolFlags.Interface)) === 0) continue;
      if ((ts.isTypeAliasDeclaration(decl) || ts.isInterfaceDeclaration(decl)) && (decl.typeParameters?.length ?? 0) > 0) continue;
      if (SKIP_TYPES.has(sym.name)) continue;
      entries.push({ file, sym });
    }
  }
  entries.sort((a, b) => (a.sym.name === "CardInstance" ? -1 : b.sym.name === "CardInstance" ? 1 : 0));
  namedUnions.clear();
  for (const { sym } of entries) {
    const declared = checker.getDeclaredTypeOfSymbol(sym);
    if (declared.isUnion()) namedUnions.set(membersKey(declared.types), declared);
  }
  for (const { file, sym } of entries) {
    const before = problems.length;
    rust(checker.getDeclaredTypeOfSymbol(sym), sym.name);
    for (let i = before; i < problems.length; i += 1) problems[i] = `${file.replace(`${ENGINE_DIR}/`, "")} ${sym.name}: ${problems[i]}`;
  }
  if (problems.length > 0) throw new Error(`${problems.length} types have no Rust shape:\n  ${problems.join("\n  ")}`);
  const stubs = stubsFor(program, files);

  const header = `// @generated by sim/cli/gen-rust-types.ts from engine/src: every exported
// non-generic type of the rules modules (${entries.length} entries, CardInstance first),
// and the types their exported functions' signatures use.
// Do not edit by hand: change the TypeScript types and run
//   npx tsx sim/cli/gen-rust-types.ts
#![allow(clippy::large_enum_variant, clippy::enum_variant_names)]

use serde::{Deserialize, Serialize};

use crate::support::{False, IndexMap, Shared, Str, True};
`;
  shareStateFields();
  const body = [...defs.values()].map(defOut).join("\n");
  const count = (k: Def["kind"]) => [...defs.values()].filter((d) => d.kind === k).length;
  const variants = [...defs.values()].reduce((n, d) => n + (d.kind === "tagged" ? d.variants.length : 0), 0);
  return {
    types: {
      text: `${header}\n${body}`,
      summary: `${defs.size} types (${count("struct")} structs, ${count("tagged")} tagged enums, ${count("strEnum")} string enums, ${count("untagged")} untagged enums), ${variants} tagged variants`,
      merged: [...duplicates],
    },
    stubs,
    constants,
  };
}
