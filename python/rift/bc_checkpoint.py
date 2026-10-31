"""A cloned network as a file the PPO trainer can start from (plan B4, B5).

`network_state` is the one place the format is written: `identity` and `net` are the keys
`rift.train`'s checkpoints use (the PPO branch's `checkpoint.py`, not on main when this was
written; if it is there now, take `identity` and `atomic_save` from it and drop these). So
a warm start is `net.load_state_dict(load_file(path)["net"])` after `check_identity`.
port/OBS.md says why it stores the vocabulary and the names: token ids change when a card
adds a token. Loading here refuses a different table rather than remapping.
"""
import hashlib
import os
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


def network_state(net, schema, table, **extra):
    """The network, with what it needs to be read later."""
    weights = {name: value.detach().cpu().clone() for name, value in net.state_dict().items()}
    return dict(format="rift-bc/1", identity=identity(schema, table), net_config=net.config_dict(), net=weights, **extra)


def atomic_save(value, path):
    """A crash leaves the old file or the new one, never half of one."""
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    temporary = f"{path}.tmp"
    with open(temporary, "wb") as f:
        torch.save(value, f)
        f.flush()
        os.fsync(f.fileno())
    for attempt in range(20):
        try:
            os.replace(temporary, path)
            return
        except PermissionError:
            if attempt == 19:
                raise
            time.sleep(0.25)


def load_network(path, rb_py, device="cpu"):
    """The network a checkpoint holds, built for the table `rb_py` has now."""
    from .net import NetConfig, RiftNet

    state = torch.load(path, map_location="cpu", weights_only=False)
    schema, table = rb_py.obs_schema(), rb_py.card_table()
    now = identity(schema, table)
    saved = state["identity"]
    for key in ("effect_vocab", "card_ids", "card_names", "card_table_sha256"):
        if saved[key] != now[key]:
            raise SystemExit(f"{path} was trained on a different observation: {key} differs. Refusing it (port/OBS.md).")
    if saved["schema"] != now["schema"]:
        raise SystemExit(f"{path} was trained on a different observation: the schema differs. Refusing it (port/OBS.md).")
    net = RiftNet(schema, table, NetConfig(**state["net_config"]))
    net.load_state_dict(state["net"])
    return net.to(device), state
