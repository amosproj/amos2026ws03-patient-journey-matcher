#!/bin/bash
# SPDX-FileCopyrightText: 2026 Mohamad Munir Adas <munir.adas@fau.de>
# SPDX-License-Identifier: MIT
#
# Sets up the Patient Journey Matcher on a fresh Debian 13 VM. Paste it as the customization
# script when you launch the VM, or run it there with sudo. It is safe to run again.
# See Documentation/build-deploy/deployment.md.
set -euo pipefail

APP_DIR=/opt/patient-journey-matcher
# The services run as the owner of the repository folder: debian on a new VM, and on a server of
# your own the login user that made the folder. APP_USER=<user> names another.
APP_USER=${APP_USER:-$(stat -c %U "$APP_DIR" 2>/dev/null || echo debian)}
REPO_URL=https://github.com/amosproj/amos2026ws03-patient-journey-matcher.git
LOG=/var/log/matcher-setup.log

# As a customization script, cloud-init also copies the output to the instance log of the dashboard.
exec > >(tee -a "$LOG") 2>&1
step() { echo "=== matcher-setup: $* ==="; }

step "packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q ca-certificates curl git make openssl

step "docker"
command -v docker >/dev/null || curl -fsSL https://get.docker.com | sh
usermod -aG docker "$APP_USER"

step "node 24 and pnpm 12"
if ! command -v node >/dev/null; then
  curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
  apt-get install -y -q nodejs
fi
command -v pnpm >/dev/null || npm install -g pnpm@12

step "uv"
command -v uv >/dev/null || curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR=/usr/local/bin UV_NO_MODIFY_PATH=1 sh

step "repository"
mkdir -p "$APP_DIR"
chown "$APP_USER": "$APP_DIR"
as_app() { sudo -u "$APP_USER" -H "$@"; }
if [ -d "$APP_DIR/.git" ]; then
  # A checked-out tag stays, such as the release that a database dump was made with.
  if as_app git -C "$APP_DIR" symbolic-ref -q HEAD >/dev/null; then
    as_app git -C "$APP_DIR" pull --ff-only
  fi
else
  as_app git clone "$REPO_URL" "$APP_DIR"
fi
if [ ! -f "$APP_DIR/.env" ]; then
  as_app sed "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$(openssl rand -hex 16)/" "$APP_DIR/.env.example" \
    | as_app tee "$APP_DIR/.env" >/dev/null
  chmod 600 "$APP_DIR/.env"
fi
# API keys of the crawlers, filled in by hand (Documentation/build-deploy/deployment.md#scheduled-crawls)
[ -f "$APP_DIR/crawler/.env" ] || as_app install -m 600 "$APP_DIR/crawler/.env.example" "$APP_DIR/crawler/.env"

step "database, build and tests"
# sg: the docker group of this user is not active in this shell yet.
as_app sg docker -c "make -C $APP_DIR db"
as_app sg docker -c "cd $APP_DIR && docker compose --profile crawler build"
as_app make -C "$APP_DIR" build
as_app make -C "$APP_DIR" test || echo "=== matcher-setup: TESTS FAILED, see above ==="

# With a GPU VM (Documentation/build-deploy/deployment.md#the-gpu-vm), named `gpu` in the SSH
# configuration of $APP_USER, the local models run there instead of on the processors of this VM.
gpu=""
if grep -qs '^Host gpu$' "/home/$APP_USER/.ssh/config"; then gpu=yes; fi
# Semantic matching needs an encoder for every query, so it is on with a GPU VM: with the default
# encoders of the model catalog, as the GPU VM loads them, and the first of them for matching.
# A SEMANTIC_MODEL in .env wins over this line.
semantic=""
if [ -n "$gpu" ]; then
  encoders=$(as_app node -p "require('$APP_DIR/matcher/models/models.json').encoders.default.join(',')")
  semantic="Environment=SEMANTIC_MODEL=${encoders%%,*} SEMANTIC_MODELS=$encoders"
fi

step "mcp server as a service"
cat > /etc/systemd/system/matcher-mcp.service <<UNIT
[Unit]
Description=Patient Journey Matcher MCP server
After=docker.service
Wants=docker.service

[Service]
User=$APP_USER
WorkingDirectory=$APP_DIR
$semantic
ExecStart=/usr/bin/make start
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable matcher-mcp.service
systemctl restart matcher-mcp.service

step "transcription job as a service"
# Speech-to-text for podcast audio without a transcript. It runs all the time and reads as many
# files at once as the debug UI sets: none until someone sets a number there. CPUWeight=idle:
# it gets processor time only while no other service or container wants it. A process over
# the memory limit is ended alone; the job tries its file again later. With a GPU VM, the job
# sends each file there (deploy/gpu-setup.sh) instead of reading it here. ServerAliveInterval: a
# GPU VM that is gone ends the call within a minute, not only with the job's time limit of an hour.
whisper_command=""
if [ -n "$gpu" ]; then
  whisper_command='Environment="WHISPER_COMMAND=ssh -o BatchMode=yes -o ServerAliveInterval=15 gpu matcher-transcribe"'
fi
cat > /etc/systemd/system/matcher-transcribe.service <<UNIT
[Unit]
Description=Patient Journey Matcher speech-to-text for podcast audio
After=docker.service
Wants=docker.service

[Service]
User=$APP_USER
WorkingDirectory=$APP_DIR
Environment=WHISPER_MODEL=small.en
$whisper_command
ExecStart=/usr/bin/make transcribe
Restart=on-failure
RestartSec=30
CPUWeight=idle
IOSchedulingClass=idle
MemoryMax=50%
OOMPolicy=continue

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable matcher-transcribe.service
systemctl restart matcher-transcribe.service

if [ -n "$gpu" ]; then
  step "tunnel to the local models on the gpu vm"
  # The encoders and the summary model answer on the GPU VM only. Through this tunnel they are
  # at 127.0.0.1:8766 here, where the matcher looks for its encoder: no setting is needed, and no
  # text of a patient journey crosses the network unencrypted. The document classifier is at
  # 127.0.0.1:8009, where `make classify` looks for it. The tunnel waits for the port
  # while an encoder of this VM holds it.
  cat > /etc/systemd/system/matcher-gpu.service <<UNIT
[Unit]
Description=Tunnel to the local models on the GPU VM
After=network-online.target
Wants=network-online.target

[Service]
User=$APP_USER
ExecStart=/usr/bin/ssh -N -o BatchMode=yes -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 -L 127.0.0.1:8766:127.0.0.1:8766 -L 127.0.0.1:8009:127.0.0.1:8009 gpu
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
UNIT
  systemctl daemon-reload
  systemctl enable matcher-gpu.service
  systemctl restart matcher-gpu.service
fi

step "timers: crawls, index, backup, cleanup"
# timer NAME CALENDAR UNIT DESCRIPTION, added to timers. Persistent: runs missed while the VM was off start at boot.
timer() {
  cat > "/etc/systemd/system/$1.timer" <<UNIT
[Unit]
Description=$4

[Timer]
OnCalendar=$2
Persistent=true
Unit=$3

[Install]
WantedBy=timers.target
UNIT
  timers+=("$1.timer")
}

# One run of crawler-<source> from compose.yaml; stdout only repeats the stored documents, the
# summary and the errors on stderr go to the journal.
# Stopping the unit ends the docker client, not the container. So the container has a fixed
# name: a start removes one that was left behind, and a stop sends it Ctrl+C, on which the
# crawler stores what it has (killed after 120 s). 130 is the exit code of a stopped client and
# of a stopped crawler: no failure.
cat > /etc/systemd/system/crawler@.service <<UNIT
[Unit]
Description=Crawl %i (Documentation/build-deploy/deployment.md)
After=docker.service
Wants=docker.service

[Service]
Type=oneshot
User=$APP_USER
WorkingDirectory=$APP_DIR
ExecStartPre=-/bin/sh -c '/usr/bin/docker rm -f crawler-%i >/dev/null 2>&1'
ExecStart=/usr/bin/docker compose run --rm --build -T --name crawler-%i crawler-%i
ExecStopPost=-/bin/sh -c '/usr/bin/docker stop -s INT -t 120 crawler-%i >/dev/null 2>&1'
TimeoutStopSec=150
SuccessExitStatus=130
StandardOutput=null
StandardError=journal
UNIT
# Daily in UTC, a few minutes apart; PubMed in NCBI's off-peak hours (21:00-05:00 US Eastern);
# arXiv after its nightly update, which follows the announcements at 20:00 US Eastern (records
# that change while the feed is read can shift its pages), and after midnight US Eastern, when
# its manual says the search API gets the new papers.
for entry in pubmed=03:00 arxiv=05:30 zenodo=00:10 youtube=00:30 podcast=00:20; do
  name=${entry%%=*}
  timer "crawler-$name" "*-*-* ${entry#*=}:00 UTC" "crawler@$name.service" "Daily $name crawl"
done
# Weekly, at the weekend and away from the nightly PubMed run, which shares the NCBI key.
timer crawler-pubmed-refresh "Sun *-*-* 12:00:00 UTC" crawler@pubmed-refresh.service "Weekly PubMed refresh"

cat > /etc/systemd/system/matcher-index.service <<UNIT
[Unit]
Description=Patient Journey Matcher index update
After=docker.service
Wants=docker.service

[Service]
Type=oneshot
User=$APP_USER
WorkingDirectory=$APP_DIR
ExecStart=/usr/bin/make index
UNIT
timer matcher-index "*-*-* 06:00:00 UTC" matcher-index.service "Daily index update after the crawls"

if [ -n "$gpu" ]; then
  # The AI index has a run of its own: on the GPU it takes minutes, and it must not wait for the
  # full texts that `make index` reads before it, for days after a large crawl.
  cat > /etc/systemd/system/matcher-index-ai.service <<UNIT
[Unit]
Description=Patient Journey Matcher AI index update
After=docker.service matcher-gpu.service
Wants=docker.service matcher-gpu.service

[Service]
Type=oneshot
User=$APP_USER
WorkingDirectory=$APP_DIR
$semantic
ExecStart=/usr/bin/make index APPROACHES=ai_summary
UNIT
  timer matcher-index-ai "*-*-* 06:10:00 UTC" matcher-index-ai.service "Daily AI index update after the crawls"

  # The document classes of the new documents (research/document-classes.md#classification-job-and-routing).
  # The first run classifies the whole table; a run that is still going is not started again.
  cat > /etc/systemd/system/matcher-classes.service <<UNIT
[Unit]
Description=Patient Journey Matcher document classes
After=docker.service matcher-gpu.service
Wants=docker.service matcher-gpu.service

[Service]
Type=oneshot
User=$APP_USER
WorkingDirectory=$APP_DIR
ExecStart=/usr/bin/make classify
UNIT
  timer matcher-classes "*-*-* 06:20:00 UTC" matcher-classes.service "Daily document classes after the crawls"
fi

install -d -o "$APP_USER" -m 700 /var/backups/matcher
cat > /etc/systemd/system/matcher-backup.service <<UNIT
[Unit]
Description=Patient Journey Matcher database backup
After=docker.service
Wants=docker.service

[Service]
Type=oneshot
User=$APP_USER
ExecStart=/bin/bash $APP_DIR/deploy/backup-db.sh
UNIT
timer matcher-backup "*-*-* 23:00:00 UTC" matcher-backup.service "Nightly database backup"

# The nightly --build leaves the replaced crawler images behind.
cat > /etc/systemd/system/matcher-prune.service <<UNIT
[Unit]
Description=Remove unused Docker images and old build cache
After=docker.service
Wants=docker.service

[Service]
Type=oneshot
User=$APP_USER
ExecStart=/usr/bin/docker image prune -f
ExecStart=/usr/bin/docker builder prune -f --filter until=168h
UNIT
timer matcher-prune "Sun *-*-* 23:30:00 UTC" matcher-prune.service "Weekly Docker cleanup"

systemctl daemon-reload
systemctl enable "${timers[@]}"
systemctl restart "${timers[@]}"

step "check"
for _ in $(seq 1 60); do
  curl -s -o /dev/null http://127.0.0.1:3000/mcp && break
  sleep 2
done
systemctl is-active matcher-mcp.service || true
curl -s -X POST http://127.0.0.1:3000/mcp \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | head -c 600 || true
echo
systemctl list-timers "${timers[@]}" --no-pager || true
step "done, the server runs; the crawlers start tonight (Documentation/build-deploy/deployment.md#scheduled-crawls)"
