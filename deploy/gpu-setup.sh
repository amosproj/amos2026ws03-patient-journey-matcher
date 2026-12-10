#!/bin/bash
# SPDX-FileCopyrightText: 2026 Mohamad Munir Adas <munir.adas@fau.de>
# SPDX-License-Identifier: MIT
#
# Sets up the GPU VM next to the matcher VM on a fresh Debian 13 VM with a GPU flavour: the NVIDIA
# driver, uv, this repository and the local models on the GPU. Paste it as the customization
# script when you launch the VM, or run it there with sudo. It is safe to run again, and brings
# the VM to the newest `main`. See Documentation/build-deploy/deployment.md.
set -euo pipefail

APP_USER=debian
APP_DIR=/opt/patient-journey-matcher
GPU_DIR=/opt/matcher-gpu
REPO_URL=https://github.com/amosproj/amos2026ws03-patient-journey-matcher.git
MATCHER_ADDRESS=172.17.72.205
# NVIDIA's compiler and libraries: not newer than the CUDA version that nvidia-smi names. PyTorch
# has one build for each major version.
CUDA=13-5
TORCH_INDEX=https://download.pytorch.org/whl/cu130
# The document classifier (research/document-classes.md): Kev at a fixed commit, its weights at a
# fixed Hugging Face revision, and the kernels it was measured with, in the versions that work with
# the PyTorch 2.8 of Kev's lockfile.
KEV_COMMIT=8a7112ba714dabcf36c3ea76c31088f55c023ac6
KEV_MODEL=jaredpalmer/kev-9b@db029f08b290afd9fee4aa4bbcd9ae48602d1eb0
CAUSAL_CONV1D=https://github.com/Dao-AILab/causal-conv1d/releases/download/v1.7.0/causal_conv1d-1.7.0%2Bcu12torch2.8cxx11abiTRUE-cp313-cp313-linux_x86_64.whl
LOG=/var/log/gpu-setup.log

# As a customization script, cloud-init also copies the output to the instance log of the dashboard.
exec > >(tee -a "$LOG") 2>&1
step() { echo "=== gpu-setup: $* ==="; }

step "packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
# The driver is built for every kernel with headers, so the headers of new kernels come with them.
# python3-dev: Triton compiles Kev's kernels with the headers of the system's Python.
apt-get install -y -q ca-certificates curl git make tmux nvtop cmake g++ python3-dev "linux-headers-$(uname -r)" linux-headers-cloud-amd64

step "nvidia driver and compiler"
# Debian's own driver is too old for Blackwell GPUs, so it comes from NVIDIA's repository.
if [ ! -f /usr/share/keyrings/cuda-archive-keyring.gpg ]; then
  curl -fsSL -o /tmp/cuda-keyring.deb \
    https://developer.download.nvidia.com/compute/cuda/repos/debian13/x86_64/cuda-keyring_1.1-1_all.deb
  dpkg -i /tmp/cuda-keyring.deb
  apt-get update -q
fi
apt-get install -y -q nvidia-open
# What llama.cpp and whisper.cpp need to be compiled for the GPU, not the whole toolkit.
apt-get install -y -q --no-install-recommends \
  "cuda-nvcc-$CUDA" "cuda-cudart-dev-$CUDA" "libcublas-dev-$CUDA" "cuda-nvml-dev-$CUDA"

step "uv"
command -v uv >/dev/null || curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR=/usr/local/bin UV_NO_MODIFY_PATH=1 sh

step "repository"
install -d -o "$APP_USER" -g "$APP_USER" "$APP_DIR" "$GPU_DIR"
as_app() { sudo -u "$APP_USER" -H env PATH="/usr/local/cuda/bin:$PATH" "$@"; }
if [ -d "$APP_DIR/.git" ]; then
  as_app git -C "$APP_DIR" pull --ff-only
else
  as_app git clone "$REPO_URL" "$APP_DIR"
fi

step "matcher address"
grep -q " matcher$" /etc/hosts || echo "$MATCHER_ADDRESS matcher" >>/etc/hosts

step "local models with gpu builds"
# The packages of the two workers as their lockfiles pin them, but three in GPU builds: PyTorch's
# CUDA build, and llama.cpp and whisper.cpp compiled here, which takes ten minutes the first time.
# They use NVIDIA's CUDA libraries, which are not open source and are on this VM only.
locked() { as_app uv export --quiet --frozen --no-hashes --script "$APP_DIR/scripts/$1" "${@:2}"; }
pinned() { locked "$1" | sed -n "/^$2==/{s/^$2==\([0-9.]*\).*/\1/p;q}"; }
environment() { # NAME SCRIPT PACKAGE...: the locked packages of SCRIPT without PACKAGE...
  local name=$1 script=$2 package without=()
  shift 2
  for package in "$@"; do without+=(--no-emit-package "$package"); done
  as_app uv venv --quiet --allow-existing --python 3.12 "$GPU_DIR/$name"
  locked "$script" "${without[@]}" | as_app uv pip install --quiet --python "$GPU_DIR/$name" -r -
}
environment worker semantic.py torch llama-cpp-python
as_app uv pip install --quiet --python "$GPU_DIR/worker" --index-url "$TORCH_INDEX" \
  "torch==$(pinned semantic.py torch)"
as_app env CMAKE_ARGS=-DGGML_CUDA=on uv pip install --quiet --python "$GPU_DIR/worker" \
  --no-binary llama-cpp-python "llama-cpp-python==$(pinned semantic.py llama-cpp-python)"
environment speech transcribe.py pywhispercpp
as_app env GGML_CUDA=1 uv pip install --quiet --python "$GPU_DIR/speech" \
  --no-binary pywhispercpp "pywhispercpp==$(pinned transcribe.py pywhispercpp)"

step "document classifier"
# Kev's own lockfile in an environment of its own, on the system's Python 3.13. The sync puts back
# the Triton of the lockfile, so the kernels are installed after it on every run.
[ -d "$GPU_DIR/kev/.git" ] || as_app git clone -q https://github.com/jaredpalmer/kev "$GPU_DIR/kev"
as_app git -C "$GPU_DIR/kev" fetch -q origin
as_app git -C "$GPU_DIR/kev" checkout -q "$KEV_COMMIT"
as_app env UV_PROJECT_ENVIRONMENT="$GPU_DIR/classifier" uv sync --quiet --frozen --extra serve \
  --python /usr/bin/python3.13 --project "$GPU_DIR/kev"
as_app uv pip install --quiet --python "$GPU_DIR/classifier" "flash-linear-attention==0.5.2" "triton==3.7.1"
as_app uv pip install --quiet --python "$GPU_DIR/classifier" --no-deps "$CAUSAL_CONV1D"

step "local models as a service"
# The encoders and the summary model, kept on the GPU. They answer on this VM only: the matcher VM
# reaches them through its tunnel (deploy/vm-setup.sh). The first start downloads the models.
# Settings such as SUMMARY_MODEL go into .env, as on the matcher VM.
cat > /etc/systemd/system/matcher-models.service <<UNIT
[Unit]
Description=Patient Journey Matcher local models on the GPU
After=network-online.target
Wants=network-online.target

[Service]
User=$APP_USER
WorkingDirectory=$APP_DIR
EnvironmentFile=-$APP_DIR/.env
ExecStart=$GPU_DIR/worker/bin/python scripts/semantic.py --prepare --summaries
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
UNIT
# Kev-9B for the document classes, next to the other models (about 27 GB of the GPU). It answers
# like Jev's API on this VM only; the matcher VM reaches it through its tunnel. The first start
# downloads the model. Not `uv run`: it would sync the environment back to the lockfile.
cat > /etc/systemd/system/matcher-classifier.service <<UNIT
[Unit]
Description=Patient Journey Matcher document classifier on the GPU
After=network-online.target
Wants=network-online.target

[Service]
User=$APP_USER
WorkingDirectory=$GPU_DIR/kev
# A document over Kev's 65,536 tokens is read up to there instead of refused.
Environment=PYTHONUNBUFFERED=1 KEV_TRUNCATE_STATES=1
ExecStart=$GPU_DIR/classifier/bin/python -m kev.serve --run $KEV_MODEL --port 8009 --device cuda
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
UNIT
# Speech-to-text has no service: the transcription job on the matcher VM runs this command for
# each audio file, `ssh gpu matcher-transcribe <model> < audio`.
cat > /usr/local/bin/matcher-transcribe <<SCRIPT
#!/bin/sh
exec $GPU_DIR/speech/bin/python $APP_DIR/scripts/transcribe.py "\$@"
SCRIPT
chmod 755 /usr/local/bin/matcher-transcribe
systemctl daemon-reload
systemctl enable matcher-models.service matcher-classifier.service
systemctl restart matcher-models.service matcher-classifier.service

step "check"
modprobe nvidia
nvidia-smi
# A build without the GPU would run on the processor and look the same, so both are asked.
for _ in $(seq 1 300); do
  curl -s -o /dev/null http://127.0.0.1:8766/health && break
  sleep 2
done
health=$(curl -s http://127.0.0.1:8766/health || true)
echo "$health"
case $health in
  *'"device": "cuda"'*'"device": "gpu"'*) ;;
  *) echo "=== gpu-setup: THE LOCAL MODELS DO NOT RUN ON THE GPU, see journalctl -u matcher-models ===" ;;
esac
# Without its kernels Kev still answers, but at a third of the speed. Triton compiles them at the
# first question, so the check asks one.
for _ in $(seq 1 600); do
  curl -s -o /dev/null http://127.0.0.1:8009/v1/models && break
  sleep 2
done
question='{"model": "kev-9b", "state": "Title: Lung cancer screening", "questions": {"topic": {"type": "choice", "instructions": "Which topic?", "criteria": {"Lung cancer": "", "Asthma": ""}}}}'
if ! curl -sf -o /dev/null -H "Content-Type: application/json" -d "$question" http://127.0.0.1:8009/v1/systemone; then
  echo "=== gpu-setup: THE DOCUMENT CLASSIFIER DOES NOT ANSWER, see journalctl -u matcher-classifier ==="
elif journalctl -u matcher-classifier --since "-30 min" | grep -i "falling back\|kernels off" >/dev/null; then
  echo "=== gpu-setup: THE DOCUMENT CLASSIFIER RUNS WITHOUT ITS KERNELS, see journalctl -u matcher-classifier ==="
fi
as_app "$GPU_DIR/speech/bin/python" -c 'from pywhispercpp.model import Model; print(Model.system_info())' | grep -q CUDA \
  || echo "=== gpu-setup: SPEECH-TO-TEXT IS NOT BUILT FOR THE GPU ==="
echo "gpu-setup: done"
