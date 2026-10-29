"""Gym-style Python wrapper around the Node simulator (sim/bridge/server.ts).

No dependencies beyond the standard library. Each step's observation carries a
feature row per legal move, so a policy network scores rows and picks one:

    env = RiftboundEnv()
    obs = env.reset(decks=("vex", "decks/evolved/akali-best.json"), opponent="greedy")
    while not obs["done"]:
        scores = [policy(m["features"]) for m in obs["moves"]]
        obs = env.step(max(range(len(scores)), key=scores.__getitem__))
    print(obs["reward"])  # +1 win, -1 loss

Run from the repo root (it starts `npx tsx sim/bridge/server.ts`).
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path
from typing import Any, Sequence

ROOT = Path(__file__).resolve().parent.parent


class RiftboundEnv:
    def __init__(self, root: Path = ROOT) -> None:
        npx = shutil.which("npx") or shutil.which("npx.cmd")
        if npx is None:
            raise RuntimeError("npx not found; install Node 22+")
        self.proc = subprocess.Popen(
            [npx, "tsx", "sim/bridge/server.ts"],
            cwd=root,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            bufsize=1,
            shell=os.name == "nt",
        )
        self.info = self._call({"cmd": "info"})

    def _call(self, req: dict[str, Any]) -> dict[str, Any]:
        assert self.proc.stdin and self.proc.stdout
        self.proc.stdin.write(json.dumps(req) + "\n")
        self.proc.stdin.flush()
        line = self.proc.stdout.readline()
        if not line:
            raise RuntimeError("simulator exited")
        out = json.loads(line)
        if isinstance(out, dict) and "error" in out:
            raise RuntimeError(out["error"])
        return out

    def reset(
        self,
        decks: Sequence[str] = ("vex", "rengar"),
        seat: int = 0,
        opponent: str = "greedy",
        seed: int | None = None,
    ) -> dict[str, Any]:
        req: dict[str, Any] = {"cmd": "reset", "decks": list(decks), "seat": seat, "opponent": opponent}
        if seed is not None:
            req["seed"] = seed
        return self._call(req)

    def step(self, move: int) -> dict[str, Any]:
        return self._call({"cmd": "step", "move": move})

    def close(self) -> None:
        self.proc.terminate()

    def __enter__(self) -> "RiftboundEnv":
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()
