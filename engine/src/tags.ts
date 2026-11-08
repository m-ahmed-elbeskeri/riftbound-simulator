/**
 * R763 — "When instructed to name a tag, a player cannot choose to name a tag that does not exist on cards
 * or tokens in Riftbound." Every tag on a card or token in Riftbound as this project knows it (the cards,
 * tokens and battlefield tokens `port/cards.json` exports), sorted: what naming a tag may name.
 * `sim/tags.test.ts` keeps it equal to the export, so a new card's tag cannot be missed.
 */
import type { GameState, PlayerId } from "./state.js";
import { ownerOf } from "./state.js";

export const RIFTBOUND_TAGS: readonly string[] = [
  "Ahri", "Akali", "Akshan", "Ambessa", "Anivia", "Annie", "Aphelios", "Ashe", "Azir", "Bandle City", "Bard",
  "Bilgewater", "Bird", "Blitzcrank", "Caitlyn", "Cat", "Darius", "Demacia", "Demon", "Device", "Diana", "Dog",
  "Dr. Mundo", "Dragon", "Draven", "Ekko", "Elite", "Equipment", "Evelynn", "Ezreal", "Fae", "Fiora", "Fizz",
  "Freljord", "Galio", "Gangplank", "Garen", "Graves", "Heimerdinger", "Hwei", "Icathia", "Illaoi", "Ionia",
  "Irelia", "Ivern", "Ixtal", "Janna", "Jarvan IV", "Jax", "Jayce", "Jhin", "Jinx", "K'Sante", "Kai'Sa",
  "Karma", "Karthus", "Katarina", "Kathkan", "Kayle", "Kayn", "Kennen", "Kha'Zix", "Kog'Maw", "LeBlanc",
  "Lee Sin", "Leona", "Lillia", "Lucian", "Lulu", "Lux", "Malzahar", "Master Yi", "Mech", "Mel",
  "Miss Fortune", "Mordekaiser", "Morgana", "Mount Targon", "Nami", "Nasus", "Neeko", "Nidalee", "Nilah",
  "Nocturne", "Noxus", "Orianna", "Ornn", "Piltover", "Pirate", "Poppy", "Poro", "Pyke", "Qiyana", "Recruit",
  "Rek'Sai", "Rell", "Renata Glasc", "Renekton", "Rengar", "Riven", "Rumble", "Sentinel", "Seraphine", "Sett",
  "Shadow Isles", "Shen", "Shurima", "Sivir", "Sona", "Soraka", "Spider", "Spirit", "Swain", "Syndra", "Taric",
  "Teemo", "The Void", "Trifarian", "Tryndamere", "Twisted Fate", "Udyr", "Vayne", "Vex", "Vi", "Viktor",
  "Volibear", "Warwick", "Xerath", "Xin Zhao", "Yasuo", "Yone", "Yordle", "Yuumi", "Zaun", "Zed", "Ziggs",
  "Zilean",
];

/**
 * The tags a player naming one is offered (The List): every tag in Riftbound (R763), not only this game's.
 * A list built from this game's cards showed the tags of cards only the opponent holds, hidden in their
 * deck or hand. The chooser's own cards' tags come first, then the rest, each in `RIFTBOUND_TAGS`' order,
 * so a reader that keeps only the first few (the play network sees 96 actions) still has the ones its own
 * cards carry. Own means anywhere they own a card: deck, hand, trash, banished, Legend, champion, or a
 * permanent of theirs; all of it is theirs to know.
 */
export function tagsToName(state: GameState, player: PlayerId): string[] {
  const seat = state.players[player];
  const ids = [
    ...(seat?.mainDeck ?? []),
    ...(seat?.hand ?? []),
    ...(seat?.trash ?? []),
    ...(seat?.banished ?? []),
    ...(seat?.legend != null ? [seat.legend] : []),
    ...(seat?.champion != null ? [seat.champion] : []),
    ...Object.values(state.permanents)
      .filter((permanent) => ownerOf(permanent) === player)
      .map((permanent) => permanent.cardId),
  ];
  const own = new Set(ids.flatMap((id) => state.cards[id]?.tags ?? []));
  // A tag of theirs no card in Riftbound has (a test's made-up card) is still theirs to name.
  const extra = [...own].filter((tag) => !RIFTBOUND_TAGS.includes(tag)).sort();
  return [...RIFTBOUND_TAGS.filter((tag) => own.has(tag)), ...extra, ...RIFTBOUND_TAGS.filter((tag) => !own.has(tag))];
}
