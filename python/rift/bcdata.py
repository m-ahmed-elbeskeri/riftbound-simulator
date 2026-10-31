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

    def __init__(self, paths, source_of=None):
        """`paths` in order. `source_of(path)` gives a small integer kept per decision."""
        headers = [read_header(p) for p in paths]
        first = headers[0][0]
        self.table_names = [t["name"] for t in first["tables"]]
        self.widths = {t["name"]: len(t["columns"]) for t in first["tables"]}
        self.games = []
        self.values = {}
        total = {}
        for header, _ in headers:
            for item in header["arrays"]:
                shape = item["shape"]
                total[item["name"]] = (total[item["name"]][0] + shape[0], *shape[1:]) if item["name"] in total else tuple(shape)
        for item in first["arrays"]:
            self.values[item["name"]] = np.empty(total[item["name"]], dtype=np.dtype(item["dtype"]))
        at = {name: 0 for name in total}
        decisions = sum(h["decisions"] for h, _ in headers)
        self.source = np.zeros(decisions, dtype=np.uint8)
        done_games = 0
        for path, (header, start) in zip(paths, headers):
            for item in header["arrays"]:
                name = item["name"]
                part = read_array(path, start, item)
                if name == "game_index":
                    part = part + done_games
                self.values[name][at[name]:at[name] + part.shape[0]] = part
                at[name] += part.shape[0]
                del part
            if source_of is not None:
                n = header["decisions"]
                begin = at["game_index"] - n
                self.source[begin:at["game_index"]] = source_of(path)
            for game in header["games"]:
                self.games.append(dict(game, decks=[header["decks"][d] for d in game["decks"]], shard=path))
            done_games += len(header["games"])
        self.counts = self.values.pop("counts")
        self.offsets = np.zeros(self.counts.shape, dtype=np.int64)
        self.offsets[1:] = np.cumsum(self.counts[:-1].astype(np.int64), axis=0)
        # Rows in use, as `RiftNet.act` sorts by: what padding costs.
        self.sizes = self.counts.astype(np.int64).sum(1) + 3 * self.counts[:, self.table_names.index("action")].astype(np.int64)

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
