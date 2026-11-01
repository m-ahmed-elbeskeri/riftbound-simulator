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
if ! command -v cc >/dev/null || ! command -v python3 >/dev/null || ! python3 -m venv -h >/dev/null 2>&1; then
    sudo=""
    [ "$(id -u)" -ne 0 ] && sudo=sudo
    $sudo apt-get update -qq
    $sudo apt-get install -y -qq build-essential python3 python3-venv python3-dev curl tmux
fi

echo "== Rust"
if ! command -v cargo >/dev/null && [ ! -x "$HOME/.cargo/bin/cargo" ]; then
    curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal
fi
export PATH="$HOME/.cargo/bin:$PATH"
cargo --version

echo "== Python"
[ -d .venv ] || python3 -m venv .venv
. .venv/bin/activate
pip install -q --upgrade pip
pip install -q -r python/rift/cloud/requirements.txt
python - <<'EOF'
import torch
assert torch.cuda.is_available(), "Torch does not see the GPU"
print("torch", torch.__version__, "on", torch.cuda.get_device_name(0))
EOF

echo "== build"
export CARGO_TARGET_DIR="$PWD/riftbound-rs/target"
(cd riftbound-rs && cargo build --profile fast -p rb-py)
test -f "$CARGO_TARGET_DIR/fast/librb_py.so"

cat > runs/cloud-env.sh <<EOF
export PATH="\$HOME/.cargo/bin:\$PATH"
. "$PWD/.venv/bin/activate"
export CARGO_TARGET_DIR="$PWD/riftbound-rs/target"
export RB_PY_DLL="$PWD/riftbound-rs/target/fast/librb_py.so"
export PYTHONPATH="$PWD/python"
EOF
. runs/cloud-env.sh

echo "== tests"
(cd python && python -m unittest rift.test_ppo rift.test_search 2>&1 | tail -3)
echo "== ready: source runs/cloud-env.sh"
