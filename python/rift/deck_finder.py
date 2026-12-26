"""Deck finder (plan C11): each Legend's best decks, and new ones, found by islands of evolving decks that the bot
plays, between turns of training the bot on what they find.

    cd python
    python -m rift.deck_finder build --run ../runs/finder/f1 --pilot ../runs/cloud-results-4/network.pt --generations 8
    python -m rift.deck_finder decks --run ../runs/finder/f1
    python -m rift.deck_finder next --run ../runs/finder/f1 --pilot <a network trained with epoch-0/train-decks.txt>
    python -m rift.deck_finder check --run ../runs/finder/f1 --pilots <run 4's network>,<run 3's network>
    python -m rift.deck_finder report --run ../runs/finder/f1

It replaces choosing Legends and fields by hand for `rift.deck_search` (which improves one list one change at a
time, and stalls where no single change helps), and the learning builder's noisy scores (plan/STATUS.md, C7b), with
plan C4's population search, archive of styles and surrogate, C3's several pilots and C7's training on found decks.

**Islands.** Every Legend has islands of decks, each a population of its own: `--meta-islands` start from the
Legend's tournament lists (the pool's train split, repaired for `--exclude`), `--scratch-islands` from decks built
from nothing, random legal decks, half of them around a core of two cards the Legend's lists seldom play. A deck
only changes within its Legend: the Legend fixes the domains and the champions, so most cards cannot move between
Legends.

**A generation**, every island at once:
1. *New decks*: a parent from the island's archive (an elite at random, or the better of two), changed one to
   `--changes` times (`deck_search.Proposer`: a card, two copies, a battlefield, a rune), or, `--crossover` of the
   time, two parents crossed (each card's count from one of them, battlefields from both, then trimmed or filled to
   the size). Every deck is checked by `rb_py.validate_deck_json`; an `--exclude`d card is never proposed.
2. *A cheap screen*: a ridge-regression ensemble on card counts, battlefields and the Legend (`Surrogate`) guesses
   each new deck's score from the decks played so far in the same field. `--oversample` times as many decks are
   made as are played, and the ones played are the best by the guess plus `--explore` times the ensemble's spread,
   so a deck it knows little about still gets played.
3. *Real games*: units as `rift.deck_search` plays them (one opponent drawn by the field's weights and one seed,
   both seats, the same for every deck, so decks compare unit by unit), successive halving over `--rounds`, within
   each island: a deck competes only with its own island's new decks, so a weak island is not culled by a strong one.
4. *Styles*: an island keeps the best deck of each style cell (`Cards.style`): the main deck's mean Energy cost, its
   share of units and its interaction (reactions, removal, counters, stuns, moves), each cut in three at the
   tournament lists' tertiles, 27 cells. A deck takes a cell if it is empty, or if it beats the deck there on the
   units both have played. A good control deck is not thrown away for a better aggro deck.
5. *Deeper numbers for the leaders*: each island's best `--deepen` decks are played to `--deep` units.
6. *Migration*, every `--migrate-every` generations: each meta island's best goes to its Legend's next meta island,
   and a graduated scratch island's best to its Legend's first meta island. Scratch islands never receive: a tuned
   tournament list would take them over before a new idea grows.

**A fair start for new decks.** For the first `--nursery` generations of the first epoch, scratch islands play a
field of their own: every scratch island's seed decks, evenly, so new decks are judged against each other and not
culled by tuned lists before they improve. Then they graduate: their best `--graduate` decks play the real field
and keep their cells; the rest go.

**The field**, fixed for an epoch so a unit means the same all epoch: `--field` (as `rift.meta matrix --decks`)
weighted by `--weights`, and from the second epoch with each confirmed improvement in place of its Legend's deck and
the finder's own best decks added, `--own-share` of the weight between them.

**New decks.** A deck is new if no tournament list of its Legend shares `--new-overlap` of its main deck (the copies
in common over the deck's size): a tuned tournament list is not new. Every deck of a Legend no list plays is new.
They have their own leaderboard, whatever their place against the best lists.

**Epochs and training.** An epoch is `--generations` generations with one pilot. `decks` closes it: each Legend's best
is confirmed against its Legend's field deck on `--confirm` fresh units (ahead by `--z` standard errors), and the
confirmed decks and the `--train-new` best new decks go to `epoch-<k>/train-decks.txt`, for a training run to deal
(`builder.found` with `env.deck_sampling.builder`, `FoundDecks`). `next --pilot` starts the next epoch with the network
trained on them: every island begins again from its best `--carry` decks, played again by the new pilot, with the
real lists again (meta islands) and `--scratch-fresh` new seeds (scratch islands). A deck survives only if it keeps
winning as the bot learns to play it, and to play against it.

**The deck builder** (`--builder`, a `rift.builder` checkpoint): it makes `--builder-share` of each meta island's new
decks (`origin: builder`), which the surrogate screens and the units judge like the rest. Every generation writes
`epoch-<k>/scores.jsonl`, each deck's units and mean score, and `rift.builder_fit` teaches the builder from those
between epochs: `next --builder` gives the next epoch the refitted one. So the search trains the builder, and the
builder starts the search from better decks.

**The check** (`check --pilots`): the best found decks, the decks they started from, the field's decks and the best new
decks, and with a builder its own greedy deck of each Legend, on fresh units, best of three (`--format match`) by
default, under every pilot. A deck's place is its worst rate
over the pilots; a found deck counts as an improvement only if it beats its start under every pilot by `--z`
standard errors. With `--heldout`, the found and new decks and their lists also play decks the search never met:
a deck tuned to its field does worse there. `report.md` has it all.

Files in `--run`: `run.json` (settings), `state.json` (decks, islands, epochs), `generations.jsonl` (each generation's
numbers), `epoch-<k>/<meta|nursery>/games.jsonl` (each unit of each deck, so a stopped run goes on and nothing is
played twice), `epoch-<k>/scores.jsonl` (each deck's units and mean score), `epoch-<k>/train-decks/`,
`epoch-<k>/check-<i>/` and `check.json`, `report.md`.
"""
import argparse
import json
import math
import os
import time
from collections import Counter

import numpy as np

from . import bans, meta
from .deck_search import Field, Games, Proposer, canonical, card_changes, deck_hash, field_weights, paired, read_jsonl

FORMAT = "rift-deck-finder/1"
#: Unit ranges that never meet: a generation's from 0, an epoch's confirmations (a Legend apart), the check.
CONFIRM_FROM = 1_000_000
CHECK_FROM = 30_000_000
#: An epoch's units have seeds this far from the last epoch's.
EPOCH_SEED = 100_000_000
#: The effect ops that make a spell or gear interaction (with reactions): what removes, stops or moves a unit, or counters.
INTERACTION_OPS = frozenset(
    {"dealDamage", "kill", "stun", "moveUnit", "returnToHand", "counterSpell", "exhaust", "banish", "mutualDamage", "splitDamage", "takeControl", "recall", "modifyMightEach"}
)
PYTHON_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def strip(spec):
    """A deck under one name, so the same cards always hash the same (`canonical` keeps every key, and a deck needs
    a name to be legal)."""
    spec = dict(spec, name="deck finder")
    if not spec.get("sideboard"):
        spec.pop("sideboard", None)
    return spec


# --- Cards, styles and new decks -------------------------------------------------------------


def _ops(x, out):
    if isinstance(x, dict):
        if "op" in x:
            out.add(x["op"])
        for v in x.values():
            _ops(v, out)
    elif isinstance(x, list):
        for v in x:
            _ops(v, out)


class Cards:
    """What the styles and the surrogate read of the cards: `port/cards.json`."""

    def __init__(self, path=None):
        with open(path or os.path.join(meta.REPOSITORY, "port", "cards.json"), encoding="utf8") as f:
            cards = json.load(f)["cards"]
        self.kind, self.cost, self.interacts = {}, {}, {}
        for c in cards:
            self.kind[c["id"]] = c.get("type")
            self.cost[c["id"]] = float((c.get("cost") or {}).get("energy") or 0)
            ops = set()
            _ops(c.get("abilities"), ops)
            reacts = "reaction" in (c.get("keywords") or []) or any(isinstance(a, dict) and a.get("timing") == "reaction" for a in c.get("abilities") or [])
            self.interacts[c["id"]] = c.get("type") in ("spell", "gear") and (reacts or bool(ops & INTERACTION_OPS))
        self.main_ids = sorted(i for i, k in self.kind.items() if k in ("unit", "spell", "gear"))
        self.battlefield_ids = sorted(i for i, k in self.kind.items() if k == "battlefield")
        self.legend_ids = sorted(i for i, k in self.kind.items() if k == "legend")

    def style(self, spec):
        """(mean Energy cost, share of units, copies of interaction) of the main deck."""
        main = spec["main"]
        n = sum(main.values()) or 1
        curve = sum(self.cost.get(c, 0.0) * k for c, k in main.items()) / n
        units = sum(k for c, k in main.items() if self.kind.get(c) == "unit") / n
        interaction = float(sum(k for c, k in main.items() if self.interacts.get(c)))
        return (curve, units, interaction)


def style_edges(cards, decks):
    """Each style axis cut in three at the decks' tertiles (the tournament lists'), so cells follow real decks."""
    styles = np.array([cards.style(d) for d in decks], dtype=np.float64)
    return [np.quantile(styles[:, k], [1 / 3, 2 / 3]).tolist() for k in range(3)]


def cell_of(style, edges):
    return ",".join(str(int(np.searchsorted(edges[k], style[k], side="right"))) for k in range(3))


def overlap(main, other):
    """The share of `main`'s copies that `other` holds too."""
    n = sum(main.values()) or 1
    return sum(min(k, other.get(c, 0)) for c, k in main.items()) / n


def nearest_list(spec, real):
    """The largest overlap of `spec`'s main deck with a tournament list of its Legend (0 when it has none)."""
    return max((overlap(spec["main"], m) for m in real.get(spec["legend"], [])), default=0.0)


# --- The surrogate ---------------------------------------------------------------------------


class Surrogate:
    """A deck's score against the field guessed from its cards: an ensemble of ridge regressions, each on a resample
    of the decks played, on card counts (a third a copy), battlefields and the Legend. The spread of the members is
    how unsure it is."""

    def __init__(self, cards, members=8, ridge=3.0):
        self.index = {c: i for i, c in enumerate(cards.main_ids)}
        at = len(self.index)
        self.fields = {b: at + i for i, b in enumerate(cards.battlefield_ids)}
        at += len(self.fields)
        self.legends = {x: at + i for i, x in enumerate(cards.legend_ids)}
        at += len(self.legends)
        self.dim = at + 1
        self.members, self.ridge = members, ridge
        self.weights = None
        self.center = 0.0

    def features(self, specs):
        x = np.zeros((len(specs), self.dim))
        for r, s in enumerate(specs):
            for c, k in s["main"].items():
                if c in self.index:
                    x[r, self.index[c]] = k / 3.0
            for b in s.get("battlefields") or []:
                if b in self.fields:
                    x[r, self.fields[b]] = 1.0
            if s["legend"] in self.legends:
                x[r, self.legends[s["legend"]]] = 1.0
            x[r, -1] = 1.0
        return x

    def fit(self, specs, scores, weights, rng):
        x = self.features(specs)
        y = np.asarray(scores, dtype=np.float64)
        w = np.asarray(weights, dtype=np.float64)
        self.center = float(np.average(y, weights=w))
        members = []
        for _ in range(self.members):
            pick = rng.integers(0, len(y), len(y))
            root = np.sqrt(w[pick])
            xs, ys = x[pick] * root[:, None], (y[pick] - self.center) * root
            if len(ys) <= self.dim:
                alpha = np.linalg.solve(xs @ xs.T + self.ridge * np.eye(len(ys)), ys)
                members.append(xs.T @ alpha)
            else:
                members.append(np.linalg.solve(xs.T @ xs + self.ridge * np.eye(self.dim), xs.T @ ys))
        self.weights = np.array(members)
        return self

    def predict(self, specs):
        guesses = self.features(specs) @ self.weights.T + self.center
        return guesses.mean(1), guesses.std(1)


# --- Making decks ----------------------------------------------------------------------------


def crossover(a, b, rng):
    """A child of two decks of one Legend: each card's count from one parent or the other, the champion's copy kept,
    trimmed or filled (from cards either parent plays, by the larger count) to `a`'s size; battlefields drawn from
    both parents' and runes from one. None if it cannot be filled."""
    size = sum(a["main"].values())
    champion = a.get("champion")
    main = {}
    pool = sorted(set(a["main"]) | set(b["main"]))
    for card in pool:
        n = (a if rng.random() < 0.5 else b)["main"].get(card, 0)
        if n:
            main[card] = n
    if champion:
        main[champion] = max(1, main.get(champion, 0))
    total = sum(main.values())
    while total > size:
        cards = [c for c in sorted(main) if c != champion or main[c] > 1]
        p = np.array([main[c] for c in cards], dtype=np.float64)
        c = cards[rng.choice(len(cards), p=p / p.sum())]
        main[c] -= 1
        total -= 1
        if not main[c]:
            del main[c]
    while total < size:
        cards = [c for c in pool if main.get(c, 0) < 3]
        if not cards:
            return None
        p = np.array([max(a["main"].get(c, 0), b["main"].get(c, 0)) for c in cards], dtype=np.float64)
        c = cards[rng.choice(len(cards), p=p / p.sum())]
        main[c] = main.get(c, 0) + 1
        total += 1
    fields = sorted(set(a.get("battlefields") or []) | set(b.get("battlefields") or []))
    k = min(len(a.get("battlefields") or []), len(fields))
    held = [fields[i] for i in sorted(rng.choice(len(fields), size=k, replace=False))] if k else []
    runes = dict((a if rng.random() < 0.5 else b).get("runes") or {})
    return dict(a, main=main, battlefields=held, runes=runes)


# --- Training on found decks -----------------------------------------------------------------


def read_deck_list(path):
    """A list of deck files (comma- or line-separated, relative to `python/`) or a folder of them: their texts."""
    if os.path.isdir(path):
        files = [os.path.join(path, n) for n in sorted(os.listdir(path)) if n.endswith(".json")]
    else:
        with open(path, encoding="utf8") as f:
            files = [x.strip() for x in f.read().replace("\n", ",").split(",") if x.strip()]
    texts = []
    for name in files:
        full = name if os.path.isabs(name) else os.path.join(PYTHON_DIR, name)
        with open(full, encoding="utf8") as f:
            texts.append(json.dumps(json.load(f)))
    return texts


class FoundDecks:
    """What a training run deals in the learning builder's place when `builder.found` names a deck list (the deck
    finder's `train-decks.txt`): `env.deck_sampling.builder` of the games give one seat one of these decks, as
    `DeckLearner` deals its own. Nothing is scored or learned here; the network learns to play the decks, and to
    play against them."""

    metrics = {}

    def __init__(self, path, rb, say=print):
        self.path = path
        self.texts = read_deck_list(path)
        if not self.texts:
            raise SystemExit(f"builder.found: no decks in {path}")
        for text in self.texts:
            problems = list(rb.validate_deck_json(text))
            if problems:
                raise SystemExit(f"builder.found: a deck of {path} is not legal: {problems}")
        say(f"dealing {len(self.texts)} found decks from {path}")

    def start(self, update):
        pass

    def dealt(self):
        """For `env.set_built`: (id, DeckSpec JSON), the id a deck's place in the list."""
        return list(enumerate(self.texts))

    def record(self, *args):
        pass

    def step(self, update):
        return False

    def state_dict(self):
        return dict(kind="found", path=self.path, texts=list(self.texts))

    def load_state_dict(self, state):
        if state.get("kind") == "found" and state.get("texts") != self.texts:
            raise SystemExit(f"builder.found: {self.path} holds other decks than the run was dealing; start a new run")


# --- The finder ------------------------------------------------------------------------------


class Finder:
    def __init__(self, run, rb, settings, state, say=print, device="cpu", slots=256, threads=8, ram_pause_mb=0):
        self.run, self.rb, self.settings, self.state, self.say = run, rb, settings, state, say
        self.device, self.slots, self.threads, self.ram_pause_mb = device, slots, threads, ram_pause_mb
        self.cards = Cards()
        self.exclude = frozenset(settings.get("exclude", ()))
        self.lists = [row["deck"] for row in meta.tournament_lists()[1]]
        self.real = {}
        for split, rows in meta.manifest().items():
            for row in rows if isinstance(rows, list) else []:
                if isinstance(row, dict) and isinstance(row.get("deck"), dict):
                    self.real.setdefault(row["legend"], []).append(row["deck"]["main"])
        self.proposers = {}
        self.pilot = None
        self.games = {}
        self.builder_net, self.builder_path = None, None
        self.rounds = [int(x) for x in str(settings["rounds"]).split(",")]

    # Numbers.

    def epoch(self):
        return self.state["epochs"][-1]

    def epoch_dir(self, k=None):
        return os.path.join(self.run, f"epoch-{len(self.state['epochs']) - 1 if k is None else k}")

    def text(self, h):
        return self.state["decks"][h]["text"]

    def spec(self, h):
        return json.loads(self.text(h))

    def games_for(self, key):
        """The epoch's game record for a field ("meta" or "nursery"), played by the epoch's pilot."""
        if key not in self.games:
            ep = self.epoch()
            if self.pilot is None:
                self.pilot = meta.make_pilot(ep["pilot"], self.rb, True, self.device, self.threads)
            decks = ep["field"] if key == "meta" else ep["nursery"]
            folder = os.path.join(self.epoch_dir(), key)
            os.makedirs(folder, exist_ok=True)
            field = Field(decks, [d["weight"] for d in decks], ep["seed"])
            self.games[key] = Games(folder, self.rb, self.pilot, field, ep["seed"], self.slots, self.threads, say=self.say, ram_pause_mb=self.ram_pause_mb)
        return self.games[key]

    def has(self, key):
        """Whether the epoch has that field: the nursery only while scratch islands are in it."""
        return key == "meta" or bool(self.epoch().get("nursery"))

    def units_of(self, key, h):
        if not self.has(key):
            return 0
        results = self.games_for(key).results
        n = 0
        while (h, n) in results:
            n += 1
        return n

    def fitness(self, key, h):
        """A deck's mean score on the units it has played from 0, or None before any."""
        n = self.units_of(key, h)
        if not n:
            return None
        results = self.games_for(key).results
        return float(np.mean([results[(h, u)] for u in range(n)]))

    def play(self, key, hashes, units):
        """Every deck of `hashes` on units 0 to `units` of a field, at once (what is already played is kept)."""
        hashes = list(dict.fromkeys(hashes))
        if hashes and self.has(key):
            self.games_for(key).scores([self.text(h) for h in hashes], range(units))

    def write_scores(self):
        """Every deck the epoch has played, its units and mean score on each field, to `epoch-<k>/scores.jsonl`: what
        `rift.builder_fit` learns from. The units' own results stay in `games.jsonl` on the machine; this is pushed."""
        k = len(self.state["epochs"]) - 1
        path = os.path.join(self.epoch_dir(), "scores.jsonl")
        rows = 0
        with open(path + ".tmp", "w", encoding="utf8") as f:
            for key in ("meta", "nursery"):
                if not self.has(key):
                    continue
                for h, d in self.state["decks"].items():
                    n = self.units_of(key, h)
                    if n:
                        f.write(json.dumps(dict(epoch=k, field=key, deck=h, legend=d["legend"], island=d["island"], origin=d["origin"], units=n, score=round(self.fitness(key, h), 5))) + "\n")
                        rows += 1
        os.replace(path + ".tmp", path)
        return rows

    def builder_of(self):
        """The epoch's deck builder (`rift.builder`), loaded once, or None when the epoch has none."""
        path = self.epoch().get("builder")
        if not path:
            return None
        if self.builder_net is None or self.builder_path != path:
            from . import builder as B

            self.builder_net, self.builder_path = B.load_builder(path, self.rb, self.device), path
        return self.builder_net

    def built(self, isl, want, rng, seen):
        """Up to `want` legal decks new to the run, sampled from the epoch's builder for island `isl`'s Legend."""
        builder = self.builder_of()
        if builder is None or want <= 0:
            return []
        out = []
        made = builder.sample(isl["legend"], n=2 * want, temperature=self.settings.get("builder_temperature", 0.8), seed=int(rng.integers(2**31 - 1)))
        for b in made:
            if len(out) >= want:
                break
            if b.errors:
                continue
            spec = strip(b.spec)
            if self.exclude and bans.banned_in(spec, self.exclude):
                continue
            text = canonical(spec)
            h = deck_hash(text)
            if h in seen or self.rb.validate_deck_json(text):
                continue
            seen.add(h)
            out.append(dict(spec=spec, hash=h, parents=[], change="builder", origin="builder"))
        return out

    def proposer(self, legend):
        if legend not in self.proposers:
            self.proposers[legend] = Proposer(self.rb, legend, self.lists, exclude=self.exclude)
        return self.proposers[legend]

    def register(self, spec, island, origin, parents=(), change=""):
        text = canonical(strip(spec))
        h = deck_hash(text)
        if h not in self.state["decks"]:
            self.state["decks"][h] = dict(
                text=text, legend=spec["legend"], island=island, origin=origin, parents=list(parents), change=change,
                born=[len(self.state["epochs"]) - 1, self.state["generation"]], nearest=round(nearest_list(spec, self.real), 3),
            )
        return h

    def is_new(self, h):
        return self.state["decks"][h]["nearest"] < self.settings["new_overlap"]

    # Seeds.

    def real_seeds(self, legend):
        """The Legend's tournament lists in the pool's train split, repaired for `--exclude`, no two alike."""
        out, seen = [], set()
        for row in meta.manifest()["train"]:
            if row.get("legend") != legend:
                continue
            spec = strip(row["deck"])
            if self.exclude and bans.banned_in(spec, self.exclude):
                spec, _ = bans.repair(spec, self.rb, self.lists, self.exclude)
                if spec is None:
                    continue
                spec = strip(spec)
            text = canonical(spec)
            if text in seen or self.rb.validate_deck_json(text):
                continue
            seen.add(text)
            out.append((spec, row["id"]))
        return out

    def scratch_deck(self, legend, rng):
        """A legal deck from nothing: random, or half the time with three copies each of two cards the Legend's
        lists seldom play (a core to build around)."""
        proposer = self.proposer(legend)
        for _ in range(20):
            spec = strip(json.loads(self.rb.random_deck_json(int(rng.integers(2**31 - 1)), legend)))
            if self.exclude and bans.banned_in(spec, self.exclude):
                spec, _ = bans.repair(spec, self.rb, self.lists, self.exclude)
                if spec is None:
                    continue
                spec = strip(spec)
            kind = "random"
            if rng.random() < 0.5:
                cored = self.with_core(spec, proposer, rng)
                if cored is not None:
                    spec, kind = cored
            if not self.rb.validate_deck_json(canonical(spec)):
                return spec, kind
        return None

    def with_core(self, spec, proposer, rng):
        played = proposer.weight - proposer.weight.min()
        common = {proposer.main[i] for i in np.argsort(-played)[:12] if played[i] > 0}
        rare = [c for c in proposer.main if c not in common and c != spec.get("champion")]
        if len(rare) < 2:
            return None
        core = [rare[i] for i in rng.choice(len(rare), size=2, replace=False)]
        main = dict(spec["main"])
        size = sum(main.values())
        for c in core:
            main[c] = 3
        while sum(main.values()) > size:
            out = [c for c in sorted(main) if c not in core and (c != spec.get("champion") or main[c] > 1)]
            if not out:
                return None
            c = out[rng.integers(len(out))]
            main[c] -= 1
            if not main[c]:
                del main[c]
        new = dict(spec, main=main)
        if self.rb.validate_deck_json(canonical(new)):
            return None
        return new, "core " + ", ".join(core)

    # Islands.

    def islands_of(self, legend, kind=None):
        return [i for i, isl in enumerate(self.state["islands"]) if isl["legend"] == legend and (kind is None or isl["kind"] == kind)]

    def best(self, i):
        isl = self.state["islands"][i]
        elites = list(isl["cells"].values())
        if not elites:
            return None
        return max(elites, key=lambda h: self.fitness(isl["field"], h) or 0.0)

    def offer(self, i, h):
        """`h` into island `i`'s archive: its style's cell, if empty or if `h` beats the deck there on the units
        both have played. True if it went in."""
        isl = self.state["islands"][i]
        cell = cell_of(self.cards.style(self.spec(h)), self.settings["edges"])
        old = isl["cells"].get(cell)
        if old == h:
            return False
        if old is not None:
            key = isl["field"]
            n = min(self.units_of(key, h), self.units_of(key, old))
            if n == 0:
                return False
            s = self.games_for(key).scores([self.text(h), self.text(old)], range(n))
            if s[0].mean() <= s[1].mean():
                return False
        isl["cells"][cell] = h
        return True

    def plant(self, planted):
        """Seeds (island, hash) played on their island's field to the last round's units, then offered."""
        last = self.rounds[-1]
        for key in ("meta", "nursery"):
            self.play(key, [h for i, h in planted if self.state["islands"][i]["field"] == key], last)
        for i, h in planted:
            self.offer(i, h)

    def start_epoch(self, pilot, field, carry=None, builder=None):
        """A new epoch: its field, pilot and deck builder (None: no built decks), the islands made (the first) or
        begun again from `carry`."""
        s = self.settings
        k = len(self.state["epochs"])
        rng = np.random.default_rng([s["seed"], k, 0, 5])
        self.state["epochs"].append(dict(pilot=pilot, builder=builder, seed=s["seed"] + EPOCH_SEED * k, field=field, nursery=None, started=time.time(), closed=None))
        self.state["generation"] = 0
        self.games, self.pilot = {}, None
        planted = []
        if k == 0:
            for legend in s["legends"]:
                seeds = self.real_seeds(legend)
                if seeds:
                    for j in range(s["meta_islands"]):
                        self.state["islands"].append(dict(id=f"{legend}/meta/{j}", legend=legend, kind="meta", field="meta", cells={}))
                        i = len(self.state["islands"]) - 1
                        planted += [(i, self.register(spec, self.state["islands"][i]["id"], "meta", change=f"list {name}")) for spec, name in seeds]
                if legend in s["scratch_legends"]:
                    for j in range(s["scratch_islands"]):
                        self.state["islands"].append(dict(id=f"{legend}/scratch/{j}", legend=legend, kind="scratch", field="nursery" if s["nursery"] > 0 else "meta", cells={}))
                        i = len(self.state["islands"]) - 1
                        for _ in range(s["scratch_seeds"]):
                            made = self.scratch_deck(legend, rng)
                            if made is not None:
                                planted.append((i, self.register(made[0], self.state["islands"][i]["id"], "scratch", change=made[1])))
        else:
            for i, isl in enumerate(self.state["islands"]):
                keep = carry.get(isl["id"], [])
                isl["cells"] = {}
                planted += [(i, h) for h in keep]
                if isl["kind"] == "meta":
                    planted += [(i, self.register(spec, isl["id"], "meta", change=f"list {name}")) for spec, name in self.real_seeds(isl["legend"])]
                else:
                    for _ in range(s["scratch_fresh"]):
                        made = self.scratch_deck(isl["legend"], rng)
                        if made is not None:
                            planted.append((i, self.register(made[0], isl["id"], "scratch", change=made[1])))
        nursery = [h for i, h in planted if self.state["islands"][i]["field"] == "nursery"]
        if nursery:
            self.epoch()["nursery"] = [dict(id=f"nursery-{h}", legend=self.state["decks"][h]["legend"], name=f"nursery {h}", text=self.text(h), weight=1.0 / len(nursery)) for h in nursery]
        self.say(f"epoch {k}: {len(self.state['islands'])} islands, {len(planted)} seed decks, pilot {pilot}" + (f", deck builder {builder}" if builder else ""))
        self.plant(planted)

    def surrogate_for(self, key, rng):
        """The surrogate fitted on every deck played in a field this epoch, or None with too few."""
        if not self.has(key):
            return None
        rows = []
        for h in self.state["decks"]:
            n = self.units_of(key, h)
            if n >= self.rounds[0]:
                rows.append((self.spec(h), self.fitness(key, h), n))
        if len(rows) < self.settings["surrogate_min"]:
            return None
        specs, scores, units = zip(*rows)
        return Surrogate(self.cards, self.settings["surrogate_members"], self.settings["surrogate_ridge"]).fit(list(specs), scores, units, rng)

    def pick(self, isl, elites, rng):
        """A parent: an elite at random, or the better of two."""
        a = elites[rng.integers(len(elites))]
        if rng.random() < 0.5:
            return a
        b = elites[rng.integers(len(elites))]
        return a if (self.fitness(isl["field"], a) or 0) >= (self.fitness(isl["field"], b) or 0) else b

    def offspring(self, i, want, rng):
        """Up to `want` legal decks new to the run, made from island `i`'s elites."""
        s, isl = self.settings, self.state["islands"][i]
        elites = sorted(isl["cells"].values())
        proposer = self.proposer(isl["legend"])
        out, seen = [], set(self.state["decks"])
        # The epoch's builder makes `--builder-share` of them (meta islands only by default: a scratch island grows its
        # own ideas, and the builder starts from the tournament lists).
        if isl["kind"] == "meta" or s.get("builder_islands") == "all":
            out += self.built(isl, int(round(want * s.get("builder_share", 0.5))), rng, seen)
        tries = 0
        while len(out) < want and tries < 20 * want:
            tries += 1
            if len(elites) >= 2 and rng.random() < s["crossover"]:
                a = self.pick(isl, elites, rng)
                b = self.pick(isl, [e for e in elites if e != a], rng)
                spec = crossover(self.spec(a), self.spec(b), rng)
                if spec is None:
                    continue
                parents, change = [a, b], f"cross of {a} and {b}"
            else:
                a = self.pick(isl, elites, rng)
                spec, changes = self.spec(a), []
                for _ in range(int(rng.integers(1, s["changes"] + 1))):
                    made = proposer.neighbours(spec, 1, rng)
                    if not made:
                        break
                    spec, what = made[0]
                    changes.append(what)
                if not changes:
                    continue
                parents, change = [a], "; ".join(changes)
            text = canonical(strip(spec))
            h = deck_hash(text)
            if h in seen or self.rb.validate_deck_json(text):
                continue
            seen.add(h)
            out.append(dict(spec=strip(spec), hash=h, parents=parents, change=change))
        return out

    def generation(self):
        s, st = self.settings, self.state
        k, g = len(st["epochs"]) - 1, st["generation"]
        started = time.time()
        if k == 0 and g == s["nursery"]:
            self.graduate()
        islands = st["islands"]
        record = dict(epoch=k, generation=g, islands={})
        # 1 and 2: new decks, screened by the surrogate of their island's field.
        surrogates = {key: self.surrogate_for(key, np.random.default_rng([s["seed"], k, g, 99, j])) for j, key in enumerate(("meta", "nursery"))}
        entries = []
        for i, isl in enumerate(islands):
            if not isl["cells"]:
                continue
            rng = np.random.default_rng([s["seed"], k, g, i, 1])
            sur = surrogates[isl["field"]]
            made = self.offspring(i, s["children"] * (s["oversample"] if sur is not None else 1), rng)
            if sur is not None and len(made) > s["children"]:
                mean, spread = sur.predict([m["spec"] for m in made])
                order = np.argsort(-(mean + s["explore"] * spread), kind="stable")
                made = [made[j] for j in order[: s["children"]]]
            for m in made:
                origin = m.get("origin") or st["decks"][m["parents"][0]]["origin"]
                h = self.register(m["spec"], isl["id"], origin, m["parents"], m["change"])
                entries.append((i, h))
            record["islands"][isl["id"]] = dict(made=len(made), built=sum(1 for m in made if m["change"] == "builder"))
        # 3: successive halving within each island.
        finals = {}
        for key in ("meta", "nursery"):
            alive = {}
            for i, h in entries:
                if islands[i]["field"] == key:
                    alive.setdefault(i, []).append(h)
            for r, units in enumerate(self.rounds):
                if not alive:
                    break
                self.play(key, [h for hs in alive.values() for h in hs], units)
                if r == len(self.rounds) - 1:
                    break
                for i in alive:
                    order = sorted(alive[i], key=lambda h: -self.fitness(key, h))
                    alive[i] = order[: max(1, math.ceil(len(order) * s["keep"]))]
            finals.update(alive)
        # 4: the archive.
        for i, hs in finals.items():
            took = [h for h in hs if self.offer(i, h)]
            record["islands"][islands[i]["id"]]["taken"] = len(took)
            record["islands"][islands[i]["id"]]["built_taken"] = sum(1 for h in took if st["decks"][h]["change"] == "builder")
        # 5: the leaders measured deeper.
        for key in ("meta", "nursery"):
            leaders = []
            for i, isl in enumerate(islands):
                if isl["field"] == key and isl["cells"]:
                    leaders += sorted(isl["cells"].values(), key=lambda h: -(self.fitness(key, h) or 0))[: s["deepen"]]
            self.play(key, leaders, s["deep"])
        # 6: migration.
        if s["migrate_every"] and (g + 1) % s["migrate_every"] == 0:
            record["migrated"] = self.migrate()
        for i, isl in enumerate(islands):
            best = self.best(i)
            rec = record["islands"].setdefault(isl["id"], {})
            rec.update(cells=len(isl["cells"]), field=isl["field"], best=best, best_score=self.fitness(isl["field"], best) if best else None)
        st["generation"] += 1
        record["seconds"] = round(time.time() - started, 1)
        record["played"] = sum(gm.played for gm in self.games.values())
        with open(os.path.join(self.run, "generations.jsonl"), "a", encoding="utf8") as f:
            f.write(json.dumps(record) + "\n")
        save_state(self.run, st)
        self.write_scores()
        tops = sorted(((rec.get("best_score") or 0, iid) for iid, rec in record["islands"].items()), reverse=True)[:3]
        self.say(f"epoch {k} generation {g}: {len(entries)} new decks played, {record['seconds']:.0f} s; best " + ", ".join(f"{iid} {sc:.3f}" for sc, iid in tops))

    def migrate(self):
        """Each meta island's best to its Legend's next meta island, a graduated scratch island's best to its Legend's
        first; scratch islands never receive."""
        moves = []
        for legend in self.settings["legends"]:
            metas = self.islands_of(legend, "meta")
            for j, i in enumerate(metas):
                if len(metas) > 1 and self.best(i):
                    moves.append((self.best(i), metas[(j + 1) % len(metas)]))
            for i in self.islands_of(legend, "scratch"):
                if metas and self.state["islands"][i]["field"] == "meta" and self.best(i):
                    moves.append((self.best(i), metas[0]))
        self.play("meta", [h for h, _ in moves], self.rounds[-1])
        return [dict(deck=h, to=self.state["islands"][i]["id"], taken=self.offer(i, h)) for h, i in moves]

    def graduate(self):
        """Scratch islands from their own field to the real one: the best `--graduate` decks play it and keep cells."""
        moving = {}
        for i, isl in enumerate(self.state["islands"]):
            if isl["field"] == "nursery":
                moving[i] = sorted(isl["cells"].values(), key=lambda h: -(self.fitness("nursery", h) or 0))[: self.settings["graduate"]]
        if not moving:
            return
        self.play("meta", [h for hs in moving.values() for h in hs], self.rounds[-1])
        for i, hs in moving.items():
            self.state["islands"][i].update(field="meta", cells={})
            for h in hs:
                self.offer(i, h)
        self.say(f"graduated {len(moving)} scratch islands to the field")

    # The end of an epoch.

    def legend_best(self, legend):
        """The Legend's best deck on the field this epoch, over all its islands, measured to the last round."""
        found = [h for i in self.islands_of(legend) for h in self.state["islands"][i]["cells"].values() if self.state["islands"][i]["field"] == "meta"]
        found = [h for h in found if self.units_of("meta", h) >= self.rounds[-1]]
        return max(found, key=lambda h: self.fitness("meta", h)) if found else None

    def close(self):
        """Confirm each Legend's best against its field deck; write the decks training deals."""
        s, ep = self.settings, self.epoch()
        if ep["closed"] is not None:
            return ep["closed"]
        self.graduate()
        field_by_legend = {}
        for d in ep["field"]:
            if d["weight"] > 0 and not d["id"].startswith("found-"):
                field_by_legend.setdefault(d["legend"], d)
        confirmed = {}
        bests = {legend: self.legend_best(legend) for legend in s["legends"]}
        jobs = []
        for n, legend in enumerate(s["legends"]):
            h, start = bests[legend], field_by_legend.get(legend)
            if h is None or start is None:
                continue
            units = range(CONFIRM_FROM + n * s["confirm"], CONFIRM_FROM + (n + 1) * s["confirm"])
            jobs.append((legend, h, start, units))
        games = self.games_for("meta")
        for legend, h, start, units in jobs:
            sc = games.scores([start["text"], self.text(h)], units)
            mean, se = paired(sc[1:] - sc[0])
            taken = bool(mean[0] - s["z"] * se[0] > 0)
            confirmed[legend] = dict(deck=h, start=start["id"], diff=float(mean[0]), se=float(se[0]), rate=float(sc[1].mean()), start_rate=float(sc[0].mean()), taken=taken)
            self.say(f"  {legend}: {h} {mean[0]:+.3f} ({se[0]:.3f}) against {start['id']}" + (" confirmed" if taken else ""))
        new = [h for h in self.state["decks"] if self.state["decks"][h]["legend"] in s["legends"] and self.units_of("meta", h) >= self.rounds[-1] and self.is_new(h)]
        new = sorted(new, key=lambda h: -self.fitness("meta", h))[: s["train_new"]]
        out = os.path.join(self.epoch_dir(), "train-decks")
        os.makedirs(out, exist_ok=True)
        paths = []
        for kind, hs in (("best", [c["deck"] for c in confirmed.values() if c["taken"]]), ("new", new)):
            for h in hs:
                spec = dict(self.spec(h), name=f"{self.state['decks'][h]['legend']} ({'found' if kind == 'best' else 'new'}, deck finder {h})")
                path = os.path.join(out, f"{kind}-{self.state['decks'][h]['legend']}-{h}.json")
                with open(path, "w", encoding="utf8") as f:
                    json.dump(spec, f, indent=2)
                paths.append(os.path.relpath(path, PYTHON_DIR).replace(os.sep, "/"))
        with open(os.path.join(self.epoch_dir(), "train-decks.txt"), "w", encoding="utf8") as f:
            f.write(",".join(paths))
        ep["closed"] = dict(confirmed=confirmed, new=new, train=paths, at=time.time())
        save_state(self.run, self.state)
        self.write_scores()
        self.say(f"epoch {len(self.state['epochs']) - 1} closed: {sum(c['taken'] for c in confirmed.values())} confirmed of {len(confirmed)}, {len(new)} new decks; {len(paths)} decks for training")
        return ep["closed"]

    def next_field(self):
        """The next epoch's field: each confirmed improvement in place of its Legend's deck, the epoch's own best
        added with `--own-share` of the weight."""
        s, ep = self.settings, self.epoch()
        closed = ep["closed"]
        field = [dict(d) for d in ep["field"] if not d["id"].startswith("found-")]
        replaced = set()
        for legend, c in closed["confirmed"].items():
            if c["taken"]:
                for d in field:
                    if d["id"] == c["start"]:
                        d.update(id=f"{d['id']}+{c['deck']}", text=self.text(c["deck"]), name=d["name"] + " (found)")
                        replaced.add(c["deck"])
        # The epoch's strongest decks, a Legend's best each, not its new ones: a new deck is a weak one so far, and a
        # quarter of the field of weak decks raised every deck's rate in the first run (2026-11-15).
        bests = [h for h in (self.legend_best(x) for x in s["legends"]) if h and h not in replaced]
        own = sorted(bests, key=lambda h: -self.fitness("meta", h))[: s["own_k"]]
        total = sum(d["weight"] for d in field)
        for d in field:
            d["weight"] = d["weight"] / total * (1 - s["own_share"] if own else 1)
        for h in own:
            d = self.state["decks"][h]
            field.append(dict(id=f"found-{h}", legend=d["legend"], name=f"found {h}", text=d["text"], weight=s["own_share"] / len(own)))
        return field

    def carried(self):
        """Each island's best `--carry` decks of this epoch, by this epoch's numbers."""
        out = {}
        for isl in self.state["islands"]:
            key = isl["field"]
            out[isl["id"]] = sorted(isl["cells"].values(), key=lambda h: -(self.fitness(key, h) or 0))[: self.settings["carry"]]
        return out

    # The check.

    def check(self, pilots, units, bo3, top, heldout=None, builder_decks=True, builder=None):
        """The best found and new decks, their starts and the field's decks, on fresh units under every pilot; with
        `heldout` (decks, as the field's), the found and new decks and their lists against those too. With a deck
        builder (`builder`, or the epoch's), its own deck of each Legend too, built greedily (`kind` builder), paired
        against the Legend's tournament list: whether the builder alone, with no search, beats the lists (plan C7c)."""
        s, ep = self.settings, self.epoch()
        field_decks = [d for d in ep["field"] if d["weight"] > 0]
        # A found deck is measured against its Legend's tournament list, the first epoch's field deck: a later field
        # holds the decks earlier epochs found, which would hide what those epochs gained.
        original = {}
        for d in self.state["epochs"][0]["field"]:
            if d["weight"] > 0:
                original.setdefault(d["legend"], d)
        found = sorted((h for h in (self.legend_best(x) for x in s["legends"]) if h), key=lambda h: -self.fitness("meta", h))[:top]
        new = [h for h in self.state["decks"] if self.state["decks"][h]["legend"] in s["legends"] and self.units_of("meta", h) >= self.rounds[-1] and self.is_new(h)]
        new = [h for h in sorted(new, key=lambda h: -self.fitness("meta", h)) if h not in found][:top]
        rows = [dict(key=f"field:{d['id']}", kind="field", legend=d["legend"], name=d["name"], text=d["text"]) for d in field_decks]
        start_key = {}
        for legend, d in original.items():
            same = [r for r in rows if r["text"] == d["text"]]
            if same:
                start_key[legend] = same[0]["key"]
            else:
                rows.append(dict(key=f"list:{d['id']}", kind="list", legend=legend, name=f"{d['name']} (tournament list)", text=d["text"]))
                start_key[legend] = rows[-1]["key"]
        for kind, hs in (("found", found), ("new", new)):
            for h in hs:
                d = self.state["decks"][h]
                rows.append(dict(key=h, kind=kind, legend=d["legend"], name=f"{d['legend']} {h}", text=d["text"], start=start_key.get(d["legend"]), nearest=d["nearest"], origin=d["origin"]))
        path = (builder or ep.get("builder")) if builder_decks else None
        if path:
            from . import builder as B

            made_by = B.load_builder(path, self.rb, self.device)
            texts = {r["text"] for r in rows}
            for legend in s["legends"]:
                b = made_by.sample(legend, n=1, temperature=0, seed=0)[0]
                spec = strip(b.spec)
                if b.errors or (self.exclude and bans.banned_in(spec, self.exclude)):
                    self.say(f"check: the deck builder's {legend} deck is not legal ({b.errors}), left out")
                    continue
                text = canonical(spec)
                if text not in texts:
                    texts.add(text)
                    rows.append(dict(key=f"builder:{legend}", kind="builder", legend=legend, name=f"{legend} (deck builder)", text=text, start=start_key.get(legend)))
        data = dict(epoch=len(self.state["epochs"]) - 1, units=units, format="match" if bo3 else "game", z=s["z"], builder=path, rows=rows,
                    pilots=self.measure(rows, field_decks, pilots, units, bo3, "check"))
        if heldout:
            # The found and new decks and their tournament lists against decks the search never met: a deck tuned to the
            # field it was searched against does not beat these lists as well (plan C9, "Overfitting to the field").
            mine = ("found", "new", "builder")
            keys = {r["start"] for r in rows if r["kind"] in mine and r.get("start")}
            held_rows = [r for r in rows if r["kind"] in mine or r["key"] in keys]
            data["heldout"] = dict(decks=[d["id"] for d in heldout], rows=[r["key"] for r in held_rows],
                                   pilots=self.measure(held_rows, heldout, pilots, units, bo3, "heldout"))
        with open(os.path.join(self.epoch_dir(), "check.json"), "w", encoding="utf8") as f:
            json.dump(data, f, indent=1)
        return data

    def measure(self, rows, field_decks, pilots, units, bo3, name):
        """Each row's rate against `field_decks` on the check's units under each pilot, and a found deck's paired
        difference with its start where the start is among the rows."""
        ep = self.epoch()
        texts = [r["text"] for r in rows]
        where = range(CHECK_FROM, CHECK_FROM + units)
        index = {r["key"]: j for j, r in enumerate(rows)}
        results = []
        for p, path in enumerate(pilots):
            self.say(f"{name}: {len(rows)} decks against {len(field_decks)}, {units} units, pilot {path}")
            folder = os.path.join(self.epoch_dir(), f"{name}-{p}")
            os.makedirs(folder, exist_ok=True)
            pilot = meta.make_pilot(path, self.rb, True, self.device, self.threads)
            field = Field(field_decks, [d.get("weight", 1.0) for d in field_decks], ep["seed"])
            games = Games(folder, self.rb, pilot, field, ep["seed"], self.slots, self.threads, say=self.say, ram_pause_mb=self.ram_pause_mb, bo3=bo3)
            sc = games.scores(texts, where)
            versus = {}
            for j, r in enumerate(rows):
                if r.get("start") in index:
                    mean, se = paired(sc[j : j + 1] - sc[index[r["start"]]])
                    versus[r["key"]] = dict(diff=float(mean[0]), se=float(se[0]))
            results.append(dict(pilot=path, rates=[float(x) for x in sc.mean(1)], se=[float(x) for x in sc.std(1, ddof=1) / math.sqrt(units)], versus=versus))
        return results


# --- Runs, reports and the command line ------------------------------------------------------


def save_state(run, state):
    path = os.path.join(run, "state.json")
    with open(path + ".tmp", "w", encoding="utf8") as f:
        json.dump(state, f)
    os.replace(path + ".tmp", path)


def load(run):
    with open(os.path.join(run, "run.json"), encoding="utf8") as f:
        settings = json.load(f)
    with open(os.path.join(run, "state.json"), encoding="utf8") as f:
        state = json.load(f)
    return settings, state


def resolve_legends(spec, field, rb):
    if spec == "field":
        return sorted({d["legend"] for d in field})
    if spec == "all":
        return sorted(rb.BuildSpace.legends())
    if spec == "none":
        return []
    return sorted(x for x in spec.split(",") if x)


def new_run(args, rb):
    """`run.json` and an empty state for a first `build`."""
    if args.pilot is None:
        raise SystemExit(f"{args.run} is a new run: say --pilot")
    exclude = sorted(bans.resolve(args.exclude))
    decks = meta.field_decks(args.field, rb)
    weights = field_weights(args.weights, decks)
    weights = weights / weights.sum()
    for d, w in zip(decks, weights):
        held = bans.banned_in(json.loads(d["text"]), exclude)
        if held and w > 0:
            print(f"warning: the field's {d['id']} holds excluded cards ({', '.join(held)}): repair the field first (python -m rift.bans)")
    field = [dict(id=d["id"], legend=d["legend"], name=d["name"], text=d["text"], weight=float(w)) for d, w in zip(decks, weights)]
    legends = resolve_legends(args.legends, field, rb)
    scratch = resolve_legends(args.scratch_legends, field, rb)
    cards = Cards()
    edges = style_edges(cards, [row["deck"] for row in meta.manifest()["train"]])
    settings = dict(
        format=FORMAT, legends=legends, scratch_legends=[x for x in scratch if x in legends], exclude=exclude, seed=args.seed,
        meta_islands=args.meta_islands, scratch_islands=args.scratch_islands, scratch_seeds=args.scratch_seeds, scratch_fresh=args.scratch_fresh,
        children=args.children, oversample=args.oversample, explore=args.explore, crossover=args.crossover, changes=args.changes,
        rounds=args.rounds, keep=args.keep, deepen=args.deepen, deep=args.deep, migrate_every=args.migrate_every,
        nursery=args.nursery, graduate=args.graduate, new_overlap=args.new_overlap, confirm=args.confirm, z=args.z,
        train_new=args.train_new, own_share=args.own_share, own_k=args.own_k, carry=args.carry,
        surrogate_min=args.surrogate_min, surrogate_members=args.surrogate_members, surrogate_ridge=args.surrogate_ridge,
        builder_share=args.builder_share, builder_temperature=args.builder_temperature, builder_islands=args.builder_islands,
        edges=edges, field_spec=args.field, weights_spec=args.weights,
    )
    os.makedirs(args.run, exist_ok=True)
    with open(os.path.join(args.run, "run.json"), "w", encoding="utf8") as f:
        json.dump(settings, f, indent=1)
    state = dict(format=FORMAT, generation=0, decks={}, islands=[], epochs=[])
    return settings, state, field


def finder_of(args, rb, settings, state):
    return Finder(args.run, rb, settings, state, say=lambda t: print(t, flush=True), device=args.device, slots=args.slots, threads=args.threads, ram_pause_mb=args.ram_pause_mb)


def command_build(args, rb):
    if os.path.exists(os.path.join(args.run, "state.json")):
        settings, state = load(args.run)
        finder = finder_of(args, rb, settings, state)
        if state["epochs"][-1]["closed"] is not None:
            print(f"epoch {len(state['epochs']) - 1} is closed: `next --pilot` starts the next", flush=True)
            return
    else:
        settings, state, field = new_run(args, rb)
        finder = finder_of(args, rb, settings, state)
        finder.start_epoch(args.pilot, field, builder=args.builder or None)
        save_state(args.run, state)
    while state["generation"] < args.generations:
        finder.generation()
    played = sum(g.played for g in finder.games.values())
    errors = sum(g.errors for g in finder.games.values())
    print(f"epoch {len(state['epochs']) - 1}: {state['generation']} generations; played {played} games in this process, {errors} engine errors", flush=True)
    write_report(args.run)


def command_decks(args, rb):
    settings, state = load(args.run)
    finder_of(args, rb, settings, state).close()
    write_report(args.run)


def command_next(args, rb):
    settings, state = load(args.run)
    if args.pilot is None:
        raise SystemExit("next: say --pilot, the network trained with the last epoch's train-decks.txt")
    last = state["epochs"][-1]
    if last["closed"] is None and last["pilot"] == args.pilot and len(state["epochs"]) > 1:
        print(f"epoch {len(state['epochs']) - 1} has begun with {args.pilot} already", flush=True)
        return
    finder = finder_of(args, rb, settings, state)
    finder.close()
    field, carry = finder.next_field(), finder.carried()
    # The deck builder: --builder (one fitted on what the closed epoch found, `rift.builder_fit`), or the last epoch's.
    builder = args.builder or last.get("builder")
    finder.start_epoch(args.pilot, field, carry, builder=builder)
    save_state(args.run, state)


def command_check(args, rb):
    settings, state = load(args.run)
    pilots = [p for p in args.pilots.split(",") if p]
    if not pilots:
        raise SystemExit("check: say --pilots")
    heldout = None
    if args.heldout:
        played = {d["text"] for ep in state["epochs"] for d in ep["field"]}
        heldout = [dict(id=d["id"], legend=d["legend"], name=d["name"], text=d["text"], weight=1.0) for d in meta.field_decks(args.heldout, rb) if d["text"] not in played]
        if not heldout:
            raise SystemExit("check: every --heldout deck is in the search's field")
    finder_of(args, rb, settings, state).check(pilots, args.units, args.format == "match", args.top, heldout, builder_decks=not args.no_builder_decks, builder=args.builder or None)
    write_report(args.run)


def check_lines(data):
    """The check's tables: every deck by its worst rate over the pilots; found decks against their starts."""
    rows, pilots = data["rows"], data["pilots"]
    worst = [min(p["rates"][j] for p in pilots) for j in range(len(rows))]
    names = [os.path.basename(p["pilot"]) if not p["pilot"].endswith("network.pt") else os.path.basename(os.path.dirname(p["pilot"])) for p in pilots]
    unit = "matches" if data["format"] == "match" else "games"
    lines = [f"## The check: {data['units']} units ({2 * data['units']} {unit}) a deck under each pilot", ""]
    lines.append("Each deck's rate against the field under each pilot, ranked by the worst of them. "
                 "Kind: `field` a deck of the field, `list` a Legend's tournament list no longer in it, `found` a Legend's best "
                 "found deck, `new` a new deck, `builder` the deck builder's own deck of the Legend (built greedily, no search).")
    lines.append("")
    lines.append("| | Deck | Kind | " + " | ".join(names) + " | Worst |")
    lines.append("|---:|---|---|" + "---:|" * (len(pilots) + 1))
    for place, j in enumerate(sorted(range(len(rows)), key=lambda j: -worst[j]), start=1):
        r = rows[j]
        cells = " | ".join(f"{100 * p['rates'][j]:.1f} +-{200 * p['se'][j]:.1f}" for p in pilots)
        lines.append(f"| {place} | {r['name']} | {r['kind']} | {cells} | {100 * worst[j]:.1f} |")
    lines += ["", "**Found, new and builder decks against their Legend's tournament list** (paired, every pilot; an improvement only if ahead under every pilot by "
              f"{data['z']} standard errors):", ""]
    lines.append("| Deck | " + " | ".join(names) + " | Improvement |")
    lines.append("|---|" + "---:|" * len(pilots) + "---|")
    for j, r in enumerate(rows):
        if r["kind"] in ("field", "list") or r["key"] not in pilots[0]["versus"]:
            continue
        vs = [p["versus"][r["key"]] for p in pilots]
        better = all(v["diff"] - data["z"] * v["se"] > 0 for v in vs)
        lines.append(f"| {r['name']} ({r['kind']}) | " + " | ".join(f"{100 * v['diff']:+.1f} ({100 * v['se']:.1f})" for v in vs) + f" | {'yes' if better else 'no'} |")
    held = data.get("heldout")
    if held:
        by_key = {r["key"]: r for r in rows}
        hrows = [by_key[k] for k in held["rows"]]
        hp = held["pilots"]
        hworst = [min(p["rates"][j] for p in hp) for j in range(len(hrows))]
        lines += ["", f"## Against a held-out field: {len(held['decks'])} decks the search never played", "",
                  "The same decks and their tournament lists, the same units and pilots, against lists of Legends outside "
                  "the search's field, evenly: a deck tuned to the field it was searched against does worse here.", ""]
        lines.append("| | Deck | Kind | " + " | ".join(names) + " | Worst | Against its list |")
        lines.append("|---:|---|---|" + "---:|" * (len(hp) + 1) + "---|")
        for place, j in enumerate(sorted(range(len(hrows)), key=lambda j: -hworst[j]), start=1):
            r = hrows[j]
            cells = " | ".join(f"{100 * p['rates'][j]:.1f} +-{200 * p['se'][j]:.1f}" for p in hp)
            vs = [p["versus"].get(r["key"]) for p in hp]
            against = ", ".join(f"{100 * v['diff']:+.1f} ({100 * v['se']:.1f})" for v in vs) if all(vs) else ""
            lines.append(f"| {place} | {r['name']} | {r['kind']} | {cells} | {100 * hworst[j]:.1f} | {against} |")
    return lines


def write_report(run):
    settings, state = load(run)
    lines = ["# Deck finder", ""]
    lines.append(
        f"{len(settings['legends'])} Legends, {len(state['islands'])} islands ({sum(1 for i in state['islands'] if i['kind'] == 'scratch')} from scratch), "
        f"{len(state['decks'])} decks played. Rounds of {settings['rounds']} units, {settings['children']} new decks an island a generation"
        + (f"; never proposed: {', '.join(settings['exclude'])}" if settings["exclude"] else "") + "."
    )
    for k, ep in enumerate(state["epochs"]):
        lines.append(f"- Epoch {k}: pilot `{ep['pilot']}`, a field of {sum(1 for d in ep['field'] if d['weight'] > 0)} decks" + (", closed" if ep["closed"] else f", {state['generation']} generations so far"))
    ep = state["epochs"][-1] if state["epochs"] else None
    gens = read_jsonl(os.path.join(run, "generations.jsonl")) if os.path.exists(os.path.join(run, "generations.jsonl")) else []
    if ep is not None and gens:
        last = {}
        for rec in gens:
            if rec["epoch"] == len(state["epochs"]) - 1:
                for iid, r in rec["islands"].items():
                    if r.get("best"):
                        last[iid] = r
        lines += ["", f"## Islands, epoch {len(state['epochs']) - 1}", "", "| Island | Field | Cells | Best | Score | New |", "|---|---|---:|---|---:|---|"]
        for iid, r in sorted(last.items(), key=lambda kv: -(kv[1].get("best_score") or 0)):
            d = state["decks"].get(r["best"], {})
            lines.append(f"| {iid} | {r['field']} | {r['cells']} | {r['best']} | {100 * (r['best_score'] or 0):.1f} | {'yes' if d.get('nearest', 1) < settings['new_overlap'] else 'no'} |")
    if ep is not None and ep.get("closed"):
        c = ep["closed"]
        lines += ["", "## Each Legend's best against its field deck (fresh units)", "", "| Legend | Best | Against the start | Confirmed |", "|---|---|---:|---|"]
        for legend, r in sorted(c["confirmed"].items(), key=lambda kv: -kv[1]["diff"]):
            lines.append(f"| {legend} | {r['deck']} ({100 * r['rate']:.1f}%) | {100 * r['diff']:+.1f} ({100 * r['se']:.1f}) | {'yes' if r['taken'] else 'no'} |")
            changes = card_changes(next((d["text"] for d in ep["field"] if d["id"] == r["start"]), state["decks"][r["deck"]]["text"]), state["decks"][r["deck"]]["text"])
            if r["taken"] and changes:
                lines.append(f"| | {'; '.join(changes)} | | |")
        lines += ["", "## Best new decks", ""]
        if c["new"]:
            lines += ["| Deck | Legend | Origin | Overlap with the nearest list |", "|---|---|---|---:|"]
            for h in c["new"]:
                d = state["decks"][h]
                lines.append(f"| {h} | {d['legend']} | {d['origin']} | {100 * d['nearest']:.0f}% |")
        else:
            lines.append("None measured to the last round yet.")
    check = os.path.join(run, f"epoch-{len(state['epochs']) - 1}", "check.json")
    if os.path.exists(check):
        with open(check, encoding="utf8") as f:
            lines += [""] + check_lines(json.load(f))
    with open(os.path.join(run, "report.md"), "w", encoding="utf8") as f:
        f.write("\n".join(lines) + "\n")


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = ap.add_subparsers(dest="command", required=True)

    def common(p):
        p.add_argument("--run", required=True)
        p.add_argument("--slots", type=int, default=256, help="games at once")
        p.add_argument("--threads", type=int, default=8)
        p.add_argument("--device", default="cpu")
        p.add_argument("--ram-pause-mb", type=int, default=0)
        p.add_argument("--dll", default=None)

    b = sub.add_parser("build", help="start a run, or go on with its epoch, to --generations")
    common(b)
    b.add_argument("--pilot", default=None, help="the first epoch's pilot: a checkpoint, or a Rust agent")
    b.add_argument("--generations", type=int, default=8, help="the epoch's generations to reach")
    # Settings, kept in run.json at the start.
    b.add_argument("--field", default="tournament", help="as rift.meta matrix's --decks")
    b.add_argument("--weights", default="observed", help="observed, uniform, or a JSON file of {deck id: share}")
    b.add_argument("--exclude", default="", help="cards never proposed: card ids and/or a ban update's date (rift/bans.py)")
    b.add_argument("--legends", default="field", help="field (the field's Legends), all, or Legend ids")
    b.add_argument("--scratch-legends", default="field", help="the Legends with scratch islands: field, all, none or ids")
    b.add_argument("--seed", type=int, default=7_000_000)
    b.add_argument("--meta-islands", type=int, default=1)
    b.add_argument("--scratch-islands", type=int, default=1)
    b.add_argument("--scratch-seeds", type=int, default=8, help="random decks a scratch island starts from")
    b.add_argument("--scratch-fresh", type=int, default=4, help="new random decks a scratch island gets each later epoch")
    b.add_argument("--children", type=int, default=6, help="new decks played an island a generation")
    b.add_argument("--oversample", type=int, default=4, help="decks made for each one played, once the surrogate is fitted")
    b.add_argument("--explore", type=float, default=1.0, help="the surrogate's spread added to its guess")
    b.add_argument("--crossover", type=float, default=0.3)
    b.add_argument("--changes", type=int, default=3, help="most changes a mutation makes")
    b.add_argument("--rounds", default="16,32,64", help="successive halving's units, cumulative")
    b.add_argument("--keep", type=float, default=0.5)
    b.add_argument("--deepen", type=int, default=2, help="an island's leaders measured deeper each generation")
    b.add_argument("--deep", type=int, default=128)
    b.add_argument("--migrate-every", type=int, default=3)
    b.add_argument("--nursery", type=int, default=4, help="the first epoch's generations scratch islands play their own field")
    b.add_argument("--graduate", type=int, default=6, help="a scratch island's decks that graduate to the field")
    b.add_argument("--new-overlap", type=float, default=0.5, help="new: no list of the Legend shares this much of the deck")
    b.add_argument("--confirm", type=int, default=500, help="fresh units a Legend's best is confirmed on")
    b.add_argument("--z", type=float, default=2.0)
    b.add_argument("--train-new", type=int, default=8, help="best new decks training deals")
    b.add_argument("--own-share", type=float, default=0.25, help="the field's weight on the finder's own decks after the first epoch")
    b.add_argument("--own-k", type=int, default=4)
    b.add_argument("--carry", type=int, default=6, help="an island's decks the next epoch begins from")
    b.add_argument("--surrogate-min", type=int, default=40)
    b.add_argument("--surrogate-members", type=int, default=8)
    b.add_argument("--surrogate-ridge", type=float, default=3.0)
    b.add_argument("--builder", default="", help="the first epoch's deck builder (a rift.builder checkpoint): it makes --builder-share of new decks")
    b.add_argument("--builder-share", type=float, default=0.5, help="the share of an island's new decks the builder makes")
    b.add_argument("--builder-temperature", type=float, default=0.8)
    b.add_argument("--builder-islands", choices=("meta", "all"), default="meta", help="the islands the builder proposes to")

    d = sub.add_parser("decks", help="close the epoch: confirm each Legend's best, write the decks training deals")
    common(d)
    n = sub.add_parser("next", help="close the epoch and start the next with a new pilot")
    common(n)
    n.add_argument("--pilot", default=None)
    n.add_argument("--builder", default="", help="the next epoch's deck builder (rift.builder_fit on this run); the last epoch's by default")
    c = sub.add_parser("check", help="the best decks, their starts, the field and new decks under several pilots")
    common(c)
    c.add_argument("--pilots", required=True, help="checkpoints, comma-separated")
    c.add_argument("--units", type=int, default=200)
    c.add_argument("--format", choices=("match", "game"), default="match")
    c.add_argument("--top", type=int, default=8)
    c.add_argument("--heldout", default="", help="decks the search never played (as rift.meta matrix's --decks): the found decks and their lists against them too")
    c.add_argument("--no-builder-decks", action="store_true", help="leave out the deck builder's own deck of each Legend")
    c.add_argument("--builder", default="", help="the deck builder whose decks the check plays; the last epoch's by default")
    r = sub.add_parser("report", help="write report.md from what the run has")
    r.add_argument("--run", required=True)
    args = ap.parse_args(argv)
    if args.command == "report":
        return write_report(args.run)
    from .env import load_rb_py

    rb = load_rb_py(args.dll)
    dict(build=command_build, decks=command_decks, next=command_next, check=command_check)[args.command](args, rb)


if __name__ == "__main__":
    main()
