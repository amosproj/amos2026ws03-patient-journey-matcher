#!/bin/bash
# SPDX-FileCopyrightText: 2026 Mohamad Munir Adas <munir.adas@fau.de>
# SPDX-License-Identifier: MIT
#
# Sets up the GPU VM next to the matcher VM on a fresh Debian 13 VM with a GPU flavour: the NVIDIA
# driver, uv and this repository. Paste it as the customization script when you launch the VM, or
# run it there with sudo. It is safe to run again. See Documentation/build-deploy/deployment.md.
set -euo pipefail

APP_USER=debian
APP_DIR=/opt/patient-journey-matcher
REPO_URL=https://github.com/amosproj/amos2026ws03-patient-journey-matcher.git
MATCHER_ADDRESS=172.17.72.205
LOG=/var/log/gpu-setup.log

# As a customization script, cloud-init also copies the output to the instance log of the dashboard.
exec > >(tee -a "$LOG") 2>&1
step() { echo "=== gpu-setup: $* ==="; }

step "packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
# The driver is built for every kernel with headers, so the headers of new kernels come with them.
apt-get install -y -q ca-certificates curl git make tmux nvtop "linux-headers-$(uname -r)" linux-headers-cloud-amd64

step "nvidia driver"
# Debian's own driver is too old for Blackwell GPUs, so it comes from NVIDIA's repository.
if [ ! -f /usr/share/keyrings/cuda-archive-keyring.gpg ]; then
  curl -fsSL -o /tmp/cuda-keyring.deb \
    https://developer.download.nvidia.com/compute/cuda/repos/debian13/x86_64/cuda-keyring_1.1-1_all.deb
  dpkg -i /tmp/cuda-keyring.deb
  apt-get update -q
fi
apt-get install -y -q nvidia-open

step "uv"
command -v uv >/dev/null || curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR=/usr/local/bin UV_NO_MODIFY_PATH=1 sh

step "repository"
install -d -o "$APP_USER" -g "$APP_USER" "$APP_DIR"
[ -d "$APP_DIR/.git" ] || sudo -u "$APP_USER" git clone "$REPO_URL" "$APP_DIR"

step "matcher address"
grep -q " matcher$" /etc/hosts || echo "$MATCHER_ADDRESS matcher" >>/etc/hosts

step "check"
modprobe nvidia
nvidia-smi
echo "gpu-setup: done"
