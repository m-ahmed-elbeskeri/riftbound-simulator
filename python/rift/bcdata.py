"""Reading the shards `rb-bc-log` writes (port/BC.md): a group of shards in memory at a
time, and batches from them in the arrays `RiftNet` reads. A batch's tables are exactly as
long as its longest game, so `net(batch, cut=True)` is true of them.
"""
import glob
import json
import os
import struct
import zlib

import numpy as np
import torch

MAGIC = b"RBBC1\n"
#: The position each move leads to (rift/after.py). Left out of a batch unless asked for, and
#: never counted in a decision's size, so a network with and one without read the same batches.
AFTER_TABLES = ("after", "after_now", "after_card")


def read_header(path):
    """A shard's header, and where its arrays start."""
    with open(path, "rb") as f:
        if f.read(len(MAGIC)) != MAGIC:
            raise ValueError(f"{path} is not a shard")
        size = struct.unpack("<I", f.read(4))[0]
        return json.loads(f.read(size)), len(MAGIC) + 4 + size


def shards_in(folder):
    """The shards of a directory, in order."""
    return sorted(glob.glob(os.path.join(folder, "*.rbbc")))


def read_array(path, start, item):
    with open(path, "rb") as f:
        f.seek(start + item["offset"])
        raw = zlib.decompress(f.read(item["bytes"]))
    return np.frombuffer(raw, dtype=item["dtype"]).reshape(item["shape"])


class Decisions:
    """Shards in memory, end to end: per-decision columns, `counts (n, tables)`, each
    table's rows in use, and `offsets (n, tables)` where each decision's rows start."""

    def __init__(self, paths, source_of=None, select=None, after=False):
        """`paths` in order. `source_of(path)` gives a small integer kept per decision.
        `select(path, legal)` gives a bool per decision of a shard: only those are kept in
        memory, so many games can be read a few decisions each. `after`: read the after-state
        tables too, which a network without it has no use for."""
        headers = [read_header(p) for p in paths]
        first = headers[0][0]
        self.table_names = [t["name"] for t in first["tables"]]
        self.skipped = () if after else AFTER_TABLES
        self.widths = {t["name"]: len(t["columns"]) for t in first["tables"]}
        tables = self.table_names
        keep = []
        decisions = 0
        rows = np.zeros(len(tables), dtype=np.int64)
        for path, (header, start) in zip(paths, headers):
            items = {item["name"]: item for item in header["arrays"]}
            if select is None:
                mask = np.ones(header["decisions"], dtype=bool)
                rows += np.array([items[t]["shape"][0] for t in tables], dtype=np.int64)
            else:
                mask = select(path, read_array(path, start, items["legal"]))
                rows += read_array(path, start, items["counts"])[mask].astype(np.int64).sum(0)
            keep.append(mask)
            decisions += int(mask.sum())
        self.values = {}
        at = {}
        for item in first["arrays"]:
            name = item["name"]
            if name in self.skipped:
                continue
            if name in tables:
                count = rows[tables.index(name)]
            elif name == "ability_effect":
                count = rows[tables.index("ability")]
            elif name == "gained_effect":
                count = rows[tables.index("gained")]
            else:
                count = decisions
            self.values[name] = np.empty((int(count), *item["shape"][1:]), dtype=np.dtype(item["dtype"]))
            at[name] = 0
        self.source = np.zeros(decisions, dtype=np.uint8)
        self.games = []
        done_games = 0
        for path, (header, start), mask in zip(paths, headers, keep):
            items = {item["name"]: item for item in header["arrays"]}
            counts = read_array(path, start, items["counts"])
            everything = mask.all()
            for name, item in items.items():
                if name in self.skipped:
                    continue
                part = read_array(path, start, item)
                if not everything:
                    if name in tables or name in ("ability_effect", "gained_effect"):
                        owner = {"ability_effect": "ability", "gained_effect": "gained"}.get(name, name)
                        part = part[np.repeat(mask, counts[:, tables.index(owner)])]
                    else:
                        part = part[mask]
                if name == "game_index":
                    part = part + done_games
                self.values[name][at[name]:at[name] + part.shape[0]] = part
                at[name] += part.shape[0]
                del part
            if source_of is not None:
                self.source[at["game_index"] - int(mask.sum()):at["game_index"]] = source_of(path)
            for game in header["games"]:
                self.games.append(dict(game, decks=[header["decks"][d] for d in game["decks"]], shard=path))
            done_games += len(header["games"])
        self.counts = self.values.pop("counts")
        self.offsets = np.zeros(self.counts.shape, dtype=np.int64)
        self.offsets[1:] = np.cumsum(self.counts[:-1].astype(np.int64), axis=0)
        # Rows in use, as `RiftNet.act` sorts by: what padding costs.
        board = [t for t, name in enumerate(self.table_names) if name not in AFTER_TABLES]
        self.sizes = self.counts[:, board].astype(np.int64).sum(1) + 3 * self.counts[:, self.table_names.index("action")].astype(np.int64)

    def __len__(self):
        return self.counts.shape[0]

    def column(self, name):
        return self.values[name]

    def seat_won(self):
        """Value targets: 1 if the seat deciding won, 0 if it lost, 0.5 if nobody did."""
        result = self.values["result"].astype(np.float32)
        return np.where(result < 0, 0.5, result)

    def arrays(self, at):
        """Decisions `at` (an index array), padded as NumPy arrays, as `env.observe()`
        would give them but each table only as long as this batch's longest."""
        out = {}
        batch = len(at)
        for t, name in enumerate(self.table_names):
            if name in self.skipped:
                continue
            n = self.counts[at, t].astype(np.int64)
            rows = int(n.max()) if batch else 0
            values = np.zeros((batch, rows, self.widths[name]), dtype=np.int16)
            mask = np.zeros((batch, rows), dtype=bool)
            effect_name = {"ability": "ability_effect", "gained": "gained_effect"}.get(name)
            effect = np.zeros((batch, rows, self.values[effect_name].shape[1] if effect_name else 0), dtype=np.int16) if effect_name else None
            if rows:
                b = np.repeat(np.arange(batch), n)
                r = np.arange(n.sum()) - np.repeat(np.cumsum(n) - n, n)
                source = np.repeat(self.offsets[at, t], n) + r
                values[b, r] = self.values[name][source]
                mask[b, r] = True
                if effect_name:
                    effect[b, r] = self.values[effect_name][source]
            out[name] = values
            out[f"{name}_mask"] = mask
            if effect_name:
                out[effect_name] = effect
        return out


def to_device(arrays, device):
    """NumPy batch to tensors."""
    return {name: torch.from_numpy(value).to(device) for name, value in arrays.items()}


def batches_of(sizes, order, batch, tokens, bucket, rng):
    """Index arrays, from `order` (positions into `sizes`): each `bucket` decisions sorted
    by size, then cut so a batch has at most `batch` decisions and at most `tokens`
    decisions x longest decision. The batches come back shuffled, so similar sizes share a
    batch and not an ordering. One long game never pads the rest."""
    out = []
    for start in range(0, len(order), bucket):
        part = order[start:start + bucket]
        part = part[np.argsort(sizes[part], kind="stable")]
        begin = 0
        for i in range(len(part)):
            if i - begin >= batch or (i - begin + 1) * int(sizes[part[i]]) > tokens and i > begin:
                out.append(part[begin:i])
                begin = i
        if begin < len(part):
            out.append(part[begin:])
    rng.shuffle(out)
    return out
