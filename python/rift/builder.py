"""The learned deck builder: plan/PLAN.md C7, its first stage C7a ("Builder warm start").

A network that builds a whole registration for a Legend, one decision at a time:

    champion      one of the Legend's eligible champions; its copy goes into the main deck
    main deck     one copy at a time ("add a copy of card X"), until the 40 are full
    runes         how many of the 12 runes are the Legend's first domain
    battlefields  three, one at a time
    sideboard     one copy at a time, up to 10, then "stop"

Every step is "choose one of these candidates", scored by one pointer head. **Legality is
never decided here.** Each step's candidates and mask come from `rb_py.BuildSpace` (Rust,
`rb_sim::build_space`), whose masks are tested against `validate_spec`, and every finished
list goes through `rb_py.validate_deck_json` as well. A sampled list is legal by construction.

Why one copy per step: the action is always "one of these cards", the mask is one count per
card, the state is a multiset of copies (so "complete my deck", C10, starts from any partial
list), and a list's log-probability is a sum over steps, which is what PPO needs (C7b). A
list has many orders; the warm start shows each list in a fresh random order every epoch
(augmentation by step order), so the builder learns the list, not an order. Battlefields and
the sideboard are augmented the same way. The champion comes first because it is the
archetype (its signature cards, its plan); the runes follow the main deck because they serve
its costs; the battlefields and the sideboard come last, as the plan orders them.

The network (`DeckBuilderNet`):

    card vectors   the play network's card encoder (`net.CardEncoder`: name, stats, tags and
                   its effect transformer over the card's ability tree), loaded from a play
                   checkpoint and frozen, so the builder starts out knowing what cards do.
                   Without one, a fresh encoder taught the play network's side task (cost,
                   type and keywords from the effect) for a few hundred steps. A trainable
                   projection sits on top (and, with `--residual`, a vector per card).
    context        the Legend's card vector, a style target (average cost and unit, spell
                   and gear shares, each optional), a field summary (the Legends of the
                   field, weighted, through their card vectors; zero until C7b feeds one),
                   the phase, how full each part is, and the rune split once chosen
    deck so far    one token per card held (copies in the main deck and sideboard, the
                   chosen champion marked) and per battlefield: a set, so order-free
    transformer    over the context token and the deck tokens
    candidates     a pointer: each candidate has a key (a card at the count it already has,
                   through an MLP, so "a 1-of" is the card's own; a rune split with the main
                   deck's power-pip share of the first domain; "stop"), scored against one
                   query per phase from the context token's output. Keys are made only for the
                   cards a batch names, so a step costs little with ~300 candidates
    value          a scalar from the context's output: the baseline C7b's PPO update needs

`python -m rift.builder warmstart` teaches it the tournament lists (train split only),
`sample` writes DeckSpec JSON, `evaluate` measures it (`builder_eval.py`). `README.md`,
"Deck builder (C7a)", has the commands and how C7b plugs in.
"""
import argparse
import json
import math
import os
import random
import sys
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

from . import checkpoint as ckpt
from .env import load_rb_py
from .net import CardEncoder, NetConfig, transformer

ROOT = Path(__file__).resolve().parents[2]
MANIFEST = ROOT / "decks" / "pool" / "manifest.json"
FORMAT = "rift-builder/1"
DEFAULT_RUN = ROOT / "runs" / "builder" / "warm"
#: The trained play network whose card encoder the builder reads, when present.
PLAY_NETWORK = ROOT / "runs" / "cloud-results" / "network.pt"

CHAMPION, MAIN, RUNES, BATTLEFIELD, SIDE = range(5)
PHASES = ["champion", "main", "runes", "battlefield", "side"]
#: Candidate kinds: a card (champion, main, battlefield, sideboard), "stop" (sideboard), a rune split.
CARD, STOP, RUNE = 0, 1, 2
#: Deck token roles; 0 is padding.
ROLE_CARD, ROLE_CHAMPION, ROLE_BATTLEFIELD = 1, 2, 3
#: Copies embedded as 0, 1, 2, 3 and 4 or more (a Spiderling list).
MAX_COUNT = 4
#: Rune split values 0 to 12, and 13 for "not chosen yet". Sizes the embedding only.
RUNE_VALUES = 14
#: Features of a rune candidate (`State.cand_feat`).
RUNE_FEATURES = 3
#: The style target's dimensions, from the main deck: average energy cost / 5, unit, spell and gear shares.
STYLE = ["cost", "units", "spells", "gear"]
#: Feature scales for how full each part is. Only features: when a part is full is the masks' to say.
SCALE_MAIN, SCALE_SIDE, SCALE_BATTLEFIELDS = 40.0, 10.0, 3.0


def say(*args):
    print(*args, flush=True)


def pick_device(name="auto"):
    if name == "auto":
        return torch.device("cuda" if torch.cuda.is_available() else "cpu")
    return torch.device(name)


# ---------------------------------------------------------------------------
# Cards, Legends and their build spaces
# ---------------------------------------------------------------------------


class Cards:
    """The play network's card table (`rb_py.card_table()`), rows by card id, and each Legend's
    `rb_py.BuildSpace` with its candidates as table rows."""

    def __init__(self, rb):
        self.rb = rb
        self.schema = rb.obs_schema()
        self.table = rb.card_table()
        self.ids = list(self.table["ids"])
        self.names = list(self.table["names"])
        self.row = {card_id: i for i, card_id in enumerate(self.ids)}
        columns = {c: i for i, c in enumerate(self.table["stat_columns"])}
        stats = np.asarray(self.table["stats"])
        self.energy = stats[:, columns["energy"]].astype(np.float32)
        kinds = list(self.schema["card_types"])
        self.type = stats[:, columns["type"]].astype(np.int64)
        self.type_codes = {name: kinds.index(name) + 1 for name in ("unit", "spell", "gear")}
        #: Power pips of each domain a card's cost asks for, by domain key (`power_fury`, ...).
        self.pips = {c[len("power_"):]: stats[:, i].astype(np.float32) for c, i in columns.items() if c.startswith("power_") and c != "power_any"}
        self.legends = list(rb.BuildSpace.legends())
        self._spaces = {}

    def space(self, legend):
        if legend not in self._spaces:
            self._spaces[legend] = Space(self, self.rb.BuildSpace(legend))
        return self._spaces[legend]

    def name(self, card_id):
        row = self.row.get(card_id)
        return self.names[row] if row is not None else card_id

    def style_of(self, rows, counts):
        """A main deck's style: average energy / 5 and the unit, spell and gear shares."""
        counts = np.asarray(counts, dtype=np.float32)
        total = max(1.0, float(counts.sum()))
        rows = np.asarray(rows, dtype=np.int64)
        kind = self.type[rows]
        return np.array([
            float((self.energy[rows] * counts).sum() / total / 5.0),
            float(counts[kind == self.type_codes["unit"]].sum() / total),
            float(counts[kind == self.type_codes["spell"]].sum() / total),
            float(counts[kind == self.type_codes["gear"]].sum() / total),
        ], dtype=np.float32)


class Space:
    """One Legend's build steps: `rb_py.BuildSpace` plus its candidates as table rows."""

    def __init__(self, cards, rust):
        self.rust = rust
        self.legend = rust.legend
        self.legend_row = cards.row[rust.legend]
        self.domains = list(rust.domains)
        self.champions = list(rust.champions)
        self.main = list(rust.main)
        self.battlefields = list(rust.battlefields)
        self.champion_main = list(rust.champion_main)
        self.main_rows = np.array([cards.row[c] for c in self.main], dtype=np.int64)
        self.champion_rows = np.array([cards.row[c] for c in self.champions], dtype=np.int64)
        self.battlefield_rows = np.array([cards.row[c] for c in self.battlefields], dtype=np.int64)
        self.rune_options = list(rust.rune_options())
        self.index = {c: i for i, c in enumerate(self.main)}
        zero = np.zeros(len(self.main), dtype=np.float32)
        self.main_pips = [cards.pips[d][self.main_rows] if d in cards.pips else zero for d in self.domains]


# ---------------------------------------------------------------------------
# States: what the network reads at one step
# ---------------------------------------------------------------------------


@dataclass
class State:
    """One decision: the context, the deck so far as tokens, and the candidates with their mask.
    `target` is the chosen candidate (teacher forcing, or what a sample took)."""

    legend: int
    phase: int
    rune: int
    progress: np.ndarray
    style: np.ndarray
    style_present: np.ndarray
    field: object
    tok_rows: np.ndarray
    tok_main: np.ndarray
    tok_side: np.ndarray
    tok_role: np.ndarray
    cand_kind: np.ndarray
    cand_rows: np.ndarray
    cand_main: np.ndarray
    cand_side: np.ndarray
    cand_value: np.ndarray
    cand_mask: np.ndarray
    #: Rune candidates only: (split share, the main deck's pip share of the first domain, their difference).
    cand_feat: np.ndarray = None
    target: int = -1
    logp: float = 0.0


class Build:
    """A registration being built: the choices so far. Masks are always asked of Rust."""

    def __init__(self, space, style=None, style_present=None, field_vector=None):
        self.space = space
        n = len(space.main)
        self.champion = None
        self.main = np.zeros(n, dtype=np.int64)
        self.side = np.zeros(n, dtype=np.int64)
        self.order = []
        self.runes = None
        self.battlefields = []
        self.side_done = False
        self.style = np.zeros(len(STYLE), dtype=np.float32) if style is None else np.asarray(style, dtype=np.float32)
        self.style_present = np.zeros(len(STYLE), dtype=np.float32) if style_present is None else np.asarray(style_present, dtype=np.float32)
        self.field = field_vector
        self.steps = []

    # -- the choices -------------------------------------------------------

    def choose_champion(self, i):
        self.champion = i
        at = self.space.champion_main[i]
        self.main[at] += 1
        self.order.append(at)

    def add_main(self, i):
        if self.main[i] == 0:
            self.order.append(i)
        self.main[i] += 1

    def add_side(self, i):
        self.side[i] += 1

    # -- the masks, from Rust ----------------------------------------------

    def main_mask(self):
        return np.asarray(self.space.rust.main_mask(self.main.tolist(), self.side.tolist()), dtype=bool)

    def side_mask(self):
        return np.asarray(self.space.rust.side_mask(self.main.tolist(), self.side.tolist()), dtype=bool)

    def battlefield_mask(self):
        return np.asarray(self.space.rust.battlefield_mask(list(self.battlefields)), dtype=bool)

    # -- what the network reads --------------------------------------------

    def state(self, phase, mask=None):
        sp = self.space
        held = np.nonzero((self.main > 0) | (self.side > 0))[0]
        champion_at = sp.champion_main[self.champion] if self.champion is not None else -1
        tok_rows = np.concatenate([sp.main_rows[held], sp.battlefield_rows[self.battlefields]]) if len(self.battlefields) else sp.main_rows[held]
        n_cards = len(held)
        tok_main = np.zeros(len(tok_rows), dtype=np.int64)
        tok_side = np.zeros(len(tok_rows), dtype=np.int64)
        tok_role = np.full(len(tok_rows), ROLE_BATTLEFIELD, dtype=np.int64)
        tok_main[:n_cards] = self.main[held]
        tok_side[:n_cards] = self.side[held]
        tok_role[:n_cards] = np.where(held == champion_at, ROLE_CHAMPION, ROLE_CARD)
        if phase == CHAMPION:
            rows = sp.champion_rows
            kind = np.full(len(rows), CARD)
            cm = np.zeros(len(rows), dtype=np.int64)
            cs = cm
            value = cm
            mask = np.ones(len(rows), dtype=bool)
        elif phase == MAIN:
            rows, cm, cs = sp.main_rows, self.main, self.side
            kind = np.full(len(rows), CARD)
            value = np.zeros(len(rows), dtype=np.int64)
            mask = self.main_mask() if mask is None else mask
        elif phase == RUNES:
            value = np.array(sp.rune_options, dtype=np.int64)
            rows = np.zeros(len(value), dtype=np.int64)
            kind = np.full(len(value), RUNE)
            cm = cs = np.zeros(len(value), dtype=np.int64)
            mask = np.ones(len(value), dtype=bool)
            # What the main deck's costs ask of each domain, as a share: a feature, not a rule.
            demand = [float((self.main * pips).sum()) for pips in sp.main_pips]
            share = demand[0] / sum(demand) if len(demand) > 1 and sum(demand) > 0 else 0.5
            split = value / float(max(sp.rune_options))
            feat = np.stack([split, np.full(len(value), share), split - share], 1).astype(np.float32)
        elif phase == BATTLEFIELD:
            rows = sp.battlefield_rows
            kind = np.full(len(rows), CARD)
            cm = cs = value = np.zeros(len(rows), dtype=np.int64)
            mask = self.battlefield_mask() if mask is None else mask
        else:
            rows = np.concatenate([[0], sp.main_rows])
            kind = np.concatenate([[STOP], np.full(len(sp.main_rows), CARD)])
            cm = np.concatenate([[0], self.main])
            cs = np.concatenate([[0], self.side])
            value = np.zeros(len(rows), dtype=np.int64)
            side = self.side_mask() if mask is None else mask
            mask = np.concatenate([[True], side])
        if phase != RUNES:
            feat = None
        progress = np.array([self.main.sum() / SCALE_MAIN, self.side.sum() / SCALE_SIDE, len(self.battlefields) / SCALE_BATTLEFIELDS], dtype=np.float32)
        return State(
            legend=sp.legend_row, phase=phase, rune=RUNE_VALUES - 1 if self.runes is None else int(self.runes),
            progress=progress, style=self.style, style_present=self.style_present, field=self.field,
            tok_rows=tok_rows.astype(np.int64), tok_main=tok_main, tok_side=tok_side, tok_role=tok_role,
            cand_kind=np.asarray(kind, dtype=np.int64), cand_rows=np.asarray(rows, dtype=np.int64), cand_main=np.asarray(cm, dtype=np.int64).copy(),
            cand_side=np.asarray(cs, dtype=np.int64).copy(), cand_value=np.asarray(value, dtype=np.int64), cand_mask=np.asarray(mask, dtype=bool),
            cand_feat=feat,
        )

    def spec(self, name):
        """The finished registration as a DeckSpec dict, written by Rust."""
        sp = self.space
        text = sp.rust.spec_json(name, int(self.champion), self.main.tolist(), [int(i) for i in self.order], int(self.runes), [int(b) for b in self.battlefields], self.side.tolist())
        return json.loads(text)


# ---------------------------------------------------------------------------
# Real lists as targets, and teacher forcing
# ---------------------------------------------------------------------------


@dataclass
class Target:
    """A real list as the builder's choices."""

    id: str
    legend: str
    champion: int
    main: np.ndarray
    side: np.ndarray
    has_side: bool
    first_runes: int
    battlefields: list
    deck: dict = field(repr=False, default=None)

    @staticmethod
    def of(cards, deck, list_id="", has_side=None):
        space = cards.space(deck["legend"])
        champion, main, side = space.rust.counts_of(json.dumps(deck))
        battlefields = [space.battlefields.index(b) for b in deck["battlefields"]]
        first = int(deck["runes"].get(space.domains[0], 0))
        if first not in space.rune_options:
            raise ValueError(f"{list_id}: rune split {deck['runes']} is not one of the options")
        has = bool(sum(side) > 0) if has_side is None else bool(has_side)
        return Target(list_id, deck["legend"], champion, np.array(main, dtype=np.int64), np.array(side, dtype=np.int64), has, first, battlefields, deck)


def manifest(path=MANIFEST):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def targets(cards, split, path=MANIFEST):
    """A split of `decks/pool/manifest.json` as targets: `train`, `heldout`, `exam` or `archive`."""
    out = []
    for entry in manifest(path)[split]:
        out.append(Target.of(cards, entry["deck"], entry["id"], entry.get("hasSideboard")))
    return out


def copies_of(counts):
    return np.repeat(np.arange(len(counts)), counts)


def teacher_states(cards, target, rng, style_drop=1.0, bf_order=None, with_side=True):
    """The states of building `target` in a random order: the main deck's copies (after the
    champion's own) shuffled, the battlefields shuffled (or in `bf_order`), the sideboard's
    copies shuffled. Each state's `target` is the real choice. `style_drop`: the chance each
    style dimension is left out (1: no style; the warm start shows the list's own style half
    the time, so the builder learns to follow a style target)."""
    space = cards.space(target.legend)
    rest = target.main.copy()
    rest[space.champion_main[target.champion]] -= 1
    main_order = rng.permutation(copies_of(rest))
    use_side = with_side and target.has_side
    side_order = rng.permutation(copies_of(target.side)) if use_side else np.zeros(0, dtype=np.int64)
    main_masks, side_masks = space.rust.sequence_masks(int(target.champion), main_order.tolist(), side_order.tolist())
    present = (rng.random(len(STYLE)) >= style_drop).astype(np.float32)
    style = cards.style_of(space.main_rows, target.main) * present
    build = Build(space, style, present)
    states = []
    s = build.state(CHAMPION)
    s.target = int(target.champion)
    states.append(s)
    build.choose_champion(target.champion)
    for t, i in enumerate(main_order):
        s = build.state(MAIN, main_masks[t])
        s.target = int(i)
        states.append(s)
        build.add_main(int(i))
    s = build.state(RUNES)
    s.target = space.rune_options.index(target.first_runes)
    states.append(s)
    build.runes = target.first_runes
    order = list(bf_order) if bf_order is not None else list(rng.permutation(len(target.battlefields)))
    for k in order:
        s = build.state(BATTLEFIELD)
        s.target = int(target.battlefields[k])
        states.append(s)
        build.battlefields.append(int(target.battlefields[k]))
    if use_side:
        for t, i in enumerate(side_order):
            s = build.state(SIDE, side_masks[t])
            s.target = int(i) + 1
            states.append(s)
            build.add_side(int(i))
        s = build.state(SIDE, side_masks[-1])
        s.target = 0
        states.append(s)
    return states


# ---------------------------------------------------------------------------
# The network
# ---------------------------------------------------------------------------


@dataclass
class BuilderConfig:
    width: int = 128
    layers: int = 2
    heads: int = 4
    dropout: float = 0.1
    #: A trainable vector per card on top of the frozen card vectors. Off: the warm start's
    #: validation was no better with it (plan/STATUS.md, C7a), and it is 141k parameters to memorize with.
    card_residual: bool = False


class DeckBuilderNet(nn.Module):
    """See the module's first paragraphs. `card_vectors` (cards, W) are the frozen card encoder's."""

    def __init__(self, card_vectors, cfg=None):
        super().__init__()
        cfg = cfg or BuilderConfig()
        self.cfg = cfg
        d = cfg.width
        n, wc = card_vectors.shape
        self.register_buffer("card_vectors", card_vectors.float().clone(), persistent=False)
        self.card_proj = nn.Sequential(nn.LayerNorm(wc), nn.Linear(wc, d), nn.GELU(), nn.Linear(d, d))
        self.residual = nn.Embedding(n, d) if cfg.card_residual else None
        if self.residual is not None:
            nn.init.zeros_(self.residual.weight)
        self.count_main = nn.Embedding(MAX_COUNT + 1, d)
        self.count_side = nn.Embedding(MAX_COUNT + 1, d)
        self.role = nn.Embedding(4, d)
        self.phase = nn.Embedding(len(PHASES), d)
        self.cand_phase = nn.Embedding(len(PHASES), d)
        self.cand_kind = nn.Embedding(3, d)
        self.rune_value = nn.Embedding(RUNE_VALUES, d)
        self.rune_feat = nn.Sequential(nn.Linear(RUNE_FEATURES, d), nn.GELU(), nn.Linear(d, d))
        self.legend_proj = nn.Sequential(nn.LayerNorm(wc), nn.Linear(wc, d))
        self.style_proj = nn.Linear(2 * len(STYLE), d)
        self.field_proj = nn.Linear(wc, d)
        nn.init.zeros_(self.field_proj.weight)
        nn.init.zeros_(self.field_proj.bias)
        self.progress_proj = nn.Linear(3, d)
        self.body = transformer(d, cfg.layers, cfg.heads, 2, cfg.dropout)
        # A candidate card's key: the card at each count it may already have in the main deck,
        # through an MLP, so how many copies a card wants is the card's own (a 1-of, a 3-of).
        self.key_mlp = nn.Sequential(nn.LayerNorm(d), nn.Linear(d, 2 * d), nn.GELU(), nn.Linear(2 * d, d))
        self.key_norm = nn.LayerNorm(d)
        # One query per phase from the context token's output: a pointer over the candidates' keys.
        self.query = nn.Parameter(torch.randn(len(PHASES), d, d) / math.sqrt(d))
        self.query_bias = nn.Parameter(torch.zeros(len(PHASES), d))
        self.value = nn.Sequential(nn.LayerNorm(d), nn.Linear(d, d), nn.GELU(), nn.Linear(d, 1))
        self.scale = math.sqrt(d)
        for emb in (self.count_main, self.count_side, self.role, self.phase, self.cand_phase, self.cand_kind, self.rune_value):
            nn.init.normal_(emb.weight, std=0.02)

    def card_table(self):
        e = self.card_proj(self.card_vectors)
        if self.residual is not None:
            e = e + self.residual.weight
        return e

    def card_keys(self, cards, rows):
        """Keys of `rows` (U,) at every main-deck count: (U, MAX_COUNT + 1, d)."""
        x = cards[rows].unsqueeze(1) + self.count_main.weight.unsqueeze(0)
        return self.key_norm(x + self.key_mlp(x))

    def forward(self, b):
        """`b`: `collate`'s tensors. Returns (logits (B, C) with -inf off the mask, value (B))."""
        cards = self.card_table()
        count = lambda x: x.clamp(0, MAX_COUNT)
        ctx = (
            self.legend_proj(self.card_vectors[b["legend"]])
            + self.style_proj(torch.cat([b["style"] * b["style_present"], b["style_present"]], -1))
            + self.field_proj(b["field"])
            + self.phase(b["phase"])
            + self.progress_proj(b["progress"])
            + self.rune_value(b["rune"])
        )
        tokens = cards[b["tok_rows"]] + self.count_main(count(b["tok_main"])) + self.count_side(count(b["tok_side"])) + self.role(b["tok_role"])
        x = torch.cat([ctx.unsqueeze(1), tokens], 1)
        keep = torch.cat([torch.ones_like(b["tok_mask"][:, :1]), b["tok_mask"]], 1)
        h = self.body(x, src_key_padding_mask=~keep)[:, 0]
        # Keys only for the cards this batch names, each at every count.
        rows, inverse = torch.unique(b["cand_rows"], return_inverse=True)
        keys = self.card_keys(cards, rows)[inverse, count(b["cand_main"])] + self.count_side(count(b["cand_side"]))
        is_card = (b["cand_kind"] == CARD).unsqueeze(-1)
        is_rune = (b["cand_kind"] == RUNE).unsqueeze(-1)
        zero = keys.new_zeros(())
        keys = (
            torch.where(is_card, keys, zero)
            + torch.where(is_rune, self.rune_value(b["cand_value"].clamp(0, RUNE_VALUES - 1)) + self.rune_feat(b["cand_feat"]), zero)
            + self.cand_kind(b["cand_kind"])
            + self.cand_phase(b["phase"]).unsqueeze(1)
        )
        q = torch.einsum("bd,bde->be", h, self.query[b["phase"]]) + self.query_bias[b["phase"]]
        logits = torch.einsum("bcd,bd->bc", keys, q) / self.scale
        logits = logits.masked_fill(~b["cand_mask"], float("-inf"))
        return logits, self.value(h).squeeze(-1)


def collate(states, device, field_width):
    """Pad a list of `State`s into tensors on `device`."""
    n = len(states)
    t = max(1, max(len(s.tok_rows) for s in states))
    c = max(len(s.cand_kind) for s in states)
    out = {
        "legend": np.array([s.legend for s in states], dtype=np.int64),
        "phase": np.array([s.phase for s in states], dtype=np.int64),
        "rune": np.array([s.rune for s in states], dtype=np.int64),
        "progress": np.stack([s.progress for s in states]).astype(np.float32),
        "style": np.stack([s.style for s in states]).astype(np.float32),
        "style_present": np.stack([s.style_present for s in states]).astype(np.float32),
        "field": np.zeros((n, field_width), dtype=np.float32),
        "target": np.array([s.target for s in states], dtype=np.int64),
    }
    for name in ("tok_rows", "tok_main", "tok_side", "tok_role"):
        out[name] = np.zeros((n, t), dtype=np.int64)
    out["tok_mask"] = np.zeros((n, t), dtype=bool)
    for name in ("cand_kind", "cand_rows", "cand_main", "cand_side", "cand_value"):
        out[name] = np.zeros((n, c), dtype=np.int64)
    out["cand_mask"] = np.zeros((n, c), dtype=bool)
    out["cand_feat"] = np.zeros((n, c, RUNE_FEATURES), dtype=np.float32)
    for i, s in enumerate(states):
        k = len(s.tok_rows)
        out["tok_rows"][i, :k] = s.tok_rows
        out["tok_main"][i, :k] = s.tok_main
        out["tok_side"][i, :k] = s.tok_side
        out["tok_role"][i, :k] = s.tok_role
        out["tok_mask"][i, :k] = True
        k = len(s.cand_kind)
        out["cand_kind"][i, :k] = s.cand_kind
        out["cand_rows"][i, :k] = s.cand_rows
        out["cand_main"][i, :k] = s.cand_main
        out["cand_side"][i, :k] = s.cand_side
        out["cand_value"][i, :k] = s.cand_value
        out["cand_mask"][i, :k] = s.cand_mask
        if s.cand_feat is not None:
            out["cand_feat"][i, :k] = s.cand_feat
        if s.field is not None:
            out["field"][i] = s.field
    return {k: torch.from_numpy(v).to(device) for k, v in out.items()}


# ---------------------------------------------------------------------------
# The card encoder: the play network's, or a fresh one
# ---------------------------------------------------------------------------


def _net_config(saved_config):
    net = (saved_config or {}).get("net", {}) if isinstance(saved_config, dict) else {}
    cfg = NetConfig.preset(net.get("preset", "default"))
    for key, value in (net.get("overrides") or {}).items():
        if hasattr(cfg, key):
            setattr(cfg, key, value)
    return cfg


def encoder_from_play_network(cards, path):
    """The card encoder of a play checkpoint (a training checkpoint or an exported network),
    or None with the reason. Refused if it was trained on other cards or another effect
    vocabulary; the same cards with some rows fixed since is fine (`checkpoint.CARD_ROWS_CHANGED`)."""
    if path is None or not os.path.exists(path):
        return None, f"no play network at {path}"
    saved = ckpt.load_file(path)
    if "identity" not in saved or "net" not in saved:
        return None, f"{path} holds no network and identity"
    differences = ckpt.identity_differences(saved["identity"], ckpt.identity(cards.schema, cards.table))
    if differences and differences != [ckpt.CARD_ROWS_CHANGED]:
        return None, f"{path} was trained on other cards: {'; '.join(differences)}"
    cfg = _net_config(saved.get("config"))
    encoder = CardEncoder(cards.table, len(cards.schema["effect_vocab"]), cfg)
    weights = {k[len("cards."):]: v for k, v in saved["net"].items() if k.startswith("cards.") and not k.startswith("cards.side.")}
    encoder.load_state_dict(weights)
    note = " (some cards' rows changed since; read as they are now)" if differences else ""
    return encoder, f"card encoder of {path}{note}"


def fresh_encoder(cards, steps, device, seed=0):
    """A play network's card encoder, untrained but for the side task the play network starts
    with (plan B3): cost, power, type and keywords from the effect alone."""
    torch.manual_seed(seed)
    cfg = NetConfig()
    encoder = CardEncoder(cards.table, len(cards.schema["effect_vocab"]), cfg).to(device)
    if steps > 0:
        encoder.side = nn.Linear(cfg.effect_width, 13 + 6 + 7 + 20).to(device)
        opt = torch.optim.Adam(list(encoder.effect.parameters()) + list(encoder.side.parameters()), lr=1e-3)
        encoder.train()
        for _ in range(steps):
            loss, _ = encoder.side_task()
            opt.zero_grad()
            loss.backward()
            opt.step()
        del encoder.side
    return encoder.cpu(), f"a fresh card encoder, {steps} side-task steps"


def card_vectors(encoder, device):
    encoder = encoder.to(device)
    encoder.clear_cache()
    vectors = encoder.table_vectors().detach().float()
    return vectors


# ---------------------------------------------------------------------------
# The builder: network + cards, sampling and scoring
# ---------------------------------------------------------------------------


@dataclass
class Built:
    """One sampled registration: the DeckSpec, its log-probability, Rust's verdict, and the steps
    (states with what was chosen and its log-probability then), which a PPO update rescores."""

    spec: dict
    log_prob: float
    errors: list
    steps: list


class Builder:
    def __init__(self, cards, net, encoder, encoder_note, device):
        self.cards = cards
        self.net = net.to(device)
        self.encoder = encoder
        self.encoder_note = encoder_note
        self.device = device
        self.field_width = net.card_vectors.shape[1]

    # -- scoring -----------------------------------------------------------

    def step_log_probs(self, states, chunk=512):
        """Log-probability of each state's `target`, and each state's entropy, with gradients
        when training: the warm start's loss, and what a PPO update needs to rescore a build."""
        logps, entropies = [], []
        for start in range(0, len(states), chunk):
            chosen, entropy, _ = self._score(states[start:start + chunk])
            logps.append(chosen)
            entropies.append(entropy)
        return torch.cat(logps), torch.cat(entropies)

    def _score(self, states):
        """(log-probability of each target, entropy, mean log-probability over the legal candidates)."""
        b = collate(states, self.device, self.field_width)
        logits, _ = self.net(b)
        logp = torch.log_softmax(logits, -1)
        chosen = logp.gather(1, b["target"].clamp(min=0).unsqueeze(1)).squeeze(1)
        legal = logp.masked_fill(~b["cand_mask"], 0.0)
        entropy = -(logp.exp() * legal).sum(-1)
        mean_legal = legal.sum(-1) / b["cand_mask"].sum(-1).clamp(min=1)
        return chosen, entropy, mean_legal

    def value(self, states):
        """The value head on these states (C7b's baseline). Untrained by the warm start."""
        b = collate(states, self.device, self.field_width)
        return self.net(b)[1]

    def field_vector(self, shares):
        """A field summary: {legend id: share} as the share-weighted card vectors of those Legends."""
        if not shares:
            return None
        total = sum(shares.values())
        rows = torch.tensor([self.cards.row[k] for k in shares], device=self.device)
        weights = torch.tensor([v / total for v in shares.values()], device=self.device).unsqueeze(1)
        return (self.net.card_vectors[rows] * weights).sum(0).cpu().numpy()

    # -- sampling ----------------------------------------------------------

    @torch.no_grad()
    def sample(self, legend, n=1, temperature=1.0, seed=0, style=None, field=None, sideboard=True, name=None):
        """`n` registrations for `legend`, built step by step under Rust's masks and checked by
        `validate_deck_json`. `style`: {cost, units, spells, gear} targets, any subset (cost is
        the average energy). `field`: {legend id: share}. Repeatable under `seed`."""
        was = self.net.training
        self.net.eval()
        generator = torch.Generator().manual_seed(int(seed))
        space = self.cards.space(legend)
        style_values = np.zeros(len(STYLE), dtype=np.float32)
        style_present = np.zeros(len(STYLE), dtype=np.float32)
        for k, v in (style or {}).items():
            i = STYLE.index(k)
            style_values[i] = float(v) / 5.0 if k == "cost" else float(v)
            style_present[i] = 1.0
        field_vector = self.field_vector(field)
        builds = [Build(space, style_values, style_present, field_vector) for _ in range(n)]

        def step(phase, active, masks=None):
            states = [builds[i].state(phase, None if masks is None else masks[j]) for j, i in enumerate(active)]
            b = collate(states, self.device, self.field_width)
            logits, _ = self.net(b)
            logits = logits.float().cpu()
            logp = torch.log_softmax(logits / temperature, -1) if temperature > 0 else torch.log_softmax(logits, -1)
            if temperature > 0:
                chosen = torch.multinomial(logp.exp(), 1, generator=generator).squeeze(1)
            else:
                chosen = logits.argmax(-1)
            true_logp = torch.log_softmax(logits, -1)
            for j, i in enumerate(active):
                s = states[j]
                s.target = int(chosen[j])
                s.logp = float(true_logp[j, s.target])
                builds[i].steps.append(s)
            return chosen.tolist()

        everyone = list(range(n))
        for j, c in zip(everyone, step(CHAMPION, everyone)):
            builds[j].choose_champion(c)
        while True:
            masks = space.rust.masks([b.main.tolist() for b in builds], [b.side.tolist() for b in builds], False)
            active = [i for i in everyone if masks[i].any()]
            if not active:
                break
            for i, c in zip(active, step(MAIN, active, [masks[i] for i in active])):
                builds[i].add_main(c)
        for i, c in zip(everyone, step(RUNES, everyone)):
            builds[i].runes = space.rune_options[c]
        while True:
            active = [i for i in everyone if builds[i].battlefield_mask().any()]
            if not active:
                break
            for i, c in zip(active, step(BATTLEFIELD, active)):
                builds[i].battlefields.append(c)
        if sideboard:
            while True:
                active = [i for i in everyone if not builds[i].side_done]
                if not active:
                    break
                masks = space.rust.masks([builds[i].main.tolist() for i in active], [builds[i].side.tolist() for i in active], True)
                for j, (i, c) in enumerate(zip(active, step(SIDE, active, list(masks)))):
                    if c == 0:
                        builds[i].side_done = True
                    else:
                        builds[i].add_side(c - 1)
        out = []
        for k, b in enumerate(builds):
            label = name or f"Built {self.cards.name(legend)}"
            spec = b.spec(f"{label} #{k + 1}")
            errors = list(self.cards.rb.validate_deck_json(json.dumps(spec)))
            out.append(Built(spec, float(sum(s.logp for s in b.steps)), errors, b.steps))
        self.net.train(was)
        return out

    # -- saving ------------------------------------------------------------

    def save(self, path, extra=None):
        value = {
            "format": FORMAT,
            "identity": ckpt.identity(self.cards.schema, self.cards.table),
            "builder_config": asdict(self.net.cfg),
            "net": {k: v.detach().cpu() for k, v in self.net.state_dict().items()},
            "encoder_config": asdict(self.encoder.cfg),
            "encoder": {k: v.detach().cpu() for k, v in self.encoder.state_dict().items()},
            "encoder_note": self.encoder_note,
            "extra": extra or {},
        }
        ckpt.atomic_save(value, str(path))


def new_builder(rb, play_net=None, cfg=None, device="cpu", side_steps=300, seed=0, log=say):
    """A builder over `rb`'s cards: card encoder from `play_net` when it fits, else a fresh one."""
    cards = Cards(rb)
    encoder, note = encoder_from_play_network(cards, play_net) if play_net else (None, "no play network named")
    if encoder is None:
        log(f"card encoder: {note}; using a fresh one")
        encoder, note = fresh_encoder(cards, side_steps, device, seed)
    log(f"card encoder: {note}")
    torch.manual_seed(seed)
    net = DeckBuilderNet(card_vectors(encoder, device).cpu(), cfg)
    return Builder(cards, net, encoder.cpu(), note, device)


def load_builder(path, rb, device="cpu"):
    saved = ckpt.load_file(str(path))
    if saved.get("format") != FORMAT:
        raise SystemExit(f"{path} is not a deck builder ({saved.get('format')})")
    cards = Cards(rb)
    ckpt.check_identity(saved["identity"], ckpt.identity(cards.schema, cards.table), str(path))
    ecfg = NetConfig(**saved["encoder_config"])
    encoder = CardEncoder(cards.table, len(cards.schema["effect_vocab"]), ecfg)
    encoder.load_state_dict(saved["encoder"])
    net = DeckBuilderNet(card_vectors(encoder, device).cpu(), BuilderConfig(**saved["builder_config"]))
    net.load_state_dict(saved["net"])
    builder = Builder(cards, net, encoder.cpu(), saved.get("encoder_note", ""), device)
    builder.extra = saved.get("extra", {})
    return builder


# ---------------------------------------------------------------------------
# The warm start
# ---------------------------------------------------------------------------


@dataclass
class WarmConfig:
    #: Also the cosine schedule's length, so a refit stopped at the chosen epoch has had the fit's schedule.
    epochs: int = 80
    batch: int = 512
    lr: float = 1e-3
    weight_decay: float = 0.01
    #: The chance each style dimension is hidden while training: the rest show the list's own style.
    style_drop: float = 0.5
    #: Train lists set aside to choose the number of epochs, then trained on too (`refit`).
    valid_share: float = 0.12
    eval_every: int = 4
    #: Evaluations without improvement before stopping; 0 runs the whole schedule and keeps the best.
    #: The default is 0: the validation plateaus mid-way and improves again as the cosine anneals.
    patience: int = 0
    #: Orderings per validation list, the same ones every time.
    valid_orders: int = 4
    #: Label smoothing, spread over each step's legal candidates.
    smoothing: float = 0.0
    refit: bool = True
    seed: int = 1


def valid_split(train, share, seed, per_legend=2):
    """Train lists set aside for choosing the epoch count: whole lists, by a seeded draw, only
    from Legends that keep at least one list in training, and at most `per_legend` of one Legend.
    That is the held-out split's shape (one list each of 13 Legends, every one with a train list),
    so the validation asks what it asks: another list of a Legend the builder has seen, and not
    mostly Riven's, which has 22."""
    if share <= 0:
        return list(train), []
    rng = np.random.default_rng(seed)
    order = rng.permutation(len(train))
    k = max(1, int(round(share * len(train))))
    left, taken = {}, {}
    for t in train:
        left[t.legend] = left.get(t.legend, 0) + 1
    held = set()
    for i in order.tolist():
        if len(held) >= k:
            break
        legend = train[i].legend
        if left[legend] > 1 and taken.get(legend, 0) < per_legend:
            held.add(i)
            left[legend] -= 1
            taken[legend] = taken.get(legend, 0) + 1
    return [t for i, t in enumerate(train) if i not in held], [t for i, t in enumerate(train) if i in held]


def deck_nll(builder, lists, orders, seed):
    """Mean negative log-likelihood per list, in nats, of the champion, main deck, runes and
    battlefields (the sideboard apart), over fixed orderings: a validation number, not the
    estimate of a list's probability `builder_eval` makes."""
    if not lists:
        return {}
    rng = np.random.default_rng(seed)
    states, owners, phases = [], [], []
    for k, t in enumerate(lists):
        for _ in range(orders):
            for s in teacher_states(builder.cards, t, rng):
                states.append(s)
                owners.append(k)
                phases.append(s.phase)
    was = builder.net.training
    builder.net.eval()
    with torch.no_grad():
        logp, _ = builder.step_log_probs(states)
    builder.net.train(was)
    logp = logp.float().cpu().numpy()
    phases = np.array(phases)
    out = {}
    for name, keep in [("registration", phases != SIDE), ("side", phases == SIDE)] + [(PHASES[p], phases == p) for p in range(4)]:
        out[name] = float(-logp[keep].sum() / (len(lists) * orders))
    out["per_step"] = float(-logp[phases != SIDE].mean())
    return out


def train_epochs(builder, lists, cfg, epochs, valid=None, log=say, writer=None, label="train", stop_early=True):
    """Teacher forcing on `lists` in fresh random orders each epoch, for `epochs` epochs. The
    learning rate warms up, then follows a cosine over `cfg.epochs`, whatever `epochs` is: so a
    refit stopped at the epoch the validation chose has had the same schedule up to there.
    Returns (best epoch, history)."""
    net = builder.net
    opt = torch.optim.AdamW([p for p in net.parameters() if p.requires_grad], lr=cfg.lr, weight_decay=cfg.weight_decay)
    states_per_epoch = sum(int(t.main.sum()) + 1 + len(t.battlefields) + ((int(t.side.sum()) + 1) if t.has_side else 0) for t in lists)
    total_steps = max(2, max(epochs, cfg.epochs) * math.ceil(states_per_epoch / cfg.batch))
    sched = torch.optim.lr_scheduler.OneCycleLR(opt, max_lr=cfg.lr, total_steps=total_steps, pct_start=0.05, anneal_strategy="cos")
    rng = np.random.default_rng(cfg.seed)
    best, best_epoch, best_state, bad = float("inf"), 0, None, 0
    history = []
    step = 0
    started = time.time()
    for epoch in range(1, epochs + 1):
        net.train()
        states = [s for t in lists for s in teacher_states(builder.cards, t, rng, cfg.style_drop)]
        order = rng.permutation(len(states))
        losses = []
        for start in range(0, len(states), cfg.batch):
            batch = [states[i] for i in order[start:start + cfg.batch]]
            logp, _, mean_legal = builder._score(batch)
            # Label smoothing over the legal candidates: a list's flex slots are a choice among
            # several cards, and a held-out list of the same Legend makes other ones.
            loss = -((1 - cfg.smoothing) * logp + cfg.smoothing * mean_legal).mean()
            opt.zero_grad()
            loss.backward()
            nn.utils.clip_grad_norm_(net.parameters(), 1.0)
            opt.step()
            if step < total_steps - 1:
                sched.step()
            step += 1
            losses.append(float(loss.detach()))
        row = {"phase": label, "epoch": epoch, "loss": float(np.mean(losses)), "states": len(states), "seconds": round(time.time() - started, 1)}
        if valid is not None and (epoch % cfg.eval_every == 0 or epoch == epochs):
            v = deck_nll(builder, valid, cfg.valid_orders, cfg.seed + 7)
            row["valid"] = v
            if v["registration"] < best - 1e-3:
                best, best_epoch, bad = v["registration"], epoch, 0
                best_state = {k: t.detach().clone() for k, t in net.state_dict().items()}
            else:
                bad += 1
            log(f"{label} epoch {epoch}: loss {row['loss']:.3f} a step; validation {v['registration']:.1f} nats a list ({v['per_step']:.3f} a step), main {v['main']:.1f}, champion {v['champion']:.2f}, runes {v['runes']:.2f}, battlefields {v['battlefield']:.2f}, sideboard {v['side']:.1f}; {row['seconds']}s")
            if stop_early and cfg.patience and bad >= cfg.patience:
                history.append(row)
                if writer:
                    writer(row)
                break
        elif epoch % cfg.eval_every == 0:
            log(f"{label} epoch {epoch}: loss {row['loss']:.3f} a step; {row['seconds']}s")
        history.append(row)
        if writer:
            writer(row)
    if best_state is not None:
        net.load_state_dict(best_state)
    return (best_epoch or epochs), history


def warmstart(args):
    rb = load_rb_py(args.dll)
    device = pick_device(args.device)
    torch.manual_seed(args.seed)
    random.seed(args.seed)
    run = Path(args.run)
    run.mkdir(parents=True, exist_ok=True)
    log_path = run / "log.jsonl"
    log_file = open(log_path, "a", encoding="utf-8")

    def write(row):
        log_file.write(json.dumps(row) + "\n")
        log_file.flush()

    play = args.play_net if args.play_net else (str(PLAY_NETWORK) if PLAY_NETWORK.exists() else None)
    cfg = BuilderConfig(width=args.width, layers=args.layers, heads=args.heads, dropout=args.dropout, card_residual=args.residual)
    builder = new_builder(rb, play, cfg, device, side_steps=args.side_steps, seed=args.seed)
    cards = builder.cards
    train = targets(cards, "train")
    if args.limit:
        train = train[: args.limit]
    wcfg = WarmConfig(epochs=args.epochs, batch=args.batch, lr=args.lr, weight_decay=args.weight_decay, style_drop=args.style_drop, smoothing=args.smoothing, valid_share=args.valid_share, eval_every=args.eval_every, patience=args.patience, refit=not args.no_refit, seed=args.seed)
    fit, valid = valid_split(train, wcfg.valid_share, wcfg.seed)
    say(f"device {device}; {len(train)} train lists ({len(fit)} fitted, {len(valid)} for choosing the epochs); held-out and exam lists are never read here")
    say(f"network: {sum(p.numel() for p in builder.net.parameters()):,} trainable parameters, card vectors {tuple(builder.net.card_vectors.shape)}")
    write({"phase": "start", "device": str(device), "train": len(train), "fit": len(fit), "valid": [t.id for t in valid], "encoder": builder.encoder_note, "config": asdict(cfg), "warm": asdict(wcfg)})
    started = time.time()
    best_epoch, history = train_epochs(builder, fit, wcfg, wcfg.epochs, valid if valid else None, writer=write, label="fit")
    chosen = {"best_epoch": best_epoch, "valid": next((h["valid"] for h in history if h.get("epoch") == best_epoch and "valid" in h), None)}
    say(f"chosen: {best_epoch} epochs" + (f", validation {chosen['valid']['registration']:.1f} nats a list" if chosen["valid"] else ""))
    if wcfg.refit and valid:
        # The same network size and schedule, fresh weights, on every train list.
        torch.manual_seed(args.seed)
        builder.net = DeckBuilderNet(builder.net.card_vectors.cpu(), cfg).to(device)
        train_epochs(builder, train, wcfg, best_epoch, None, writer=write, label="refit", stop_early=False)
    train_nll = deck_nll(builder, train, 2, wcfg.seed + 11)
    minutes = (time.time() - started) / 60
    say(f"done in {minutes:.1f} minutes; train lists {train_nll['registration']:.1f} nats a list ({train_nll['per_step']:.3f} a step)")
    extra = {"warm": asdict(wcfg), "best_epoch": best_epoch, "valid": chosen["valid"], "train_nll": train_nll, "minutes": minutes, "train_ids": [t.id for t in train], "valid_ids": [t.id for t in valid], "play_net": play}
    builder.save(run / "builder.pt", extra)
    write({"phase": "done", **extra})
    log_file.close()
    say(f"saved {run / 'builder.pt'}")
    return builder


# ---------------------------------------------------------------------------
# Command line
# ---------------------------------------------------------------------------


def parse_style(text):
    out = {}
    for part in (text or "").split(","):
        if part.strip():
            k, v = part.split("=")
            if k.strip() not in STYLE:
                raise SystemExit(f"style keys: {', '.join(STYLE)}")
            out[k.strip()] = float(v)
    return out


def parse_field(text):
    """`riven=0.3,kennen=0.1` or a JSON file of {legend id: share}."""
    if not text:
        return None
    if os.path.exists(text):
        with open(text, encoding="utf-8") as f:
            return json.load(f)
    return {k.strip(): float(v) for k, v in (p.split("=") for p in text.split(",") if p.strip())}


def sample_command(args):
    rb = load_rb_py(args.dll)
    device = pick_device(args.device)
    builder = load_builder(args.checkpoint, rb, device)
    legends = builder.cards.legends if args.legend == "all" else args.legend.split(",")
    out_dir = Path(args.out)
    total, legal = 0, 0
    for legend in legends:
        if legend not in builder.cards.legends:
            raise SystemExit(f"no Legend {legend}: one of {', '.join(sorted(builder.cards.legends))}")
        built = builder.sample(legend, args.n, args.temperature, args.seed, parse_style(args.style), parse_field(args.field), not args.no_sideboard)
        folder = out_dir / legend
        folder.mkdir(parents=True, exist_ok=True)
        for k, b in enumerate(built):
            spec = dict(b.spec)
            spec["source"] = "python -m rift.builder sample"
            spec["builder"] = {"checkpoint": str(args.checkpoint), "seed": args.seed, "index": k, "temperature": args.temperature, "logProb": round(b.log_prob, 3), "errors": b.errors}
            path = folder / f"{legend}-s{args.seed}-{k + 1}.json"
            with open(path, "w", encoding="utf-8") as f:
                json.dump(spec, f, indent=2, ensure_ascii=False)
                f.write("\n")
            total += 1
            legal += not b.errors
            if args.show:
                say(describe(builder.cards, b.spec, b.log_prob))
        say(f"{legend}: {len(built)} decks in {folder}, {sum(not b.errors for b in built)} legal")
    say(f"{legal} of {total} legal")
    if legal != total:
        raise SystemExit(1)


def describe(cards, spec, log_prob=None):
    """A deck as text, cards by name and cost."""
    rows = []
    for card_id, n in spec["main"].items():
        row = cards.row[card_id]
        rows.append((int(cards.energy[row]), cards.names[row], n, card_id == spec["champion"]))
    rows.sort()
    lines = [f"{spec['name']} ({cards.name(spec['legend'])})" + (f", log p {log_prob:.1f}" if log_prob is not None else "")]
    lines.append(f"  champion {cards.name(spec['champion'])}; runes " + ", ".join(f"{d} {n}" for d, n in spec["runes"].items()) + "; battlefields " + ", ".join(cards.name(b) for b in spec["battlefields"]))
    lines.append("  " + "; ".join(f"{n} {name} ({cost})" + (" [champion]" if champ else "") for cost, name, n, champ in rows))
    if spec.get("sideboard"):
        lines.append("  sideboard: " + "; ".join(f"{n} {cards.name(c)}" for c, n in spec["sideboard"].items()))
    return "\n".join(lines)


def main(argv=None):
    parser = argparse.ArgumentParser(prog="python -m rift.builder", description="The learned deck builder (plan C7a).")
    parser.add_argument("--dll", default=None, help="rb_py.dll; or set RB_PY_DLL")
    parser.add_argument("--device", default="auto")
    sub = parser.add_subparsers(dest="command", required=True)

    w = sub.add_parser("warmstart", help="teach it the tournament lists (train split)")
    w.add_argument("--run", default=str(DEFAULT_RUN))
    w.add_argument("--play-net", default=None, help=f"a play checkpoint for the card encoder (default {PLAY_NETWORK} when it exists)")
    w.add_argument("--epochs", type=int, default=WarmConfig.epochs)
    w.add_argument("--batch", type=int, default=WarmConfig.batch)
    w.add_argument("--lr", type=float, default=WarmConfig.lr)
    w.add_argument("--weight-decay", type=float, default=WarmConfig.weight_decay)
    w.add_argument("--style-drop", type=float, default=WarmConfig.style_drop)
    w.add_argument("--smoothing", type=float, default=WarmConfig.smoothing)
    w.add_argument("--valid-share", type=float, default=WarmConfig.valid_share)
    w.add_argument("--eval-every", type=int, default=WarmConfig.eval_every)
    w.add_argument("--patience", type=int, default=WarmConfig.patience)
    w.add_argument("--no-refit", action="store_true")
    w.add_argument("--width", type=int, default=BuilderConfig.width)
    w.add_argument("--layers", type=int, default=BuilderConfig.layers)
    w.add_argument("--heads", type=int, default=BuilderConfig.heads)
    w.add_argument("--dropout", type=float, default=BuilderConfig.dropout)
    w.add_argument("--residual", action="store_true", help="a trainable vector per card on top of the card vectors")
    w.add_argument("--side-steps", type=int, default=300, help="side-task steps for a fresh card encoder")
    w.add_argument("--limit", type=int, default=0, help="only the first N train lists (a smoke test)")
    w.add_argument("--seed", type=int, default=1)

    s = sub.add_parser("sample", help="write sampled decks as DeckSpec JSON")
    s.add_argument("--checkpoint", default=str(DEFAULT_RUN / "builder.pt"))
    s.add_argument("--legend", required=True, help="a Legend id, several with commas, or all")
    s.add_argument("--n", type=int, default=10)
    s.add_argument("--temperature", type=float, default=1.0, help="0 takes the most likely choice at each step")
    s.add_argument("--seed", type=int, default=1)
    s.add_argument("--style", default="", help="e.g. cost=2.8,units=0.6")
    s.add_argument("--field", default="", help="e.g. the-exile=0.3,heart-of-the-tempest=0.1, or a JSON file")
    s.add_argument("--no-sideboard", action="store_true")
    s.add_argument("--out", default=str(DEFAULT_RUN / "samples"))
    s.add_argument("--show", action="store_true", help="print each deck")

    e = sub.add_parser("evaluate", help="legality, held-out likelihood, overlap and a play check")
    e.add_argument("--checkpoint", default=str(DEFAULT_RUN / "builder.pt"))
    e.add_argument("--samples", type=int, default=32, help="decks sampled per Legend")
    e.add_argument("--orders", type=int, default=12, help="orderings per list for the likelihood")
    e.add_argument("--random", type=int, default=4, help="random legal decks per held-out list")
    e.add_argument("--games", type=int, default=8, help="games per built deck in the play check; 0 skips it")
    e.add_argument("--play-legends", type=int, default=8)
    e.add_argument("--agent", default="greedy")
    e.add_argument("--seed", type=int, default=1)
    e.add_argument("--cold", type=float, default=0.7, help="overlap again at this temperature; 0 skips it")
    e.add_argument("--out", default=None, help="eval.json and eval.md here (default: beside the checkpoint)")

    args = parser.parse_args(argv)
    if args.command == "warmstart":
        warmstart(args)
    elif args.command == "sample":
        sample_command(args)
    else:
        from .builder_eval import evaluate_command

        evaluate_command(args)


if __name__ == "__main__":
    main()
