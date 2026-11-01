"""What the policy reads about where each legal move leads (port/OBS.md, "After-state").

    after        a row per action: the position once the move settles, in numbers
    after_now    the same columns for the position now, so a move is also read as a difference
    after_card   the cards that move changes, each named by the action it belongs to

One vector per action: the numbers and their differences through a small network, plus the
changed cards, each read like any other token and summed over its action. The action's token
gets this before it attends to the board, and the policy head reads it again straight.

Nothing here can read what the seat does not know: the arrays are made on a state where those
cards are blanks (riftbound-rs/crates/rb-sim/src/obs/after.rs).
"""
import torch
import torch.nn as nn

from .net import TableReader, symlog

#: What `Decisions` leaves out of a batch when a network does not read them.
AFTER_TABLES = ("after", "after_now", "after_card")
#: `after_row`'s `f_*` columns are the old bot's reals, multiplied by this.
FEATURE_SCALE = 512.0


class AfterEncoder(nn.Module):
    def __init__(self, schema, cfg):
        super().__init__()
        w = cfg.width
        columns = schema["tables"]["after"]["columns"]
        self.resolved = columns.index("resolved")
        self.pending = columns.index("pending_kind")
        self.phase = columns.index("phase")
        numeric = [i for i, c in enumerate(columns) if i not in (self.pending, self.phase)]
        self.register_buffer("numeric", torch.tensor(numeric, dtype=torch.long), persistent=False)
        self.register_buffer("is_feature", torch.tensor([columns[i].startswith("f_") for i in numeric]), persistent=False)
        self.vector = nn.Sequential(nn.LayerNorm(2 * len(numeric)), nn.Linear(2 * len(numeric), w * 2), nn.GELU(), nn.Linear(w * 2, w))
        self.pending_embed = nn.Embedding(len(schema["prompts"]) + 1, w)
        self.phase_embed = nn.Embedding(len(schema["phases"]) + 1, w)
        card_columns = schema["tables"]["after_card"]["columns"]
        self.action_row = card_columns.index("action_row")
        self.register_buffer("is_action_row", torch.tensor([c == "action_row" for c in card_columns]), persistent=False)
        self.card_ref = card_columns.index("card_ref")
        self.reader = TableReader(schema, "after_card", cfg)
        self.ref_proj = nn.Linear(w, w)
        self.card_mlp = nn.Sequential(nn.LayerNorm(w), nn.Linear(w, w), nn.GELU(), nn.Linear(w, w))

    def _scaled(self, raw):
        """Columns as a network reads them: reals back to their size, counts on a log scale."""
        return torch.where(self.is_feature, raw / FEATURE_SCALE, symlog(raw))

    def forward(self, obs, rows, used, out, layout, pointers, card_encoder):
        """(B, rows, W): one vector per action row. `used` is how many `after_card` rows the batch
        holds, `out` the board's transformer output, `pointers` turns `*_ref` values into places in it."""
        x = obs["after"][:, :rows]
        raw = x[..., self.numeric].float()
        now = obs["after_now"]
        if now.shape[1]:
            present = obs["after_now_mask"][:, :1].unsqueeze(-1)
            base = now[:, :1][..., self.numeric].float() * present
        else:
            base = raw.new_zeros(raw.shape[0], 1, raw.shape[2])
        resolved = (x[..., self.resolved] > 0).unsqueeze(-1)
        values = self._scaled(raw) * resolved
        delta = self._scaled(raw - base) * resolved
        token = self.vector(torch.cat([values, delta], -1))
        token = token + self.pending_embed(x[..., self.pending].long().clamp(0, self.pending_embed.num_embeddings - 1))
        token = token + self.phase_embed(x[..., self.phase].long().clamp(0, self.phase_embed.num_embeddings - 1))
        mask = obs["after_card_mask"]
        if used:
            cards = obs["after_card"][:, :used]
            mask = mask[:, :used]
            belongs = cards[..., self.action_row].long().clamp(0, rows - 1)
            batch = torch.arange(cards.shape[0], device=cards.device).unsqueeze(1)
            where = pointers(cards[..., self.card_ref], layout, cards.device)
            # Which row a move stands on says nothing about the move.
            read = self.reader(cards.masked_fill(self.is_action_row, 0), card_encoder)
            read = read + self.ref_proj(out[batch, where.clamp(min=0)]) * (where >= 0).unsqueeze(-1)
            read = self.card_mlp(read) * mask.unsqueeze(-1)
            summed = read.new_zeros(cards.shape[0], rows, read.shape[-1])
            summed.scatter_add_(1, belongs.unsqueeze(-1).expand_as(read), read)
            counts = read.new_zeros(cards.shape[0], rows)
            counts.scatter_add_(1, belongs, mask.to(read.dtype))
            token = token + summed / counts.clamp(min=1.0).sqrt().unsqueeze(-1)
        return token
