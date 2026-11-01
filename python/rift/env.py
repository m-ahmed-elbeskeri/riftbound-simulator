"""Loading the rb_py extension and moving its observations to tensors."""
import glob
import importlib
import os
import shutil
import sys
import tempfile

import numpy as np

_loaded = None


def load_rb_py(dll=None):
    """Import rb_py from a built rb_py.dll, or librb_py.so on Linux. Cargo writes those
    and Python imports a .pyd or .so named rb_py, so this copies it to a fresh temporary
    folder under the right name; a build running at the same time can then overwrite the
    original. `dll`, or the RB_PY_DLL environment variable, names the file (port/SIM.md,
    Python)."""
    global _loaded
    if _loaded is not None:
        return _loaded
    try:
        _loaded = importlib.import_module("rb_py")
        return _loaded
    except ImportError:
        pass
    path = dll or os.environ.get("RB_PY_DLL")
    if path is None:
        raise SystemExit("rb_py is not built or not found: pass --dll <target dir>/<profile>/rb_py.dll or set RB_PY_DLL (port/SIM.md)")
    folder = tempfile.mkdtemp(prefix="rb_py_")
    shutil.copy(path, os.path.join(folder, "rb_py.pyd" if os.name == "nt" else "rb_py.so"))
    sys.path.insert(0, folder)
    _loaded = importlib.import_module("rb_py")
    return _loaded


def resolve_decks(decks, rb_py):
    """A config's `decks` as `VecEnv` takes it: `proper` is the four proper decks by
    alias, and everything else (`pool`, `exam`, `random`, a list, `{p1: [...], p2: [...]}`)
    goes through as it is."""
    if decks == "proper":
        return list(rb_py.proper_deck())
    return decks


def observation_tensors(obs, device, games=None):
    """The arrays of `env.observe()` as tensors on `device`, integer columns as they
    are. A copy, so the environment may overwrite its arrays afterwards. `games`
    (an index array) takes only those games."""
    import torch  # Here, so that measuring the environment does not load it.

    out = {}
    for name, array in obs.items():
        part = array if games is None else array[games]
        tensor = torch.from_numpy(np.array(part, copy=True)) if str(device) == "cpu" else torch.from_numpy(np.ascontiguousarray(part))
        out[name] = tensor.to(device, non_blocking=False)
    return out
