"""The whole warm start from one config (plan B4, port/BC.md):

    python -m rift.bc_warmstart --config python/rift/configs/bc-small.yaml [--steps build,generate,train,check]

from the repository root. Each step reads the same file, and each can be run again:

    build      cargo builds rb-bc-log and rb_py. The deck pool and the cards are built into them,
               so this comes first whenever either changed.
    generate   every source with a `generate` block, unless its directory says it is done. A run
               cut short goes on from the games it has.
    train      `rift.bc`: starts, or resumes `latest.pt`. Skipped once `final.pt` is there.
    check      `rift.evaluate` against the benchmark bot, written to `check.json` in the run's directory.

A directory of shards belongs to one deck pool and one card table. `generate.json` in it records
them, and this refuses to add to it if they changed: move the data or name other paths.
"""
import argparse
import hashlib
import json
import os
import subprocess
import sys

from .bc import read_config

STEPS = ["build", "generate", "train", "check"]


def run(command, env=None, cwd=None):
    print("+", " ".join(str(c) for c in command), flush=True)
    code = subprocess.run([str(c) for c in command], env=env, cwd=cwd).returncode
    if code != 0:
        raise SystemExit(f"exit {code}: {' '.join(str(c) for c in command)}")


def target_dir():
    return os.environ.get("CARGO_TARGET_DIR", os.path.join("riftbound-rs", "target"))


def built(cfg, name):
    """A file `build` wrote, for this config's profile."""
    return os.path.join(target_dir(), cfg["profile"], name)


def build(cfg):
    profile = cfg["profile"]
    inherit = ["--config", f'profile.{profile}.inherits="{cfg["profile_inherits"]}"', "--profile", profile]
    root = "riftbound-rs"
    run(["cargo", "build", "-p", "rb-sim", "--bin", "rb-bc-log", *inherit], cwd=root)
    run(["cargo", "build", "-p", "rb-py", *inherit], cwd=root)


def data_identity(fingerprint):
    with open("decks/pool/manifest.json", "rb") as f:
        pool = hashlib.sha256(f.read()).hexdigest()
    return dict(pool_sha256=pool, obs_fingerprint=fingerprint)


def generate(cfg, rb_py):
    logger = built(cfg, "rb-bc-log.exe" if os.name == "nt" else "rb-bc-log")
    identity = data_identity(rb_py.obs_fingerprint())
    for source in cfg["sources"]:
        plan = source.get("generate")
        if plan is None:
            continue
        folder = source["path"]
        marker = os.path.join(folder, "generate.json")
        wanted = dict(identity, generate=plan)
        if os.path.exists(marker):
            with open(marker, encoding="utf8") as f:
                saved = json.load(f)
            for key in ("pool_sha256", "obs_fingerprint"):
                if saved[key] != wanted[key]:
                    raise SystemExit(f"{folder} was made with another {key}: move it, or give this source another path")
            if saved.get("done") and saved["generate"] == plan:
                print(f"{source['name']}: done already, {folder}", flush=True)
                continue
        os.makedirs(folder, exist_ok=True)
        with open(marker, "w", encoding="utf8") as f:
            json.dump(wanted, f, indent=1)
        if "expert" in plan:
            command = [logger, "expert", "--sources", plan["expert"], "--out", folder]
            if plan.get("log"):
                command += ["--log", plan["log"]]
        else:
            command = [logger, "play", "--spec", plan["spec"], "--out", folder, "--source", source["name"], "--games", plan["games"], "--seed", plan["seed"], "--decks", plan.get("decks", "pool"), "--threads", plan.get("threads", 8), "--shard-games", plan.get("shard_games", 250)]
            for key, flag in (("noise", "--noise"), ("max_seconds", "--max-seconds")):
                if plan.get(key) is not None:
                    command += [flag, plan[key]]
            if plan.get("after"):
                command.append("--after")
        run(command)
        wanted["done"] = True
        with open(marker, "w", encoding="utf8") as f:
            json.dump(wanted, f, indent=1)


def train(cfg, path, env):
    run_dir = cfg["run_dir"]
    if os.path.exists(os.path.join(run_dir, "final.pt")):
        print(f"trained already: {run_dir}/final.pt", flush=True)
        return
    command = [sys.executable, "-u", "-m", "rift.bc", "--config", path]
    if os.path.exists(os.path.join(run_dir, "latest.pt")):
        command.append("--resume")
    run(command, env=env)


def check(cfg, env):
    plan = cfg["check"]
    checkpoint = os.path.join(cfg["run_dir"], plan.get("checkpoint", "final.pt"))
    command = [sys.executable, "-u", "-m", "rift.evaluate", "--a", checkpoint, "--b", plan.get("spec", "benchmark"), "--decks", plan.get("sets", "proper,exam"), "--deals", plan.get("deals", 200), "--modes", plan.get("modes", "greedy"), "--threads", plan.get("threads", 8), "--json", os.path.join(cfg["run_dir"], "check.json")]
    run(command, env=env)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--config", required=True)
    parser.add_argument("--steps", default=",".join(STEPS))
    args = parser.parse_args()
    steps = args.steps.split(",")
    unknown = set(steps) - set(STEPS)
    if unknown:
        raise SystemExit(f"no such step: {sorted(unknown)}. There are {STEPS}")
    cfg = read_config(args.config)
    if "build" in steps:
        build(cfg)
    env = dict(os.environ)
    env["PYTHONPATH"] = os.pathsep.join(p for p in ("python", env.get("PYTHONPATH")) if p)
    env.setdefault("RB_PY_DLL", built(cfg, "rb_py.dll" if os.name == "nt" else "librb_py.so"))
    cfg["dll"] = cfg["dll"] or env["RB_PY_DLL"]
    if "generate" in steps:
        from .env import load_rb_py

        generate(cfg, load_rb_py(cfg["dll"]))
    if "train" in steps:
        train(cfg, args.config, env)
    if "check" in steps:
        check(cfg, env)


if __name__ == "__main__":
    main()
