"""The Riftbound play network (plan/PLAN.md B3) and how it reads the environment.

Read `port/OBS.md` first: it documents the observation this package consumes.

  env.py     find and load the rb_py extension, turn observations into tensors
  net.py     the effect encoder, the transformer and the seven heads
  smoke.py   real games with an untrained network choosing moves, timed
  check.py   the network's own checks
  bench.py   memory and speed of the environment with observations on

The trainer is a later milestone (B5).
"""
