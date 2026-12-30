# Deployment on the FAU Compute Cloud

The matcher runs on one VM in our project of the [FAU Compute Cloud](https://cc.rrze.de) (CC), an OpenStack cloud of the RRZE. The VM runs the same commands as a developer machine ([build and run](build.md)): the database and the crawlers in Docker, the MCP server as a service, and timers for the crawls and the index.

## The VM

| | |
|---|---|
| CC project | `amos2026ws04` |
| Name | `matcher` |
| Address | `172.17.72.205`, reachable only inside the FAU network or with [eduVPN](https://www.anleitungen.rrze.fau.de/internet-zugang/vpn/) |
| Image | Debian 13 |
| Size | Flavour `SCS-16V-32` (16 vCPUs, 32 GB RAM), 700 GB volume |
| Login user | `debian` |
| Repository on the VM | `/opt/patient-journey-matcher` |
| MCP server | Service `matcher-mcp`, `http://127.0.0.1:3000/mcp` on the VM |
| Database | Docker container `amos-postgres`, `127.0.0.1:5432` on the VM |
| Crawlers and index | Timers `crawler-<source>` and `matcher-index`, see [scheduled crawls](#scheduled-crawls) |
| Speech-to-text | Service `matcher-transcribe`, see [transcription](#transcription) |
| Backups | `/var/backups/matcher`, see [backups and cleanup](#backups-and-cleanup) |

Our quota is 50 vCPUs, 146.5 GB RAM and 2000 GB volume storage.

## The GPU VM

A second VM has the GPU. The local models run on it: the encoders of [semantic matching](../../matcher/README.md#semantic-matching), the reranker, the model that writes the summaries, the [document classifier](../../research/document-classes.md) and speech-to-text.

| | |
|---|---|
| Name | `gpu` |
| Address | `172.17.66.139`; on the matcher VM simply `gpu` (`ssh gpu`), and the matcher VM is `matcher` there |
| Image | Debian 13 |
| Size | Flavour `SCS-8V-96-80n_GNb-1-96` (8 vCPUs, 96 GB RAM, one NVIDIA RTX PRO 6000 with 96 GB), 1290 GB volume |
| Login user | `debian`, with the same SSH keys as the matcher VM |
| Repository on the VM | `/opt/patient-journey-matcher` |
| Encoders, reranker and summaries | Service `matcher-models`, `http://127.0.0.1:8766` on the VM |
| Document classifier | Service `matcher-classifier`: Kev-9B, `http://127.0.0.1:8009` on the VM, about 27 GB of the GPU |
| Speech-to-text | Command `matcher-transcribe`, which the [transcription job](#transcription) of the matcher VM runs for each audio file |

Both VMs are in the security group `default`, so they reach each other on every port. Log in from the matcher VM with `ssh gpu`, or directly with `ssh debian@172.17.66.139` over eduVPN. A new SSH key goes on both VMs.

**How the matcher VM uses it.** [`deploy/vm-setup.sh`](../../deploy/vm-setup.sh) connects the two when the SSH configuration of `debian` names the host `gpu`. The service `matcher-gpu` is an SSH tunnel: the models of the GPU VM answer at `127.0.0.1:8766` of the matcher VM, where the matcher looks for its encoder, and the document classifier at `127.0.0.1:8009`, where `make classify` looks for it. So it needs no setting, and no text of a patient journey crosses the network unencrypted. The transcription job sends each audio file with `ssh gpu matcher-transcribe`. The MCP server then offers semantic matching (`algorithm: "ai_summary"`) with the first default encoder of the [model catalog](../../matcher/models/models.json), and the timer `matcher-index-ai` brings the AI index of the default encoders up to date every day. It runs apart from `make index`, whose full texts can take days; `sudo systemctl start --no-block matcher-index-ai` runs it now, and the debug UI builds the index under Index › AI too. The MCP server writes summaries once the root `.env` has `SUMMARY_URL=http://127.0.0.1:8766` ([settings](../../.env.example)). Do not run `make index-ai` on the matcher VM: it starts an encoder of its own on the processors there.

**The models choose the GPU themselves.** Without one, or with one that is full, they run on the processors of their VM, many times slower. The vectors are the same as on a processor, so an index built there stays valid.

| Task | Command |
|---|---|
| Device of the models | `curl -s http://127.0.0.1:8766/health` on either VM: `"device": "cuda"` for the encoders and `"gpu"` for the summaries; the debug UI shows it under Index › AI |
| Load of the GPU | `nvidia-smi`, or `nvtop` |
| State and log of the models | `systemctl status matcher-models`, `journalctl -u matcher-models -f`; the classifier: `matcher-classifier` |
| State of the tunnel, on the matcher VM | `systemctl status matcher-gpu` |
| Update to the newest `main` | `cd /opt/patient-journey-matcher && git pull && sudo bash deploy/gpu-setup.sh` |
| Run another [model of the catalog](../../matcher/README.md#semantic-matching) | Name it in `/opt/patient-journey-matcher/.env` on the GPU VM (`SEMANTIC_MODELS`, `SUMMARY_MODEL`), then `sudo systemctl restart matcher-models`: the start downloads it. The matcher VM needs the same `SUMMARY_MODEL` in its `.env`, and `SEMANTIC_MODEL` and `SEMANTIC_MODELS` there to match and index with another encoder |
| Turn on the [reranker](../../matcher/README.md#semantic-matching) | Set `RERANK_MODEL` in `/opt/patient-journey-matcher/.env` on both VMs, then `sudo systemctl restart matcher-models` on the GPU VM, whose start downloads the model, and `sudo systemctl restart matcher-mcp` on the matcher VM, whose server then offers `algorithm: "graph_keyword_rerank"` and `"ai_summary_rerank"` |

- **Update both VMs together.** The models refuse the requests of a matcher with other model settings.
- **The tunnel needs port 8766 of the matcher VM.** While an encoder that was started there holds it, such as one of the debug UI, the tunnel waits: stop that encoder.
- **A GPU that fails while the models run** is not replaced by the processors: restart `matcher-models`.
- **While the GPU VM is down,** the transcription job waits and keeps trying, summaries are not available, and `ai_summary` and `ai_summary_rerank` answer with the results of `keyword`. An encoder started in the debug UI of the matcher VM takes over on its processors.
- **NVIDIA's driver and CUDA libraries are not open source.** They are on the GPU VM only; no lockfile names them, and without them everything runs on processors.
- **The document classifier is not in our lockfiles.** [`deploy/gpu-setup.sh`](../../deploy/gpu-setup.sh) installs Kev at a fixed commit with Kev's own lockfile, pins Kev-9B's weights to a fixed Hugging Face revision, and pins its kernels there: flash-linear-attention 0.5.2 and Triton 3.7.1 (MIT), causal-conv1d 1.7.0 (BSD-3-Clause). Kev and the weights of Kev-9B are Apache-2.0. Without its kernels Kev answers at a third of the speed; the setup says so at the end.
- **While the classifier is down,** `make classify` stops after the first batch, and the documents are classified by a later run.

## Get access

To log in to the VM you need eduVPN and your SSH key on the VM. You do not need the cloud dashboard for that.

1. Install [eduVPN](https://www.anleitungen.rrze.fau.de/internet-zugang/vpn/) and connect with your FAU login.
2. If you have no SSH key yet, create one. Press Enter for the default file name:

   ```sh
   ssh-keygen -t ed25519
   ```

3. Print your public key and send it to a developer who already has access, for example in Slack. The public key is not a secret. Never send the file without `.pub`.

   ```sh
   cat ~/.ssh/id_ed25519.pub
   ```

4. That developer adds the line on the VM:

   ```sh
   echo 'ssh-ed25519 AAAA... name' >> ~/.ssh/authorized_keys
   ```

5. Log in: `ssh debian@172.17.72.205`

**Accounts.** Everyone logs in as the same user `debian`, which may use `sudo`. There are no personal accounts on the VM. To take access away from someone, delete their line from `/home/debian/.ssh/authorized_keys`.

**Cloud dashboard.** You only need [cc.rrze.de](https://cc.rrze.de) to launch, resize or delete VMs and to read the boot log. Log in with FAU SSO and switch to the project `amos2026ws04` in the top left corner. If the project is missing, ask the Scrum Master to add your CC account. A key pair in the dashboard only works for VMs you launch yourself, not for the existing VM.

## Use the server

The MCP server has no authentication yet, so it listens on `127.0.0.1` of the VM only. Open a tunnel to use it from your machine:

```sh
ssh -L 3000:127.0.0.1:3000 debian@172.17.72.205
```

Then `http://127.0.0.1:3000/mcp` on your machine is the server on the VM, and the MCP Inspector commands from [try it](../user/mcp-interface.md#try-it) work unchanged.

On the VM:

| Task | Command |
|---|---|
| State of the server | `systemctl status matcher-mcp` |
| Log of the server | `journalctl -u matcher-mcp -f` |
| Restart the server | `sudo systemctl restart matcher-mcp` |
| Update to the newest `main` | `cd /opt/patient-journey-matcher && git pull && sudo bash deploy/vm-setup.sh` |
| Log of the setup | `/var/log/matcher-setup.log` |

**Debug UI.** Two [debug UIs](../../debug/README.md) run on the VM: `matcher-debug` on port 8765 with the full database and `matcher-debug-benchmark` on port 8767 with the [benchmark snapshot](../../research/benchmark-dataset.md#corpus-snapshot). One tunnel opens both, at `http://127.0.0.1:8765` and `http://127.0.0.1:8767`:

```sh
ssh -N -L 8765:127.0.0.1:8765 -L 8767:127.0.0.1:8767 debian@172.17.72.205
```

An update does not restart them: run `sudo systemctl restart matcher-debug matcher-debug-benchmark` after it. A reboot stops them; start them again on the VM:

```sh
# full database, port 8765
sudo systemd-run --unit matcher-debug --uid debian --working-directory /opt/patient-journey-matcher make debug
# benchmark snapshot, port 8767: the database URL of crawler/.env with the database benchmark_v1
sudo systemd-run --unit matcher-debug-benchmark --uid debian --working-directory /opt/patient-journey-matcher \
  bash -c 'DATABASE_URL=$(grep ^DATABASE_URL= crawler/.env | cut -d= -f2- | sed s#/patient_journey_matcher#/benchmark_v1#) exec make debug PORT=8767'
```

## Scheduled crawls

Every night a systemd timer starts one crawler container per data source (`crawler-<source>` in [`compose.yaml`](../../compose.yaml)), and in the morning `make index` adds the new documents to the indexes. Each run goes through the topics one after another, stores each when it is done and continues from that topic's last successful run (`--since auto`, see [crawler](../../crawler/README.md#run)). A topic without one, as on a new VM or with a new topic file, is crawled without a date. `--max-results` caps every query, channel or feed in every run, so it also sets the size of this first crawl. Any successful run counts, even a small one such as that of `make seed`, and a query, channel or feed added to a topic later starts from the topic's last run. To fill in such a topic, crawl it once without a date and with the results per run below (see the tasks).

arXiv is harvested instead (`arxiv-harvest`): each run reads the papers that arXiv added or changed since the last run and keeps those with a term of a topic, so it needs no results per query. On a new VM and after a new topic file it reads all of arXiv again, month by month. A month that failed is read again by the next run, as is the rest of a run that stopped. Terms added to a topic count from then on; to fill them in, harvest the topic once without a date (see the tasks).

| Source | Starts (UTC) | Results per run | Bound by |
|---|---|---|---|
| PubMed | 03:00 | 50 per query | NCBI: 3 requests/s, 5 with our key; large jobs between 21:00 and 05:00 US Eastern |
| PubMed refresh | Sundays 12:00 | Stored records that may have gained MeSH terms or a PMC full text ([PubMed](../design/sources.md#notes-per-source)) | NCBI like PubMed, so not next to its nightly run |
| arXiv | 05:30 | Every paper added or changed since the last run that has a term of a topic | 1 request every 3 s; the first run reads all of arXiv (3.3 million records) in about four hours. After arXiv's nightly update of the feed and after midnight US Eastern, when the search API gets the new papers according to its manual |
| Zenodo | 00:10 | 25 per query (one page) | 30 searches a minute |
| YouTube | 00:30 | 50 per channel | 10,000 quota units a day. Stored videos expire after 30 days unless a run refreshes them, so it must run at least every 14 days |
| Podcasts | 00:20 | 100 per feed | One request per feed and day |
| Index | 06:00 | New and changed documents | arXiv allows one download every 15 s, so the first index after the first crawl takes days, after the first arXiv harvest about a week |
| AI index | 06:10 | New and changed documents, with a [GPU VM](#the-gpu-vm) only | The encoders of the GPU VM; the documents of a day take minutes |
| Document classes | 06:20 | Documents without classes from the current classifier, with a [GPU VM](#the-gpu-vm) only (`make classify`) | Kev-9B on the GPU VM: the first run classifies the whole table ([estimate](../../research/document-classes.md#classification-job-and-routing)), then the documents of a day take minutes. A run that is still going is not started again |

The PubMed run does not follow references (`--max-depth 0`): on a first crawl it would fetch millions of cited papers. The scheduled arXiv run reads a feed without references, and the other sources have none. The references of PubMed and arXiv papers are crawled [by hand](#crawl-the-cited-papers).

**API keys** go into `/opt/patient-journey-matcher/crawler/.env`, which the setup creates from [`crawler/.env.example`](../../crawler/.env.example). YouTube needs `YOUTUBE_API_KEY`; PubMed should have `NCBI_ENTREZ_EMAIL` and `NCBI_API_KEY`. Without a YouTube key, turn its timer off: `sudo systemctl disable --now crawler-youtube.timer`; an update of the VM turns it on again.

| Task | Command |
|---|---|
| Next and last runs | `systemctl list-timers 'crawler-*' 'matcher-index*' 'matcher-classes*'` |
| Log of a run | `journalctl -u crawler@pubmed`, `journalctl -u matcher-index`, `journalctl -u matcher-classes` |
| Crawl a source now | `sudo systemctl start --no-block crawler@pubmed` |
| Fill in a topic | `cd /opt/patient-journey-matcher && docker compose run --rm --build crawler-pubmed pubmed --topic prostate_cancer --store --max-results 50 --max-depth 0` |
| Fill in a topic on arXiv (about four hours; not next to the nightly arXiv run) | `cd /opt/patient-journey-matcher && docker compose run --rm --build crawler-arxiv arxiv-harvest --topic prostate_cancer --store` |
| Stored runs | `docker exec amos-postgres psql -U amos -d patient_journey_matcher -c 'SELECT source, topics, started_at, ok, inserted FROM crawl_runs ORDER BY id DESC LIMIT 10'` |
| Failed runs | `systemctl --failed` |

### Crawl the cited papers

`crawler-pubmed-references` in [`compose.yaml`](../../compose.yaml) runs every PubMed search again and fetches the papers that at least two search results of a topic cite (`--min-citations 2`); those with a term of that topic are stored. It takes more than a day and is not scheduled:

```sh
sudo systemctl start --no-block crawler@pubmed-references
```

`crawler-arxiv-references` does the same for arXiv (`crawler@arxiv-references`, more than a day), with every cited arXiv paper that has a term of the topic. Its reference lists come from Semantic Scholar, which refuses many requests without `SEMANTIC_SCHOLAR_API_KEY` in `crawler/.env`. arXiv allows one request every three seconds in all, so the nightly arXiv crawl must not run next to it: `sudo systemctl stop crawler-arxiv.timer crawler@arxiv` before, `sudo systemctl start crawler-arxiv.timer` afterwards. An update of the VM starts the timer again.

Both store topic by topic. On `systemctl stop` a crawl finishes the request it is working on and stores what it has of its topic, if that takes under two minutes; a lookup of 100 arXiv papers takes five. After a stop, a crash or a reboot, start the crawl again: it skips the topics that are stored (`--resume`) and goes on with the one it was working on and with those that had a failed request. A crawl that is through skips every topic when it is started again: for a second pass, give it other arguments, such as the day of the first one, `cd /opt/patient-journey-matcher && docker compose run --rm --build crawler-pubmed-references pubmed --all-topics --resume --store --max-results 50 --max-depth 1 --min-citations 2 --since 2026-11-20`. Afterwards the index has to read the new documents.

## Transcription

The service `matcher-transcribe` runs the [transcription job](../design/keyword-matching.md#speech-to-text) all the time (`make transcribe`); how many files it reads at once is set as described there. With [the GPU VM](#the-gpu-vm), it sends each file there (`WHISPER_COMMAND` in the unit) instead of reading it on the processors of the matcher VM.

The unit keeps the job from slowing anything else down: it gets only processor time that no other service or container wants (`CPUWeight=idle`) and at most half of the memory. Its model is the `WHISPER_MODEL` line of the unit in [`deploy/vm-setup.sh`](../../deploy/vm-setup.sh) ([models](../../research/sources/podcasts.md#whisper-models)). An update of the VM or a restart of the database restarts the job, which then reads the files in work again.

| Task | Command |
|---|---|
| State and log | `systemctl status matcher-transcribe`, `journalctl -u matcher-transcribe -f` |
| Set the number without the debug UI | `cd /opt/patient-journey-matcher && make transcribe WORKERS=2`; the service follows |
| Stop at once | `sudo systemctl stop matcher-transcribe`; the files in work are read again after the next start |

## Backups and cleanup

**Backups.** Every night at 23:00 UTC, [`deploy/backup-db.sh`](../../deploy/backup-db.sh) dumps the database to `/var/backups/matcher/matcher-<date>.dump` and keeps the newest 7. The dumps are on the same volume as the database: they help against a broken database or `docker compose down -v`, not against losing the VM. To restore one, stop the timers that write to the database, then:

```sh
docker exec -i amos-postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists' \
  < /var/backups/matcher/matcher-2026-11-20.dump
```

**Cleanup.** Every Sunday at 23:30 UTC, `matcher-prune` removes Docker images that newer builds replaced and build cache older than a week.

| Task | Command |
|---|---|
| Back up now | `sudo systemctl start matcher-backup` |

## Set up a new VM

[`deploy/vm-setup.sh`](../../deploy/vm-setup.sh) does the whole setup: it installs Docker, Node.js 24, pnpm 12 and uv, clones this repository, writes a `.env` with a random database password, starts the database, runs the tests, starts the MCP server and the [transcription job](#transcription) as services and installs the timers for the crawls, the index, the backups and the cleanup.

1. In the dashboard, open **Compute → Instances → Launch Instance**.
2. **Details:** a name. **Source:** image `Debian 13`, create a new volume. **Flavour:** one without a root disk, such as `SCS-4V-8`. **Networks:** `FAU-Intern`. **Key Pair:** your key.
3. **Configuration:** paste the content of `deploy/vm-setup.sh` into **Customisation Script**.
4. Launch. The setup takes a few minutes. Follow it in the **Log** tab of the instance; its last line starts with `=== matcher-setup: done`.

The GPU VM is set up the same way with [`deploy/gpu-setup.sh`](../../deploy/gpu-setup.sh) and the flavour `SCS-8V-96-80n_GNb-1-96`, which only our project can use; it ends with `gpu-setup: done`, after the output of `nvidia-smi` and the device of the models. The script installs NVIDIA's driver, uv, this repository and the local models, with PyTorch, llama.cpp and whisper.cpp in their builds for the GPU; compiling the last two takes about ten minutes the first time. The SSH keys it does not copy: append the matcher VM's `/home/debian/.ssh/authorized_keys` and its `/home/debian/.ssh/id_ed25519.pub` to the new VM's `authorized_keys`, and put the new address into `/etc/hosts` and `~/.ssh/config` (`Host gpu`) on the matcher VM. Log in from there once with `ssh gpu` to accept the new VM's host key: the services do not ask. Then run the update command on the matcher VM, which connects it to the GPU VM.

On a VM that already exists, run the update command from [Use the server](#use-the-server). It pulls before it runs the script, so the newest version of the script runs. It is safe to run again. A crawl that is running goes on with the version it started with; to move it to the new one, restart it (`sudo systemctl restart --no-block crawler@pubmed-references`): it goes on with the topic it was working on.

On a Debian server of your own, make the folder as the login user (`sudo install -d -o "$USER" /opt/patient-journey-matcher`), clone the repository into it and run `sudo bash deploy/vm-setup.sh` there. The services run as the owner of the folder, and a checked-out tag, such as the release that a database dump was made with, stays. The [setup skill](../../.agents/skills/setup-matcher/SKILL.md) leads a coding agent through it, also with a dump.

## Limitations

- **No access from outside the FAU network.** The VM has no public address. AIlixir's app cannot call the server yet; it will with the planned authentication layer ([choices](../design/architecture.md#choices)).
- **The database is empty until the first night.** Then every source crawls all topics for the first time ([scheduled crawls](#scheduled-crawls)).
- **Secrets stay on the VM.** The database password is in `/opt/patient-journey-matcher/.env` and the API keys are in `crawler/.env`, both readable only by `debian`.
