"""The deck-conditioned play network: plan/PLAN.md B3.

    tokens per table   a linear read of each table's columns, plus the card vector
                       of every column that names a card
    card vector        name embedding (sometimes dropped) + printed stats + effect
                       encoding: a small transformer over the card's flattened
                       ability tree, cached per card once it is not training
    transformer        pre-LayerNorm, over everything but the action tokens
    policy             each action token attends to the board and gets a score
    the other six      value, opponent's next action, hidden cards, opponent's
                       decklist, match value, opponent's battlefield

Decisions around a game (plan B8) are read the same way: the match, sideboard and seen tables
are ordinary tables here, and a battlefield or a sideboard swap is an action token.

No head reads an input a seat could not see: the arrays carry none (port/OBS.md,
riftbound-rs/crates/rb-sim/tests/obs_hidden.rs).
"""
import math
from dataclasses import asdict, dataclass

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

ID_BITS = 12
ID_MASK = (1 << ID_BITS) - 1
DEPTHS = 8
#: Copies a decklist guess can name: 0, 1, 2, 3, and 4 or more (a Spiderling list).
COPY_CLASSES = 5

#: Columns read as categories rather than numbers, with how many values they take.
#: Anything naming a list in the schema is sized from it below.
CATEGORIES = {
    "zone": "zones",
    "verb": "verbs",
    "kind": "events",
    "phase": "phases",
    "pending_kind": "prompts",
    "zone_from": "zones",
    "zone_to": "zones",
}
SMALL_CATEGORIES = {"dest_kind": 3, "perform": 3, "designation": 3, "controller": 3, "owner": 3, "contested_by": 3, "showdown": 3, "attacker": 3, "player": 3, "pay_optional": 3, "pay_legend": 3, "optional_answered": 3, "played_from": 8, "game_number": 4, "g1_first": 3, "g1_winner": 3, "g2_first": 3, "g2_winner": 3}
#: The match token's columns that name a card without ending in `_idx`, and its bit masks.
CARD_COLUMNS = {"my_bf0", "my_bf1", "my_bf2", "opp_bf0", "opp_bf1", "opp_bf2"}
BIT_COLUMNS = {"my_bf_legal": 3, "opp_bf_legal": 3}
#: Where a sideboard's "done" starts, in logit: at about e^3 against one logit per card it can
#: bring in, so about two times in three with 10 cards. A network that has never sideboarded
#: offered 10 options and "done" would otherwise take random cards in for random cards out,
#: and play games 2 and 3 with a broken list until it learned otherwise. It is a parameter: the
#: network can learn away from it.
SIDE_DONE_BIAS = 3.0
#: The action verbs of the decisions between games (port/OBS.md, "Between games"); `rb-sim/src/obs/matched.rs`
#: writes them. A decision's options are all of these or none of them.
MATCH_VERBS = ("presentBattlefield", "orderFirst", "orderSecond", "sideSwap", "sideDone")


def cap_match_logits(logits, is_match, cap, legal):
    """`cap * tanh((logits - mean) / cap)` where `is_match`, `mean` the mean of the decision's `legal` options'
    logits; the logits as they are elsewhere (`NetConfig.match_logit_cap`). Centred, because a softmax does not
    change when every option's score moves by the same amount, and the cap should not either: uncentred, a decision
    whose scores all sit far past the cap on one side, as the trained network's battlefield decisions do, came out
    exactly uniform, its gradient zero."""
    scores = logits.float()
    legal = legal & is_match
    mean = torch.where(legal, scores, 0.0).sum(-1, keepdim=True) / legal.sum(-1, keepdim=True).clamp(min=1)
    capped = cap * torch.tanh((scores - mean) / cap)
    return torch.where(is_match, capped.to(logits.dtype), logits)


def match_log_ratio_bound(cap, options):
    """The most a decision of `options` options whose scores all lie in (-cap, cap) can move one option's
    log-probability, between any two networks: from -log(1 + (n - 1) e^(2 cap)), it alone at -cap and the rest at
    cap, to -log(1 + (n - 1) e^(-2 cap)). Exactly 2 x cap with two options, under 2 x cap + log(n - 1) with more."""
    rest = options - 1
    return math.log1p(rest * math.exp(2 * cap)) - math.log1p(rest * math.exp(-2 * cap))


@dataclass
class NetConfig:
    width: int = 256
    layers: int = 6
    heads: int = 8
    ff_mult: int = 4
    dropout: float = 0.0
    effect_width: int = 128
    effect_layers: int = 2
    effect_heads: int = 4
    policy_heads: int = 4
    #: Chance, per card and batch, of hiding its name embedding while training.
    name_dropout: float = 0.15
    #: Read the position each legal move leads to (rift/after.py). The environment has to
    #: fill those tables: `VecEnv(after=True)`, or shards logged with `after`.
    after_state: bool = False
    #: A soft cap on the match decisions' scores (battlefield, turn order, sideboard steps; `MATCH_VERBS`):
    #: `cap * tanh((score - mean) / cap)`, `mean` over the decision's options (`cap_match_logits`), the last step
    #: before the mask, `side_done_bias` included. Their scores come from a between-games observation far from the
    #: positions the shared trunk trains on, and game-move training drags them by hundreds of logits an update
    #: (plan/STATUS.md, B8). With the cap no option's score leaves (-cap, cap) of the decision's mean, so no update
    #: moves a match decision's log-probability by more than about 2 x cap plus the log of its number of options
    #: (`match_log_ratio_bound`). Game decisions are untouched, and it adds no weight: a checkpoint without it loads
    #: as it is. None, the default, is the network as it was.
    match_logit_cap: float | None = None
    #: A policy head of the match decisions' own (`RiftNet.match_policy`), the shared head's shape: it reads the same
    #: inputs, but only match rows train it, and it starts as a new network's head, its scores near 0. The drag on
    #: the match rows' scores is the trunk's inputs moving under the shared head, which game training has made steep
    #: (plan/STATUS.md, B8): a head with a gentle slope and its own Adam steps moves far less with them. A checkpoint
    #: without it loads with the head fresh (`checkpoint.NEVER_RAN`). False, the default, is the network as it was.
    match_head: bool = False

    @staticmethod
    def preset(name):
        """`default` is 9.7M parameters, the top of the plan's 5-10M. `small` is 1.9M,
        for this PC's 4 GB GPU while debugging. `large` is 15M, past the plan's range,
        for a bigger GPU."""
        if name == "default":
            return NetConfig()
        if name == "large":
            return NetConfig(width=320, layers=6, heads=8, effect_width=160, effect_layers=3)
        if name == "small":
            return NetConfig(width=128, layers=3, heads=4, effect_width=64, effect_layers=1, effect_heads=2, policy_heads=2)
        raise ValueError(f"no preset {name}")


def symlog(x):
    return torch.sign(x) * torch.log1p(torch.abs(x))


def transformer(width, layers, heads, ff_mult, dropout):
    layer = nn.TransformerEncoderLayer(width, heads, width * ff_mult, dropout=dropout, activation="gelu", batch_first=True, norm_first=True)
    return nn.TransformerEncoder(layer, layers, norm=nn.LayerNorm(width), enable_nested_tensor=False)


class EffectEncoder(nn.Module):
    """Reads a flattened ability tree: packed tokens to one vector."""

    def __init__(self, vocab, cfg, max_len):
        super().__init__()
        w = cfg.effect_width
        self.token = nn.Embedding(vocab, w, padding_idx=0)
        self.depth = nn.Embedding(DEPTHS, w)
        self.position = nn.Embedding(max_len, w)
        self.cls = nn.Parameter(torch.zeros(w))
        self.body = transformer(w, cfg.effect_layers, cfg.effect_heads, 2, cfg.dropout)
        self.out = nn.Linear(2 * w, w)
        nn.init.normal_(self.cls, std=0.02)

    def forward(self, packed):
        # packed (N, L) int. A row of all padding reads as a vector of zeros, and only
        # rows and tokens in use go through the transformer: most cards have few tokens,
        # and runes and tokens have none. Those two sizes are the only waits for the GPU here:
        # the rows are taken by index, not by mask, which would wait again each time.
        present = (packed & ID_MASK).ne(0).any(1).nonzero().squeeze(1)
        if not len(present):
            return self.cls.new_zeros(packed.shape[0], self.cls.shape[0]) + self.cls.sum() * 0.0
        rows = packed[present]
        held = (rows & ID_MASK).ne(0).any(0)
        # The last column any row uses, plus one.
        used = int((held * torch.arange(1, held.shape[0] + 1, device=held.device)).max())
        rows = rows[:, :used]
        ids = rows & ID_MASK
        depth = rows >> ID_BITS
        mask = ids != 0
        at = torch.arange(used, device=packed.device)
        x = self.token(ids) + self.depth(depth) + self.position(at)
        x = torch.cat([self.cls.expand(x.shape[0], 1, -1), x], 1)
        keep = torch.cat([torch.ones(x.shape[0], 1, dtype=torch.bool, device=x.device), mask], 1)
        y = self.body(x, src_key_padding_mask=~keep)
        counts = mask.sum(1, keepdim=True).clamp(min=1)
        mean = (y[:, 1:] * mask.unsqueeze(-1)).sum(1) / counts
        vector = self.out(torch.cat([y[:, 0], mean], 1))
        out = vector.new_zeros(packed.shape[0], vector.shape[1])
        out[present] = vector
        return out


class CardEncoder(nn.Module):
    """A vector per card of the static table: name + stats + effect. Computed once
    per card and cached outside training (plan B3)."""

    def __init__(self, table, vocab_size, cfg):
        super().__init__()
        self.cfg = cfg
        stats = torch.from_numpy(table["stats"].copy()).long()
        columns = {name: i for i, name in enumerate(table["stat_columns"])}
        self.register_buffer("effects", torch.from_numpy(table["effects"].copy()).long(), persistent=False)
        self.register_buffer("stats", self._stat_features(stats, columns), persistent=False)
        self.register_buffer("types", stats[:, columns["type"]], persistent=False)
        self.register_buffer("energy", stats[:, columns["energy"]], persistent=False)
        self.register_buffer("power", stats[:, columns["power"]], persistent=False)
        self.register_buffer("keywords", self._bits(stats[:, columns["keyword_lo"]], stats[:, columns["keyword_hi"]]), persistent=False)
        self.register_buffer("tags", torch.from_numpy(table["tags"].copy()).long(), persistent=False)
        n = stats.shape[0]
        self.n_cards = n
        self.name = nn.Embedding(n, cfg.width)
        self.tag = nn.Embedding(int(self.tags.max().item()) + 1, cfg.width, padding_idx=0)
        self.unknown_name = nn.Parameter(torch.zeros(cfg.width))
        self.stat_proj = nn.Linear(self.stats.shape[1], cfg.width)
        self.effect = EffectEncoder(vocab_size, cfg, table["effects"].shape[1])
        self.effect_proj = nn.Linear(cfg.effect_width, cfg.width)
        self.norm = nn.LayerNorm(cfg.width)
        nn.init.normal_(self.name.weight, std=0.02)
        nn.init.normal_(self.unknown_name, std=0.02)
        self._cache = None
        self._batch = None
        self._hidden_names = None
        # Every card's vector and its stand-in the passes read, while a PPO minibatch holds them (`hold`).
        self._held = None

    @staticmethod
    def _bits(lo, hi):
        mask = (lo & 0xffff) | ((hi & 0xffff) << 16)
        return ((mask.unsqueeze(-1) >> torch.arange(20, device=mask.device)) & 1).float()

    def _stat_features(self, stats, columns):
        numeric = [c for c in ["energy", "power", "any_power", "power_fury", "power_calm", "power_mind", "power_body", "power_chaos", "power_order", "might", "assault", "shield", "deflect", "hunt", "disarm", "attach_might", "n_abilities", "effect_len"] if c in columns]
        parts = [symlog(stats[:, [columns[c] for c in numeric]].float()) / 2]
        parts.append(F.one_hot(stats[:, columns["type"]].clamp(0, 6), 7).float())
        domains = (stats[:, columns["domain_mask"]].unsqueeze(-1) >> torch.arange(6)) & 1
        parts.append(domains.float())
        parts.append(stats[:, [columns["champion"], columns["signature"], columns["token"]]].float())
        parts.append(self._bits(stats[:, columns["keyword_lo"]], stats[:, columns["keyword_hi"]]))
        return torch.cat(parts, 1)

    def encode(self, rows):
        names = self.name(rows)
        if self._hidden_names is not None:
            names = torch.where(self._hidden_names[rows].unsqueeze(-1), self.unknown_name.expand_as(names), names)
        elif self.training and self.cfg.name_dropout > 0:
            hide = torch.rand(rows.shape[0], device=rows.device) < self.cfg.name_dropout
            names = torch.where(hide.unsqueeze(-1), self.unknown_name.expand_as(names), names)
        tags = self.tag(self.tags[rows]).sum(-2)
        return self.norm(names + tags + self.stat_proj(self.stats[rows]) + self.effect_proj(self.effect(self.effects[rows])))

    def hide_names(self, hidden):
        """Hide these cards' names, playing and training alike, until told otherwise:
        `hidden` is a bool per card of the table, or None to go back to drawing them per
        batch while training. A PPO update has to score moves with the network that
        played them or its policy ratio is noise, so a trainer draws one set per rollout
        window and keeps it through that window's update."""
        self._hidden_names = hidden
        self._cache = None

    def clear_cache(self):
        self._cache = None

    def begin_batch(self, rows):
        """While training, encode each card of `rows` once, for every table of one forward
        pass to read. Without this a pass runs the effect encoder once per card column."""
        unique = torch.unique(rows)
        position = torch.zeros(self.n_cards, dtype=torch.long, device=rows.device)
        position[unique] = torch.arange(unique.shape[0], device=rows.device)
        self._batch = (position, self.encode(unique))

    def end_batch(self):
        self._batch = None

    def hold(self):
        """While training, encode every card once for all the forward passes until `release`, and read them from
        there: a PPO minibatch's passes (`ppo.update`) between two optimizer steps, whose weights do not change, so each
        pass would encode the same cards to the same vectors, nearly every card in each. The passes' gradients reach
        the held vectors, and `release` sends their sum back through the encoder once: the sum of the gradients of
        every pass, as encoding them pass by pass gives, up to float rounding. Only with the names fixed
        (`hide_names`): drawn per pass, the passes' cards differ. Returns whether it holds them."""
        self._held = None
        if not self.training or (self._hidden_names is None and self.cfg.name_dropout > 0):
            return False
        vectors = self.encode(torch.arange(self.n_cards, device=self.effects.device))
        self._held = (vectors, vectors.detach().requires_grad_(True))
        return True

    def release(self, backward=True):
        """Stop reading held vectors (`hold`), sending back through the encoder the gradient the passes left on them."""
        held, self._held = self._held, None
        if held is not None and backward and held[1].grad is not None:
            held[0].backward(held[1].grad)

    def holding(self):
        """The vectors the passes read while `hold` holds them, else None."""
        return None if self._held is None else self._held[1]

    @torch.no_grad()
    def table_vectors(self):
        """Every card's vector, kept until `clear_cache`. Used while not training, and by
        the heads that score the whole table: a trainer refreshes it now and then."""
        if self._cache is None or self._cache.device != self.effects.device:
            was_training = self.training
            self.eval()
            vectors = []
            all_rows = torch.arange(self.n_cards, device=self.effects.device)
            for start in range(0, self.n_cards, 256):
                vectors.append(self.encode(all_rows[start:start + 256]))
            self._cache = torch.cat(vectors).detach()
            self.train(was_training)
        return self._cache

    def forward(self, rows):
        """Vectors for `rows`, any shape."""
        if not self.training:
            return self.table_vectors()[rows]
        if self._batch is not None:
            position, vectors = self._batch
            return vectors[rows if position is None else position[rows]]
        unique, inverse = torch.unique(rows, return_inverse=True)
        return self.encode(unique)[inverse]

    def side_task(self, rows=None, max_rows=128):
        """The head start plan B3 asks for: predict a card's cost, keywords and type
        from its effect alone. Returns (loss, {name: loss}). Cards with no abilities
        say nothing, so only those with effect tokens are asked."""
        with_text = (self.effects != 0).any(1).nonzero().squeeze(1)
        if rows is None:
            rows = with_text[torch.randperm(with_text.shape[0], device=with_text.device)[:max_rows]]
        z = self.effect(self.effects[rows])
        if not hasattr(self, "side"):
            raise RuntimeError("build the network with RiftNet, which adds the side task's head")
        out = self.side(z)
        cost_logits, power_logits, type_logits, kw_logits = torch.split(out, [13, 6, 7, 20], 1)
        losses = {
            "energy": F.cross_entropy(cost_logits, self.energy[rows].clamp(0, 12)),
            "power": F.cross_entropy(power_logits, self.power[rows].clamp(0, 5)),
            "type": F.cross_entropy(type_logits, self.types[rows].clamp(0, 6)),
            "keywords": F.binary_cross_entropy_with_logits(kw_logits, self.keywords[rows]),
        }
        return sum(losses.values()), losses


class TableReader(nn.Module):
    """One table's columns to one token per row. Each kind of column is told apart by
    its name, so a column added to the schema is read without a change here."""

    def __init__(self, schema, name, cfg):
        super().__init__()
        columns = schema["tables"][name]["columns"]
        self.cards, self.keyword_pairs, self.numeric = [], [], []
        self.category_columns = []
        self.categories = nn.ModuleList()
        self.bit_columns = []
        lo = {c: i for i, c in enumerate(columns)}
        for i, c in enumerate(columns):
            if c.endswith("_idx") or c in CARD_COLUMNS:
                self.cards.append(i)
            elif c in BIT_COLUMNS:
                self.bit_columns.append((i, BIT_COLUMNS[c]))
            elif c.endswith("_ref"):
                self.numeric.append(("present", i))
            elif c == "keyword_lo":
                self.keyword_pairs.append((i, lo["keyword_hi"]))
            elif c == "keyword_hi":
                continue
            elif c in CATEGORIES or c in SMALL_CATEGORIES:
                size = len(schema[CATEGORIES[c]]) if c in CATEGORIES else SMALL_CATEGORIES[c]
                self.category_columns.append(i)
                self.categories.append(nn.Embedding(size + 1, cfg.width))
            else:
                self.numeric.append(("value", i))
        n_numeric = len(self.numeric) + 20 * len(self.keyword_pairs) + sum(bits for _, bits in self.bit_columns)
        self.value_columns = [i for kind, i in self.numeric if kind == "value"]
        self.present_columns = [i for kind, i in self.numeric if kind == "present"]
        # The same columns as tensors on the network's device: indexing a GPU tensor with a
        # list copies the list over and waits for the copy, three times a table per pass.
        self.register_buffer("value_index", torch.tensor(self.value_columns, dtype=torch.long), persistent=False)
        self.register_buffer("present_index", torch.tensor(self.present_columns, dtype=torch.long), persistent=False)
        self.register_buffer("card_index", torch.tensor(self.cards, dtype=torch.long), persistent=False)
        self.numeric_proj = nn.Linear(n_numeric, cfg.width) if n_numeric else None
        self.card_proj = nn.ModuleList(nn.Linear(cfg.width, cfg.width) for _ in self.cards)
        self.type_token = nn.Parameter(torch.zeros(cfg.width))
        nn.init.normal_(self.type_token, std=0.02)

    def forward(self, x, card_encoder):
        # x (B, N, C) int. Returns (B, N, W).
        token = self.type_token.expand(*x.shape[:2], -1)
        if self.numeric_proj is not None:
            parts = []
            if self.value_columns:
                parts.append(symlog(x[..., self.value_index].float()))
            if self.present_columns:
                parts.append((x[..., self.present_index] >= 0).float())
            for lo, hi in self.keyword_pairs:
                mask = (x[..., lo].long() & 0xffff) | ((x[..., hi].long() & 0xffff) << 16)
                parts.append(((mask.unsqueeze(-1) >> torch.arange(20, device=x.device)) & 1).float())
            for c, bits in self.bit_columns:
                parts.append(((x[..., c].long().unsqueeze(-1) >> torch.arange(bits, device=x.device)) & 1).float())
            token = token + self.numeric_proj(torch.cat(parts, -1))
        for c, embedding in zip(self.category_columns, self.categories):
            token = token + embedding(x[..., c].long().clamp(0, embedding.num_embeddings - 1))
        for c, proj in zip(self.cards, self.card_proj):
            token = token + proj(card_encoder(x[..., c].long().clamp(min=0)))
        return token


class ScaledAttention(nn.Module):
    """One head count's worth of attention from queries to a key padding masked memory."""

    def __init__(self, width, heads, dropout):
        super().__init__()
        self.norm_q = nn.LayerNorm(width)
        self.norm_m = nn.LayerNorm(width)
        self.attention = nn.MultiheadAttention(width, heads, dropout=dropout, batch_first=True)
        self.ff = nn.Sequential(nn.LayerNorm(width), nn.Linear(width, width * 2), nn.GELU(), nn.Linear(width * 2, width))

    def forward(self, query, memory, key_padding_mask):
        attended, _ = self.attention(self.norm_q(query), self.norm_m(memory), self.norm_m(memory), key_padding_mask=key_padding_mask, need_weights=False)
        query = query + attended
        return query + self.ff(query)


class RiftNet(nn.Module):
    """See the module's first paragraph. `heads="policy_value"` in `forward` computes
    only what choosing a move needs; `heads="all"` adds the auxiliary heads."""

    #: In transformer order, with `action` handled apart.
    BOARD_TABLES = ["game", "player", "opp_legend", "legend", "champion", "battlefield", "card", "hidden", "ability", "gained", "deck", "event", "match", "sideboard", "seen"]

    def __init__(self, schema, table, cfg=None):
        super().__init__()
        cfg = cfg or NetConfig()
        cap = cfg.match_logit_cap
        if cap is not None and (isinstance(cap, bool) or not isinstance(cap, (int, float)) or not cap > 0):
            raise ValueError(f"net match_logit_cap is null or a number above 0, not {cap!r}")
        self.cfg = cfg
        self.schema = schema
        w = cfg.width
        self.cards = CardEncoder(table, len(schema["effect_vocab"]), cfg)
        self.cards.side = nn.Linear(cfg.effect_width, 13 + 6 + 7 + 20)
        self.readers = nn.ModuleDict({t: TableReader(schema, t, cfg) for t in self.BOARD_TABLES})
        self.action_reader = TableReader(schema, "action", cfg)
        self.effect_proj = nn.Linear(cfg.effect_width, w)
        self.cls = nn.Parameter(torch.zeros(w))
        nn.init.normal_(self.cls, std=0.02)
        self.archetype = ScaledAttention(w, cfg.policy_heads, cfg.dropout)
        self.body = transformer(w, cfg.layers, cfg.heads, cfg.ff_mult, cfg.dropout)
        # Pointer columns of the action token: the transformer's output of what they name.
        columns = schema["tables"]["action"]["columns"]
        self.action_refs = [columns.index(c) for c in ["source_ref", "target_ref0", "target_ref1", "target_ref2", "target_ref3", "cost_ref0", "show_off_ref"]]
        self.ref_proj = nn.ModuleList(nn.Linear(w, w) for _ in self.action_refs)
        self.dest_slot = columns.index("dest_slot")
        self.dest_proj = nn.Linear(w, w)
        self.action_board = ScaledAttention(w, cfg.policy_heads, cfg.dropout)
        policy_in = w * 3 if cfg.after_state else w * 2
        self.policy = nn.Sequential(nn.LayerNorm(policy_in), nn.Linear(policy_in, w), nn.GELU(), nn.Linear(w, 1))
        self.verb_column = columns.index("verb")
        self.verb_done = schema["verbs"].index("sideDone")
        self.side_done_bias = nn.Parameter(torch.tensor(SIDE_DONE_BIAS))
        # Whether an action token's verb is a match decision's, by verb: what `match_logit_cap` reads.
        verbs = schema["verbs"]
        self.register_buffer("match_verb", torch.tensor([v in MATCH_VERBS for v in verbs]), persistent=False)
        self.after = None
        if cfg.after_state:
            from .after import AfterEncoder  # Here: it reads this module's TableReader.

            self.after = AfterEncoder(schema, cfg)

        pool = w * 2
        self.pool_norm = nn.LayerNorm(pool)
        self.value = nn.Sequential(nn.Linear(pool, w), nn.GELU(), nn.Linear(w, 1))
        self.match_value = nn.Sequential(nn.Linear(pool, w), nn.GELU(), nn.Linear(w, 1))
        # What the auxiliary heads score: a key per card of the table. The effect
        # encoding is in it, so a card never played still means something (C8).
        self.card_key = nn.Linear(w, w)
        self.opp_verb = nn.Sequential(nn.Linear(pool, w), nn.GELU(), nn.Linear(w, len(schema["verbs"])))
        self.opp_card = nn.Sequential(nn.Linear(pool, w), nn.GELU(), nn.Linear(w, w))
        self.hidden_card = nn.Sequential(nn.Linear(w, w), nn.GELU(), nn.Linear(w, w))
        self.deck_guess = nn.Sequential(nn.Linear(pool, w), nn.GELU(), nn.Linear(w, COPY_CLASSES * w))
        self.battlefield_guess = nn.Sequential(nn.Linear(pool, w), nn.GELU(), nn.Linear(w, w))
        battlefield_type = schema["card_types"].index("battlefield") + 1
        self.register_buffer("battlefield_rows", self.cards.types == battlefield_type, persistent=False)
        match_columns = schema["tables"]["match"]["columns"]
        self.opp_bf_columns = [match_columns.index(c) for c in ["opp_bf0", "opp_bf1", "opp_bf2"]]
        self.register_buffer("opp_bf_index", torch.tensor(self.opp_bf_columns, dtype=torch.long), persistent=False)
        self.opp_bf_legal = match_columns.index("opp_bf_legal")
        self.key_scale = math.sqrt(w)
        self._cut = False

        # Where a pointer lands: positions of the ref tables laid end to end.
        offset = 0
        self.ref_layout = []
        for t in schema["ref_tables"]:
            self.ref_layout.append((t, offset, schema["tables"][t]["capacity"]))
            offset += schema["tables"][t]["capacity"]
        self.ref_total = offset
        # Made last, so every other weight starts as it does without it.
        self.match_policy = nn.Sequential(nn.LayerNorm(policy_in), nn.Linear(policy_in, w), nn.GELU(), nn.Linear(w, 1)) if cfg.match_head else None

    def parameter_count(self):
        return sum(p.numel() for p in self.parameters())

    def config_dict(self):
        return asdict(self.cfg)

    def clear_cache(self):
        """After changing the weights: the cached card vectors are stale."""
        self.cards.clear_cache()

    def train(self, mode=True):
        if mode != self.training:
            self.cards._cache = None
        return super().train(mode)

    def _effects(self, tokens, mask):
        """(B, N, L) packed tokens to (B, N, W), reading only rows in use: found once, and
        taken by index, so the GPU is waited for once."""
        at = mask.nonzero(as_tuple=True)
        if not len(at[0]):
            return torch.zeros(*mask.shape, self.cfg.width, device=mask.device)
        vectors = self.effect_proj(self.cards.effect(tokens[at].long()))
        out = vectors.new_zeros(*mask.shape, self.cfg.width)
        out[at] = vectors
        return out

    def encode_board(self, obs):
        """Everything up to the transformer's output. Each table is cut to the rows some
        game of the batch uses, so a padded table costs nothing."""
        parts, masks, layout = [], [], {}
        batch = obs["game"].shape[0]
        device = obs["game"].device
        at = 1
        for t in self.BOARD_TABLES:
            rows = self._rows_used(obs[f"{t}_mask"])
            mask = obs[f"{t}_mask"]
            layout[t] = (at, rows)
            if rows == 0:
                continue
            tokens = self.readers[t](obs[t][:, :rows], self.cards)
            if t == "ability":
                tokens = tokens + self._effects(obs["ability_effect"][:, :rows], mask[:, :rows])
            elif t == "gained":
                tokens = tokens + self._effects(obs["gained_effect"][:, :rows], mask[:, :rows])
            parts.append(tokens)
            masks.append(mask[:, :rows])
            at += rows
        # The opponent's legend, plus a guess at their archetype from what they've shown.
        at_legend, n_legend = layout["opp_legend"]
        card_at, n_cards_used = layout["card"]
        if n_legend and n_cards_used:
            index = [t for t in self.BOARD_TABLES if layout[t][1]]
            legend_tokens = parts[index.index("opp_legend")]
            card_tokens = parts[index.index("card")]
            mine = self.schema["tables"]["card"]["columns"].index("mine")
            theirs = obs["card_mask"][:, :n_cards_used] & (obs["card"][:, :n_cards_used, mine] == 0)
            memory = torch.cat([legend_tokens, card_tokens], 1)
            ignore = torch.cat([torch.zeros(batch, 1, dtype=torch.bool, device=device), ~theirs], 1)
            parts[index.index("opp_legend")] = self.archetype(legend_tokens, memory, ignore)
        tokens = torch.cat([self.cls.expand(batch, 1, -1)] + parts, 1)
        keep = torch.cat([torch.ones(batch, 1, dtype=torch.bool, device=device)] + masks, 1)
        if self.pack_board and masks and tokens.is_cuda:
            return self._packed_board(tokens, keep, masks, layout)
        out = self.body(tokens, src_key_padding_mask=~keep)
        counts = keep[:, 1:].sum(1, keepdim=True).clamp(min=1)
        pooled = torch.cat([out[:, 0], (out[:, 1:] * keep[:, 1:].unsqueeze(-1)).sum(1) / counts], 1)
        return out, keep, layout, self.pool_norm(pooled)

    #: On a GPU, run the transformer on each decision's tokens end to end (`_packed_board`) rather than table by table.
    #: The CPU keeps the layout as it was, so a deterministic CPU run repeats its weights bit for bit
    #: (`rift.test_builder_train`'s reference digests).
    pack_board = True

    def _packed_board(self, tokens, keep, masks, layout):
        """The transformer over each decision's own tokens, end to end: the class token, then each table's rows in
        `BOARD_TABLES` order. Table by table, a batch is as long as the sum of each table's longest, 1.6 times a
        decision's own length at the rented run's chunk sizes, and the transformer reads the padding as it reads the rest. Nothing reads a token's
        place in the sequence, and padding is masked either way, so the outputs are the same up to float rounding.

        `layout[t]` becomes (where table `t`'s rows start, for each decision, (B, 1); the rows of the batch's longest),
        so `start + row` is a row's place as it was (rows fill a table from the top, port/OBS.md). The output is padded
        with zeros as far as any such place can reach, masked, so a pointer past a decision's own rows (a padding
        action's, say) reads a finite token, as it did."""
        batch = tokens.shape[0]
        device = tokens.device
        used = torch.stack([m.sum(1) for m in masks], 1)
        starts = used.cumsum(1) - used + 1
        length = used.sum(1) + 1
        nonempty = [t for t in self.BOARD_TABLES if layout[t][1]]
        # The tables whose rows are read by place: the pointers' (`ref_layout`), `dest_slot`'s, the hidden head's.
        by_place = {t for t, _, _ in self.ref_layout} | {"battlefield", "hidden"}
        reach = [starts[:, i] + layout[t][1] for i, t in enumerate(nonempty) if t in by_place]
        # The batch's one wait here: how long the sequence is, and how far a row read by place can reach.
        longest, padded = torch.stack([length.max(), torch.stack(reach, 1).max() if reach else length.max()]).tolist()
        padded = max(longest, padded)
        # Each decision's kept tokens first, in order; `stable` keeps the order.
        source = torch.argsort((~keep).to(torch.uint8), dim=1, stable=True)[:, :longest]
        packed = tokens.gather(1, source.unsqueeze(-1).expand(-1, -1, tokens.shape[-1]))
        kept = torch.arange(longest, device=device).unsqueeze(0) < length.unsqueeze(1)
        out = self.body(packed, src_key_padding_mask=~kept)
        counts = kept[:, 1:].sum(1, keepdim=True).clamp(min=1)
        pooled = torch.cat([out[:, 0], (out[:, 1:] * kept[:, 1:].unsqueeze(-1)).sum(1) / counts], 1)
        if padded > longest:
            out = F.pad(out, (0, 0, 0, padded - longest))
            kept = F.pad(kept, (0, padded - longest))
        for i, t in enumerate(nonempty):
            layout[t] = (starts[:, i : i + 1], layout[t][1])
        for t in self.BOARD_TABLES:
            if not layout[t][1]:
                layout[t] = (torch.ones(batch, 1, dtype=torch.long, device=device), 0)
        return out, kept, layout, self.pool_norm(pooled)

    def _pointers(self, values, layout, device):
        """`*_ref` values to positions in the transformer's output; -1 stays -1."""
        if self.pack_board and torch.is_tensor(next(iter(layout.values()))[0]):
            return self._packed_pointers(values, layout, device)
        table = torch.full((self.ref_total + 1,), -1, dtype=torch.long, device=device)
        for t, offset, capacity in self.ref_layout:
            start, rows = layout[t]
            if rows:
                table[1 + offset:1 + offset + rows] = torch.arange(start, start + rows, device=device)
        return table[values.long() + 1]

    def _packed_pointers(self, values, layout, device):
        """`_pointers` for `_packed_board`'s layout: a row's place is its table's start, by decision, plus the row. A row
        past the batch's longest of its table is -1, as table by table."""
        row = torch.full((self.ref_total + 1,), -1, dtype=torch.long, device=device)
        which = torch.zeros(self.ref_total + 1, dtype=torch.long, device=device)
        for i, (t, offset, capacity) in enumerate(self.ref_layout):
            rows = layout[t][1]
            if rows:
                row[1 + offset:1 + offset + rows] = torch.arange(rows, device=device)
            which[1 + offset:1 + offset + capacity] = i
        starts = torch.cat([layout[t][0] for t, _, _ in self.ref_layout], 1)
        at = values.long() + 1
        place = row[at]
        start = starts.gather(1, which[at].reshape(at.shape[0], -1)).view(at.shape)
        return torch.where(place >= 0, start + place, -1)

    def score_actions(self, obs, out, keep, layout, pooled):
        """Policy head: a logit per legal action, -inf elsewhere."""
        mask = obs["action_mask"]
        rows = max(1, self._rows_used(mask))
        x = obs["action"][:, :rows]
        mask = mask[:, :rows]
        q = self.action_reader(x, self.cards)
        batch = torch.arange(x.shape[0], device=x.device).unsqueeze(1)
        for column, proj in zip(self.action_refs, self.ref_proj):
            where = self._pointers(x[..., column], layout, x.device)
            got = where >= 0
            if got.any():
                picked = proj(out[batch, where.clamp(min=0)])
                q = q + picked * got.unsqueeze(-1)
        # Where a move goes reads the battlefield's token.
        slot = x[..., self.dest_slot].long()
        bf_start, bf_rows = layout["battlefield"]
        if bf_rows:
            at = bf_start + (slot - 1).clamp(0, bf_rows - 1)
            q = q + self.dest_proj(out[batch, at]) * (slot > 0).unsqueeze(-1)
        leads_to = None
        if self.after is not None:
            leads_to = self.after(obs, rows, self._rows_used(obs["after_card_mask"]), out, layout, self._pointers, self.cards)
            q = q + leads_to
        q = self.action_board(q, out, ~keep)
        reads = [q, pooled[:, : self.cfg.width].unsqueeze(1).expand_as(q)]
        if leads_to is not None:
            reads.append(leads_to)
        reads = torch.cat(reads, -1)
        logits = self.policy(reads).squeeze(-1)
        verb = x[..., self.verb_column]
        is_match = None
        if self.match_policy is not None or self.cfg.match_logit_cap is not None:
            is_match = self.match_verb[verb.long().clamp(0, self.match_verb.shape[0] - 1)]
        if self.match_policy is not None:
            # Every row, so no pass waits to learn whether it has match rows; the game rows' scores are the shared head's.
            logits = torch.where(is_match, self.match_policy(reads).squeeze(-1), logits)
        logits = logits + self.side_done_bias * (verb == self.verb_done)
        if self.cfg.match_logit_cap is not None:
            logits = cap_match_logits(logits, is_match, self.cfg.match_logit_cap, mask)
        return logits.masked_fill(~mask, float("-inf"))

    def _card_keys(self):
        return self.card_key(self.cards.table_vectors()) / self.key_scale

    def _rows_used(self, mask):
        """The rows some game of the batch uses. `cut` tables are already that long, and
        this is where a pass otherwise waits for the GPU, once per table."""
        return mask.shape[1] if self._cut else int(mask.sum(1).max().item())

    def act_arrays(self, obs, games, chunk=256, device="cpu", amp=False):
        """`act` from `env.observe()`'s NumPy arrays, for these games (an index array):
        sorts and cuts on the CPU, so a pass moves only rows in use and never stops to ask
        the GPU how long a table is. Returns (policy (B, A), value (B)) on the device."""
        batch = len(games)
        columns = max(1, int(obs["action_mask"][games].sum(1).max()))
        policy = None
        value = None
        for at, t in self._cut_chunks(obs, games, chunk, device):
            with torch.autocast("cuda", dtype=torch.float16, enabled=amp):
                out = self(t, heads="policy_value", cut=True)
            if policy is None:
                policy = out["policy"].new_full((batch, columns), float("-inf"))
                value = out["value"].new_zeros(batch)
            where = torch.from_numpy(at).to(device)
            policy[where, : out["policy"].shape[1]] = out["policy"]
            value[where] = out["value"]
        return policy, value

    def search_heads(self, obs, games, chunk=256, device="cpu", amp=False):
        """As `act_arrays`, adding what a search samples worlds from (plan B6), for the same
        games. Returns NumPy arrays, float32: policy (B, A), value (B), hidden (B, H, cards)
        with H the hidden rows in use in the batch, opp_deck (B, cards, 5)."""
        batch = len(games)
        columns = max(1, int(obs["action_mask"][games].sum(1).max()))
        rows = int(obs["hidden_mask"][games].sum(1).max())
        cards = self.cards.n_cards
        policy = np.full((batch, columns), float("-inf"), dtype=np.float32)
        value = np.zeros(batch, dtype=np.float32)
        hidden = np.zeros((batch, rows, cards), dtype=np.float32)
        deck = np.zeros((batch, cards, COPY_CLASSES), dtype=np.float32)
        for at, t in self._cut_chunks(obs, games, chunk, device):
            with torch.autocast("cuda", dtype=torch.float16, enabled=amp):
                out = self(t, heads="search", cut=True)
            policy[at, : out["policy"].shape[1]] = out["policy"].float().cpu().numpy()
            value[at] = out["value"].float().cpu().numpy()
            hidden[at, : out["hidden"].shape[1]] = out["hidden"].float().cpu().numpy()
            deck[at] = out["opp_deck"].float().cpu().numpy()
        return policy, value, hidden, deck

    def _cut_chunks(self, obs, games, chunk, device):
        """Chunks of these games, sorted by size and cut on the CPU: (positions in `games`, tensors)."""
        counts = {t: obs[f"{t}_mask"][games].sum(1) for t in self.BOARD_TABLES}
        actions = obs["action_mask"][games].sum(1)
        extra = []
        if self.after is not None:
            if actions.any() and not obs["after_mask"][games].any():
                raise ValueError("this network reads after-state, and these observations have none: VecEnv(after=True)")
            extra = [("after", actions), ("after_now", obs["after_now_mask"][games].sum(1)), ("after_card", obs["after_card_mask"][games].sum(1))]
        order = np.argsort(sum(counts.values()) + 4 * actions, kind="stable")
        for start in range(0, len(games), chunk):
            at = order[start:start + chunk]
            part = games[at]
            t = {"game": torch.from_numpy(obs["game"][part]).to(device)}
            for name, used in list(counts.items()) + [("action", actions)] + extra:
                if name == "game":
                    continue
                rows = int(used[at].max())
                values, mask = torch.from_numpy(obs[name][part, :rows]), torch.from_numpy(obs[f"{name}_mask"][part, :rows])
                t[name], t[f"{name}_mask"] = (values.to(device), mask.to(device)) if rows else (values, mask)
                effect = {"ability": "ability_effect", "gained": "gained_effect"}.get(name)
                if effect:
                    effects = torch.from_numpy(obs[effect][part, :rows])
                    t[effect] = effects.to(device) if rows else effects
            t["game_mask"] = torch.from_numpy(obs["game_mask"][part, : int(counts["game"][at].max())]).to(device)
            yield at, t

    def act(self, obs, chunk=256):
        """Policy and value for a large batch, in chunks of games of about the same
        size. One game with 96 legal moves would otherwise pad every other game of the
        batch to 96, when the average is about 4, so this is far cheaper than a single
        pass and bounds the GPU memory. Returns (policy (B, A), value (B))."""
        batch = obs["game"].shape[0]
        sizes = sum(obs[f"{t}_mask"].sum(1) for t in self.BOARD_TABLES) + 4 * obs["action_mask"].sum(1)
        order = sizes.argsort()
        rows = max(1, int(obs["action_mask"].sum(1).max().item()))
        policy = None
        value = None
        for start in range(0, batch, chunk):
            games = order[start:start + chunk]
            out = self({k: v[games] for k, v in obs.items()}, heads="policy_value")
            if policy is None:
                policy = out["policy"].new_full((batch, rows), float("-inf"))
                value = out["value"].new_zeros(batch)
            policy[games, : out["policy"].shape[1]] = out["policy"]
            value[games] = out["value"]
        return policy, value

    def forward(self, obs, heads="all", cut=False):
        """`obs`: `rift.env.observation_tensors`. Returns a dict of logits:
        `policy` (B, A) over action rows, `value` (B) win probability logit, and with
        `heads="all"`: `match_value` (B), `opp_next_verb` (B, verbs), `opp_next_card`
        (B, cards), `hidden` (B, H, cards) with H the hidden rows in use, `opp_deck`
        (B, cards, 5) over copies 0..3 and 4+, `opp_battlefield` (B, cards).
        `heads="ppo"` leaves out the two the match layer trains (plan B8), `heads="match"` is
        the policy with those two alone, and `heads="search"` is the policy, value, hidden cards
        and decklist alone (plan B6).
        `cut`: the caller promises every table is exactly as long as this batch's longest,
        as `act_arrays` and a rollout's minibatches make them."""
        self._cut = cut
        if self.training:
            self._begin_card_batch(obs)
        try:
            return self._heads(obs, heads)
        finally:
            self.cards.end_batch()

    def _begin_card_batch(self, obs):
        held = self.cards.holding()
        if held is not None:
            # Every card, encoded once for a PPO minibatch (`CardEncoder.hold`): read by row.
            self.cards._batch = (None, held)
            return
        rows = []
        for t, reader in list(self.readers.items()) + [("action", self.action_reader)]:
            used = self._rows_used(obs[f"{t}_mask"])
            if used and reader.cards:
                rows.append(obs[t][:, :used][..., reader.card_index].long().clamp(min=0).flatten())
        if self.after is not None:
            used = self._rows_used(obs["after_card_mask"])
            if used:
                rows.append(obs["after_card"][:, :used][..., self.after.reader.card_index].long().clamp(min=0).flatten())
        if rows:
            self.cards.begin_batch(torch.cat(rows))

    def _heads(self, obs, heads):
        out, keep, layout, pooled = self.encode_board(obs)
        result = {"policy": self.score_actions(obs, out, keep, layout, pooled), "value": self.value(pooled).squeeze(-1)}
        if heads == "policy_value":
            return result
        keys = self._card_keys()
        if heads == "match":
            return self._match_heads(obs, pooled, keys, result)
        if heads != "search":
            result["opp_next_verb"] = self.opp_verb(pooled)
            result["opp_next_card"] = self.opp_card(pooled) @ keys.T
        start, rows = layout["hidden"]
        if rows:
            if torch.is_tensor(start):
                # `_packed_board`: each decision's hidden rows start at their own place.
                at = (start + torch.arange(rows, device=out.device)).unsqueeze(-1)
                seen = out.gather(1, at.expand(-1, -1, out.shape[-1]))
            else:
                seen = out[:, start:start + rows]
            result["hidden"] = self.hidden_card(seen) @ keys.T
        else:
            result["hidden"] = out.new_zeros(out.shape[0], 0, keys.shape[0])
        guess = self.deck_guess(pooled).view(-1, COPY_CLASSES, self.cfg.width)
        result["opp_deck"] = (guess @ keys.T).transpose(1, 2)
        if heads in ("ppo", "search"):
            return result
        return self._match_heads(obs, pooled, keys, result)

    def _match_heads(self, obs, pooled, keys, result):
        """The match value, and the guess at the battlefield the opponent presents: any
        battlefield, because their three are set aside unseen (R488.5), except one they have
        shown and can no longer present."""
        result["match_value"] = self.match_value(pooled).squeeze(-1)
        bf = self.battlefield_guess(pooled) @ keys.T
        allowed = self.battlefield_rows.unsqueeze(0).expand_as(bf)
        if obs["match_mask"].any():
            token = obs["match"][:, 0].long()
            named = token[:, self.opp_bf_index]
            gone = (named > 0) & ~((token[:, self.opp_bf_legal].unsqueeze(1) >> torch.arange(named.shape[1], device=named.device)) & 1).bool() & obs["match_mask"][:, :1]
            if gone.any():
                allowed = allowed.clone()
                allowed[torch.arange(named.shape[0], device=named.device).unsqueeze(1).expand_as(named)[gone], named[gone]] = False
        result["opp_battlefield"] = bf.masked_fill(~allowed, float("-inf"))
        return result
