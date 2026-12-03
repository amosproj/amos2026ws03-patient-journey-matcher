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
LOG=/var/log/gpu-setup.log

# As a customization script, cloud-init also copies the output to the instance log of the dashboard.
exec > >(tee -a "$LOG") 2>&1
step() { echo "=== gpu-setup: $* ==="; }

step "packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
# The driver is built for every kernel with headers, so the headers of new kernels come with them.
apt-get install -y -q ca-certificates curl git make tmux nvtop cmake g++ "linux-headers-$(uname -r)" linux-headers-cloud-amd64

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
# Speech-to-text has no service: the transcription job on the matcher VM runs this command for
# each audio file, `ssh gpu matcher-transcribe <model> < audio`.
cat > /usr/local/bin/matcher-transcribe <<SCRIPT
#!/bin/sh
exec $GPU_DIR/speech/bin/python $APP_DIR/scripts/transcribe.py "\$@"
SCRIPT
chmod 755 /usr/local/bin/matcher-transcribe
systemctl daemon-reload
systemctl enable matcher-models.service
systemctl restart matcher-models.service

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
as_app "$GPU_DIR/speech/bin/python" -c 'from pywhispercpp.model import Model; print(Model.system_info())' | grep -q CUDA \
  || echo "=== gpu-setup: SPEECH-TO-TEXT IS NOT BUILT FOR THE GPU ==="
echo "gpu-setup: done"
