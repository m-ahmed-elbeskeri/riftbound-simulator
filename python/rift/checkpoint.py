"""Files: written atomically, and refused if the cards or the observation changed.

port/OBS.md: effect token ids change when a card adds a token, so a checkpoint keeps the
vocabulary and the names. A network trained on one table reads another's rows as the
wrong cards with no error, so loading refuses any difference rather than remapping.
Remapping by string, as `python/entity_net.py`'s `widen_embedding` does, is for whoever
next adds a card to a run in progress.
"""
import hashlib
import os
import sys
import time

import numpy as np
import torch


def identity(schema, table):
    """What must match for a network's rows and columns to mean the same things."""
    digest = hashlib.sha256()
    for name in ("stats", "effects", "tags"):
        digest.update(np.asarray(table[name]).tobytes())
    return {
        "schema": schema,
        "effect_vocab": list(schema["effect_vocab"]),
        "card_ids": list(table["ids"]),
        "card_names": list(table["names"]),
        "card_table_sha256": digest.hexdigest(),
    }


#: `identity_differences`' words when the cards are the same ones and only what the table says of some of them
#: changed: a card fixed since the network was trained (Void Assault's second destination, 2026-11-08).
CARD_ROWS_CHANGED = "card table: same names, different stats, effects or tags"


def identity_differences(saved, current):
    """Plain words for each thing that differs: empty if nothing does."""
    out = []
    if saved["effect_vocab"] != current["effect_vocab"]:
        out.append(f"effect vocabulary: {len(saved['effect_vocab'])} tokens saved, {len(current['effect_vocab'])} now")
    if saved["card_ids"] != current["card_ids"] or saved["card_names"] != current["card_names"]:
        out.append(f"card table: {len(saved['card_ids'])} rows saved, {len(current['card_ids'])} now, or a row changed")
    elif saved["card_table_sha256"] != current["card_table_sha256"]:
        out.append(CARD_ROWS_CHANGED)
    a, b = saved["schema"], current["schema"]
    for key in sorted(set(a) | set(b)):
        if key != "effect_vocab" and a.get(key) != b.get(key):
            out.append(f"schema: {key} differs")
    return out


def check_identity(saved, current, path):
    """Refuses, with SystemExit, a network trained on another observation. The same cards with only some
    cards' rows changed (`CARD_ROWS_CHANGED`: a card fixed since) is not another observation: the table is
    what the network reads, not its weights, so it reads each card as it is now. That is said and allowed,
    for training, evaluation and play alike."""
    differences = identity_differences(saved, current)
    if differences == [CARD_ROWS_CHANGED]:
        print(f"{path}: some cards' rows of the card table changed since it was trained; it reads them as they are now", file=sys.stderr)
        return
    if differences:
        raise SystemExit(f"{path} was trained on a different observation, refusing it:\n  " + "\n  ".join(differences))


#: What plan B8 reads for the first time. No checkpoint from before it ever ran these, because
#: their tables were masked out in every game it saw, so they hold their first random weights
#: and nothing is lost by replacing them. The warm start is such a checkpoint. `match_policy.` is
#: `NetConfig.match_head`'s, which a checkpoint from before it does not have: it starts fresh. A
#: network without that head drops one a checkpoint has.
NEVER_RAN = ("readers.match.", "readers.sideboard.", "readers.seen.", "side_done_bias", "match_policy.")


def load_network(net, weights):
    """A network's weights from a checkpoint, including one from before plan B8. Anything but
    `NEVER_RAN` has to be there and fit, or this refuses."""
    own = net.state_dict()
    if any(k.startswith("match_policy.") and k not in own for k in weights):
        print("this checkpoint has a match decisions' policy head (net match_head) and this network has none: it is not loaded", file=sys.stderr)
    kept = {k: v for k, v in weights.items() if not k.startswith(NEVER_RAN) or (k in own and own[k].shape == v.shape)}
    missing, unexpected = net.load_state_dict(kept, strict=False)
    bad = [k for k in list(missing) + list(unexpected) if not k.startswith(NEVER_RAN)]
    if bad:
        raise SystemExit(f"this checkpoint's network does not fit: {bad[:6]}")


def replace(temporary, path):
    """`os.replace`, with retries: on Windows a virus scanner or indexer can hold the
    target open for a moment."""
    for attempt in range(20):
        try:
            os.replace(temporary, path)
            return
        except PermissionError:
            if attempt == 19:
                raise
            time.sleep(0.25)


def atomic_save(value, path):
    """A crash leaves the old file or the new one, never half of one."""
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    temporary = f"{path}.tmp"
    with open(temporary, "wb") as f:
        torch.save(value, f)
        f.flush()
        os.fsync(f.fileno())
    replace(temporary, path)


def load_file(path):
    """A checkpoint of this project's own: it holds NumPy arrays and plain Python."""
    return torch.load(path, map_location="cpu", weights_only=False)
