"""Fixed Rust agents by name, for `rb_sim::make_agent`. Apart from `league`, which imports them
from here, so that a process playing only Rust agents (`rift.meta`'s workers) does not load
torch, about 500 MB on this PC."""
import os

REPOSITORY = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
#: Short names for Rust agents. `benchmark` is what B5's gate has to beat: benchmark-v9's
#: networks with no search (models/benchmark-v9/README.txt).
AGENTS = {"benchmark": "policy@value=models/benchmark-v9/best-value.json;policy=models/benchmark-v9/best-policy.json"}


def agent_spec(name):
    """`rb_sim::make_agent`'s spec for a fixed opponent's name, with its model paths made
    absolute, since they would otherwise be read from wherever Python was started. With no
    `value=`, every kind of agent, even `random`, reads `models/value.json`. A missing file
    is refused here because `make_agent` would not refuse it: it plays a hand-tuned model
    instead, or no policy, as the TypeScript does, and a gate would pass against that."""
    head, _, models = AGENTS.get(name, name).partition("@")
    parts = []
    for part in models.split(";") if models else []:
        key, equals, path = part.rpartition("=")
        path = path if os.path.isabs(path) else os.path.join(REPOSITORY, path)
        if not os.path.exists(path):
            raise ValueError(f"agent {name}: no file {path}")
        parts.append(f"{key}{equals}{path}")
    if not any(p.startswith("value=") or "=" not in p for p in parts):
        parts.append("value=" + os.path.join(REPOSITORY, "models", "value.json"))
    return head + "@" + ";".join(parts)
