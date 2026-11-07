"""The Riftbound play network (plan/PLAN.md B3) and its trainer (B5). `README.md` says how
to run them.

Read `port/OBS.md` first: it documents the observation this package consumes.

  env.py         find and load the rb_py extension, turn observations into tensors
  net.py         the effect encoder, the transformer and the seven heads
  rollout.py     compact rollouts, advantages over one seat's own decisions
  ppo.py         one PPO update
  league.py      opponents, snapshots, PFSP
  train.py       the trainer
  evaluate.py    two checkpoints, or one against random, on paired seeds
  netplay.py     the network as the viewer's bot (`net:<checkpoint>`)
  checkpoint.py  atomic files, refusing another observation's checkpoint
  config.py      every setting; configs/ for this PC and a rented GPU
  smoke.py       real games with an untrained network choosing moves, timed
  check.py       the network's own checks
  test_ppo.py    the trainer's own checks
  bench.py       memory and speed of the environment with observations on
"""
import os

# Nothing here uses BLAS threads, and OpenBLAS commits about 500 MB of private bytes to
# start them on this PC's 16 logical cores. This has to run before NumPy is imported.
os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
