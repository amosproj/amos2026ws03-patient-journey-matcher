---
name: setup-matcher
description: Sets up the Patient Journey Matcher end to end, from the PostgreSQL database and the crawler to the indexes and the MCP server, as a local test on this computer or as a server deployment with deploy/vm-setup.sh, either empty or from a database dump of the team. Use when someone asks to set up, install, deploy or self-host the matcher or its MCP server, or to restore its database from a dump or zip file.
---

# Set up the Patient Journey Matcher

The goal: the MCP server answers `match_journey` with real results. It reads the PostgreSQL database that the crawler fills and the indexer indexes ([README](../../../README.md)). Run the commands in the repository root.

## Rules

- Ask before you install software, run the server setup, change the user's MCP client, check out another version of the code, or delete or replace data. Never replace a database that holds documents without a clear yes.
- Keep secrets out of the chat, the logs and git: the database password and the API keys go into `.env` and `crawler/.env`, which git ignores. Do not repeat a key that the user pastes.
- Use a POSIX shell: on Windows Git Bash, where `make` finds its `sh`, or WSL2. Git Bash turns an argument that starts with `/` into a Windows path, so container paths stay inside `sh -c '...'`, as below.
- Run long steps in the background and report their progress: the restore, crawls and `make index`. Over SSH, start them in `tmux` or with `nohup`, so that a dropped connection does not end them.
- If `sudo -n true` fails, sudo wants a password, which you cannot type: give the user the `sudo` commands to run, then go on.
- When a step fails, stop and report it with its output. Never skip a check to go on. An optional part that fails, such as `ai_summary`, may be left out if the user agrees.

## 1. Ask

Before you change anything, ask in one message:

1. **Local test or server?** A *local test* runs on this computer (Windows, macOS or Linux), and the MCP server runs while its terminal is open. A *server* is a Debian server on which [`deploy/vm-setup.sh`](../../../deploy/vm-setup.sh) runs the MCP server, the nightly crawls, the index and the backups as services. For a server, also ask whether you run on it or reach it by SSH, and as which user.
2. **Database dump?** Does the user have a database dump from the team, as a `.dump` file or in a `.zip` or folder? If yes, where is it? Without one the database starts empty: locally `make seed` stores a sample of about 1,500 documents in 6 minutes; on a server the nightly crawls fill it, which together with the index takes days to weeks.
3. **Semantic matching?** The `ai_summary` approach needs an encoder: locally on Linux, macOS or WSL2 (some GB of models; a GPU helps), on a server a second server with an NVIDIA GPU. On Windows the whole local test then runs in WSL2: clone and install the tools there, and turn on the WSL integration of Docker Desktop. Without it, `keyword`, `graph` and `graph_keyword` work.

## 2. Prepare

- **Code.** Outside a clone of the repository, ask for the URL of the user's fork, else use `https://github.com/amosproj/amos2026ws03-patient-journey-matcher.git`. Clone it here for a local test, and in section 4 for a server.
- **Dump files.** Unpack a `.zip` into a new folder next to it: `unzip`, or on Windows `tar -xf <zip> -C <folder>` in PowerShell (in Git Bash `/c/Windows/System32/tar.exe`, as its own `tar` cannot read zip files). A Google Drive folder can download as several zips. The dump is a file in pg_dump's custom format, which starts with the bytes `PGDMP`. A second dump may hold the benchmark snapshot `benchmark_v1` (section 5).
- **Checksum.** If one comes with the dump, compare the SHA-256 (`sha256sum`, on macOS `shasum -a 256`, in PowerShell `Get-FileHash`). If it differs, the download is broken: stop.
- **Manifest.** If one comes with the dump, read it. It names the release tag of the code, such as `sprint-12-release`: use that version (`git fetch --tags`, ask, `git checkout <tag>`), as the indexes in the dump belong to it; with another version `make index` may have to rebuild them first, for hours or days. Its documents per data source are what the restore must give, and its PostgreSQL and extension versions should match [`db/Dockerfile`](../../../db/Dockerfile).
- **Disk space.** A restore needs about three times the dump plus the database, as the manifest gives them; in December 2026 the dump had 10.3 GB and the database 23 GB, so 60 GB. Docker Desktop keeps the database in its virtual disk: check its limit under Settings › Resources.

## 3. Local test

1. **Tools**, as [build](../../../Documentation/build-deploy/build.md#prerequisites) lists them: `git --version`, `docker compose version` (Docker must be running), `uv --version`, `node --version`, `pnpm --version` and `make --version`. Install what is missing after the user agrees, with winget, Homebrew or the Linux distribution's packages. On Windows, Git Bash comes with Git for Windows, `make` for example from `winget install ezwinports.make`, and Docker Desktop needs WSL2.
2. **`.env`.** If it is missing, create it with a random password, which this command does not print:

   ```sh
   sed "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$(openssl rand -hex 16)/" .env.example > .env
   ```

   Keep an existing `.env`: its password belongs to the existing database. If port 5432 is taken, set `POSTGRES_PORT`. With `ai_summary`, `SUMMARY_PROVIDER=none` skips the summaries and their 3.4 GB model ([settings](../../../.env.example)).
3. **`crawler/.env`.** If it is missing, create it with the database URL of `.env`, for the debug UI and crawls by hand; in an existing one, set the line `DATABASE_URL` the same way:

   ```sh
   (. ./.env && sed "s|^DATABASE_URL=.*|DATABASE_URL=postgresql://$POSTGRES_USER:$POSTGRES_PASSWORD@127.0.0.1:${POSTGRES_PORT:-5432}/$POSTGRES_DB|" crawler/.env.example > crawler/.env)
   ```

   Ask for the API keys listed there: YouTube needs `YOUTUBE_API_KEY`, and PubMed should have `NCBI_ENTREZ_EMAIL`. Keys can follow later.
4. **Database:** `make db` builds and starts PostgreSQL in Docker and creates the tables of `db/init/`.
5. **Documents and indexes.** With a dump, restore it (section 5). Without one, run `make seed`, then `make index` for the keyword and graph indexes. The index downloads the full texts, from arXiv one every 15 s, so its first run takes a while; Ctrl+C is safe, and the next run goes on. With `ai_summary`, then run `make index-ai`.
6. **Start** `make start`, or `make start-ai` with `ai_summary`, which also starts the encoder and downloads its models on the first start. Run it in the background and wait for `MCP server listening on http://127.0.0.1:3000/mcp`.
7. **Check** as in section 6.
8. **Client.** Offer to add the server to the user's MCP client, for example Claude Code: `claude mcp add --transport http patient-journey-matcher http://127.0.0.1:3000/mcp`. Every client with Streamable HTTP can use this URL; it has no authentication. `make debug` opens the [debug UI](../../../debug/README.md) at http://127.0.0.1:8765.

## 4. Server

Needs Debian 13, which the team runs (other Debian-based systems such as Ubuntu probably work), a login user with sudo rights (not root), outbound internet, and only SSH open to the outside, as the MCP server has no authentication. The team's server has 16 vCPUs, 32 GB RAM and 700 GB of disk; with a dump, plan at least 150 GB, as the nightly backups keep the last 7 dumps.

Run each step on the server. Copy a dump from this computer there first, for example `scp <dump> <user>@<host>:/var/tmp/`.

1. **Code:**

   ```sh
   sudo apt-get update && sudo apt-get install -y git
   sudo install -d -o "$USER" /opt/patient-journey-matcher
   git clone <url> /opt/patient-journey-matcher
   ```

   With a release tag from the manifest, also run `git -C /opt/patient-journey-matcher checkout <tag>`: the setup keeps a checked-out tag.
2. **Setup:** `sudo bash /opt/patient-journey-matcher/deploy/vm-setup.sh`. In a few minutes it installs Docker, Node.js, pnpm and uv, writes `.env` with a random password, starts the database, runs the tests, starts the MCP server (`matcher-mcp`) and the transcription job as services, and installs the timers of the crawls, the index, the backups and the cleanup ([deployment](../../../Documentation/build-deploy/deployment.md)). The services run as the owner of the folder, the login user. The setup ends with `=== matcher-setup: done`, and its log is `/var/log/matcher-setup.log`. Failed tests do not stop it: report them. It adds the user to the group `docker`, which this shell does not have yet: log in again before step 3, or run the `docker compose` commands and `make db` of section 5 with `sudo`.
3. **With a dump,** stop all services and timers of the matcher, restore the dump in `/opt/patient-journey-matcher` (section 5), then run the setup of step 2 again, which starts them all again:

   ```sh
   sudo systemctl stop 'matcher-*' 'crawler-*' 'crawler@*'
   ```

   **Without a dump,** the timers start the crawls at night, at the hours that NCBI and arXiv ask for, and the index at 06:00 UTC ([scheduled crawls](../../../Documentation/build-deploy/deployment.md#scheduled-crawls)). Do not run `make seed` on a server: a sample counts as the last crawl of its topics, and the nightly runs would then miss their older documents.
4. **API keys** go into `/opt/patient-journey-matcher/crawler/.env`, as in section 3. Without `YOUTUBE_API_KEY`, turn off the YouTube crawl with `sudo systemctl disable --now crawler-youtube.timer`; every run of the setup turns it on again.
5. **`ai_summary`** needs a second server with an NVIDIA GPU, set up like [the GPU VM](../../../Documentation/build-deploy/deployment.md#the-gpu-vm). That is beyond this skill: point the user there.
6. **Check** as in section 6, on the server. Without a dump, `match_journey` answers `degraded` until the first index run after the first night of crawls: check now only that the server lists its tools (`--method tools/list`), and tell the user when `match_journey` will answer. From their computer the user then reaches the MCP server through a tunnel, `ssh -N -L 3000:127.0.0.1:3000 <user>@<host>`, at `http://127.0.0.1:3000/mcp`.

## 5. Restore a dump

In the repository folder, with the database of `make db` or of the setup running. `<dump>` is the path of the dump.

1. **Check that the database is empty:**

   ```sh
   docker compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "SELECT count(*) FROM documents"'
   ```

   If it holds documents, tell the user how many and ask whether the dump shall replace them. Without a clear yes, stop here.
2. **Stop** what uses the database: the MCP server, the debug UI, crawls, `make index` and `make transcribe`.
3. **Restore** into a new, empty database. The copy needs the size of the dump once more inside Docker. The restore of a full dump can take an hour or more: run it in the background.

   ```sh
   docker compose cp "<dump>" postgres:/tmp/restore.dump
   docker compose exec -T postgres sh -c 'dropdb -U "$POSTGRES_USER" --force --if-exists "$POSTGRES_DB" && createdb -U "$POSTGRES_USER" "$POSTGRES_DB"'
   docker compose exec -T postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --no-privileges --jobs 4 /tmp/restore.dump; s=$?; rm -f /tmp/restore.dump; exit $s'
   docker compose exec -T postgres sh -c 'vacuumdb -U "$POSTGRES_USER" -d "$POSTGRES_DB" --analyze-only --jobs 4'
   make db
   ```

   The dump comes from another database user, hence `--no-owner --no-privileges`. The copy is deleted in any case. pg_restore goes on after an error and then ends with exit code 1: report each error and ask the user whether to go on. `vacuumdb` gives the query planner its statistics, and `make db` adds what `db/init/` has that is newer than the dump.
4. **Compare** with the manifest:

   ```sh
   docker compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT source, count(*) FROM documents GROUP BY source ORDER BY source" -c "\dt+ keyword.*" -c "\dt+ graph.*" -c "\dt+ ai_summary.*"'
   ```

   The documents per data source must match. The schemas `keyword`, `graph` and `ai_summary` hold the indexes. YouTube videos may be missing, as their data must be refreshed or deleted within 30 days: a YouTube crawl with the user's key stores them again.
5. **Benchmark snapshot**, if a dump of `benchmark_v1` came with it ([benchmark](../../../research/benchmark-dataset.md#corpus-snapshot)): restore it into a database of its own, make it read-only and check it. `<url>` is the `DATABASE_URL` of `crawler/.env` with the database `benchmark_v1`. If `createdb` finds the database, ask before you replace it.

   ```sh
   docker compose cp "<benchmark dump>" postgres:/tmp/benchmark.dump
   docker compose exec -T postgres sh -c 'createdb -U "$POSTGRES_USER" benchmark_v1 && pg_restore -U "$POSTGRES_USER" -d benchmark_v1 --no-owner --no-privileges --jobs 4 /tmp/benchmark.dump; s=$?; rm -f /tmp/benchmark.dump; exit $s'
   DATABASE_URL=<url> node scripts/benchmark-v1.mjs freeze
   DATABASE_URL=<url> node scripts/benchmark-v1.mjs check research/approach-comparison/runs
   ```

   `check` needs the packages of `make build`. It compares the lists of `keyword`, `graph`, `graph_keyword` and `keyword-proximity` with the committed ones and prints `37 of 37 lists as stored` for each; report any difference.

## 6. Check

1. **Crawler,** without storing anything: `cd crawler && uv run crawler zenodo --topic prostate_cancer --max-results 3` prints documents as JSON lines.
2. **MCP server:** call `match_journey` once for each algorithm that the server offers, `keyword`, `graph`, `graph_keyword` and, if it is on, `ai_summary`, as in [try it](../../../Documentation/user/mcp-interface.md#try-it):

   ```sh
   npx @modelcontextprotocol/inspector --cli http://127.0.0.1:3000/mcp --transport http --method tools/call --tool-name match_journey --tool-args-json '{"journey":{"patient_id":"demo-1","events":[{"id":"e1","type":"progression","label":"PSA-Anstieg, biochemisches Rezidiv","date":"2028-12-25"}]},"algorithm":"keyword","limit":3}'
   ```

   Each answer needs `"degraded": false` and results; otherwise report its `degraded_reason`. Then call `get_source` with a `source_id` of the results: it returns the links of that source.

## 7. Report

Tell the user briefly:

- where the MCP server runs and how to start it again: `make start` in the repository (on Windows in Git Bash), or on a server the service and the tunnel;
- which algorithms answer, and what is off: `ai_summary`, the reranked variants (`RERANK_MODEL`, a GPU), the summaries, and the document classes of `make classify` (a classifier server);
- what is left to do, such as API keys;
- how the data stay current: on a server the timers do it; locally the crawls of `compose.yaml` (`docker compose run --rm crawler-pubmed`, likewise `-arxiv`, `-zenodo`, `-podcast`, and `-youtube` with a key), then `make index`. After a restore, the first `make index` also tries again the full texts that failed before, which can take hours. Podcast audio without a transcript needs the [transcription job](../../../Documentation/build-deploy/build.md#options);
- the limits: the server has no authentication, so it listens on `127.0.0.1` only and must not be opened to the internet; the abstracts keep the terms of their sources (the `licence` of a result), which the team used on a non-commercial basis; YouTube data must be refreshed or deleted within 30 days, so the YouTube crawl must run at least every 14 days; without a dump, the local database holds only a sample.
