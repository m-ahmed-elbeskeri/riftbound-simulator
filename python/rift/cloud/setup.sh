#!/usr/bin/env bash
# Set up a rented Linux GPU machine for training, from a copy of this repository.
# Run from the repository root:
#   bash python/rift/cloud/setup.sh
# It can be run again. It builds the Rust parts and checks the machine; it starts no training.
# Afterwards: `source runs/cloud-env.sh`, then port/CLOUD.md says what to run.
set -euo pipefail

test -f riftbound-rs/Cargo.toml || { echo "run this from the repository root"; exit 2; }
mkdir -p runs

echo "== machine"
nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv,noheader
echo "cores $(nproc), RAM $(free -g | awk '/^Mem:/ {print $2}') GB, disk free $(df -BG --output=avail . | tail -1 | tr -d ' ')"

echo "== system packages"
if ! command -v cc >/dev/null || ! command -v python3 >/dev/null || ! python3 -m venv -h >/dev/null 2>&1 \
    || ! command -v git >/dev/null || ! command -v ssh-keygen >/dev/null || ! command -v tmux >/dev/null; then
    sudo=""
    [ "$(id -u)" -ne 0 ] && sudo=sudo
    $sudo apt-get update -qq
    # git and the SSH client: the hands-off job pushes its results (pipeline.sh).
    $sudo apt-get install -y -qq build-essential python3 python3-venv python3-dev curl tmux git openssh-client
fi

echo "== Rust"
# In the repository, not the home folder: a container keeps only its volume (RunPod's
# /workspace) when it restarts, and the repository lives there.
export CARGO_HOME="$PWD/.toolchain/cargo" RUSTUP_HOME="$PWD/.toolchain/rustup"
if [ ! -x "$CARGO_HOME/bin/cargo" ]; then
    curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal --no-modify-path
fi
export PATH="$CARGO_HOME/bin:$PATH"
cargo --version

echo "== Python"
# With the image's packages: a PyTorch image's own Torch is used when it runs on this GPU.
[ -d .venv ] || python3 -m venv --system-site-packages .venv
. .venv/bin/activate
pip install -q --upgrade pip
if ! python - <<'EOF' 2>/dev/null
import sys, torch
major, minor = (int(x) for x in torch.__version__.split("+")[0].split(".")[:2])
arch = "sm_%d%d" % torch.cuda.get_device_capability(0)
sys.exit(0 if (major, minor) >= (2, 6) and arch in torch.cuda.get_arch_list() else 1)
EOF
then
    # The build for the driver's CUDA. An RTX 5090 (sm_120) needs 12.8; older drivers take older builds.
    cuda=$(nvidia-smi | sed -n 's/.*CUDA Version: *\([0-9]*\)\.\([0-9]*\).*/\1\2/p' | head -1)
    if [ "${cuda:-0}" -ge 128 ]; then index=cu128; elif [ "${cuda:-0}" -ge 126 ]; then index=cu126; else index=cu124; fi
    echo "installing torch for CUDA $index"
    pip install -q --upgrade torch --index-url "https://download.pytorch.org/whl/$index"
fi
pip install -q -r python/rift/cloud/requirements.txt
python - <<'EOF'
import torch
assert torch.cuda.is_available(), "Torch does not see the GPU"
arch = "sm_%d%d" % torch.cuda.get_device_capability(0)
assert arch in torch.cuda.get_arch_list(), f"this Torch has no kernels for {arch}"
print("torch", torch.__version__, "on", torch.cuda.get_device_name(0), arch)
EOF

echo "== build"
export CARGO_TARGET_DIR="$PWD/riftbound-rs/target"
(cd riftbound-rs && cargo build --profile fast -p rb-py)
test -f "$CARGO_TARGET_DIR/fast/librb_py.so"

cat > runs/cloud-env.sh <<EOF
export CARGO_HOME="$CARGO_HOME" RUSTUP_HOME="$RUSTUP_HOME"
export PATH="\$CARGO_HOME/bin:\$PATH"
. "$PWD/.venv/bin/activate"
export CARGO_TARGET_DIR="$PWD/riftbound-rs/target"
export RB_PY_DLL="$PWD/riftbound-rs/target/fast/librb_py.so"
export PYTHONPATH="$PWD/python"
# Training passes of different lengths leave the GPU's memory in pieces; this lets them reuse it.
export PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True
EOF
. runs/cloud-env.sh

echo "== tests"
(cd python && python -m unittest rift.test_ppo rift.test_search rift.test_cloud 2>&1 | tail -3)
echo "== ready: source runs/cloud-env.sh"
