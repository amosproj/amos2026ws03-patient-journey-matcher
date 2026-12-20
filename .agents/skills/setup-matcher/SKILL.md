---
name: setup-matcher
description: Sets up the Patient Journey Matcher end to end, from the PostgreSQL database and the crawler to the indexes and the MCP server, as a local test on this computer or as a server deployment with deploy/vm-setup.sh, either empty or from a database dump of the team. Use when someone asks to set up, install, deploy or self-host the matcher or its MCP server, or to restore its database from a dump or zip file.
---

# Set up the Patient Journey Matcher

The goal: the MCP server answers `match_journey` with real results. It reads the PostgreSQL database that the crawler fills and the indexer indexes ([README](../../../README.md)). Run the commands in the repository root.

## Rules

- Ask before you install software, run the server setup, change the user's MCP client, check out another version of the code, or delete or replace data. Never replace a database that holds documents without a clear yes.
- Keep secrets out of the chat, the logs and git: the database password and the API keys go into `.env` and `crawler/.env`, which git ignores. Do not repeat a key that the user pastes.
- Use a POSIX shell: on Windows Git Bash, where `make` finds its `sh`, or WSL2. Git Bash turns an argument that starts with `/` into a Windows path, so container paths stay inside `sh -c '...'`.
- Run long steps in the background and report their progress: the restore, crawls and `make index`. Over SSH, start them in `tmux` or with `nohup`, so that a dropped connection does not end them.
- If `sudo -n true` fails, sudo wants a password, which you cannot type: give the user the `sudo` commands to run, then go on.
- When a step fails, stop and report it with its output. Never skip a check to go on. An optional part that fails, such as `ai_summary`, may be left out if the user agrees.

## 1. Ask

Before you change anything, ask in one message:

1. **Local test or server?** A *local test* runs on this computer (Windows, macOS or Linux), and the MCP server runs while its terminal is open. A *server* is a Debian server on which [`deploy/vm-setup.sh`](../../../deploy/vm-setup.sh) runs the MCP server, the nightly crawls, the index and the backups as services. For a server, also ask whether you run on it or reach it by SSH, and as which user.
2. **Database dump?** Does the user have a database dump from the team, as a `.dump` file or in a `.zip` or folder? If yes, where is it? Without one the database starts empty: locally `make seed` stores a small sample of every source in minutes; on a server the nightly crawls fill it, which together with the index takes days to weeks.
3. **Semantic matching?** The `ai_summary` approach needs an encoder: locally on Linux, macOS or WSL2 (some GB of models; a GPU helps), on a server a second server with an NVIDIA GPU. On Windows the whole local test then runs in WSL2: clone and install the tools there, and turn on the WSL integration of Docker Desktop. Without it, the keyword and graph approaches work.

Then prepare (section 2) and follow section 3 for a local test or [references/server.md](references/server.md) for a server. With a dump, both lead to [references/restore.md](references/restore.md).

## 2. Prepare

- **Code.** Outside a clone of the repository, ask for the URL of the user's fork, else use `https://github.com/amosproj/amos2026ws03-patient-journey-matcher.git`. Clone it here for a local test, and on the server for a server.
- **Dump files.** Unpack a `.zip` into a new folder next to it: `unzip`, or on Windows `tar -xf <zip> -C <folder>` in PowerShell (in Git Bash `/c/Windows/System32/tar.exe`, as its own `tar` cannot read zip files). A Google Drive folder can download as several zips. The dump is a file in pg_dump's custom format, which starts with the bytes `PGDMP`. A second dump may hold the benchmark snapshot `benchmark_v1`.
- **Checksum.** If one comes with the dump, compare the SHA-256 (`sha256sum`, on macOS `shasum -a 256`, in PowerShell `Get-FileHash`). If it differs, the download is broken: stop.
- **Manifest.** If one comes with the dump, read it. It names the release tag of the code: use that version (`git fetch --tags`, ask, `git checkout <tag>`), as the indexes in the dump belong to it; with another version `make index` may have to rebuild them first, for hours or days. Its documents per data source are what the restore must give, and its PostgreSQL and extension versions should match [`db/Dockerfile`](../../../db/Dockerfile).
- **Disk space.** A restore needs about three times the dump plus the database, as the manifest gives them. Compare that with the free space; Docker Desktop keeps the database in its virtual disk, whose limit is under Settings › Resources.

## 3. Local test

1. **Tools**, as [build](../../../Documentation/build-deploy/build.md#prerequisites) lists them: `git --version`, `docker compose version` (Docker must be running), `uv --version`, `node --version`, `pnpm --version` and `make --version`. Install what is missing after the user agrees, with winget, Homebrew or the Linux distribution's packages. On Windows, Git Bash comes with Git for Windows, `make` for example from `winget install ezwinports.make`, and Docker Desktop needs WSL2.
2. **`.env`.** If it is missing, create it with a random password, which this command does not print:

   ```sh
   sed "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$(openssl rand -hex 16)/" .env.example > .env
   ```

   Keep an existing `.env`: its password belongs to the existing database. If port 5432 is taken, set `POSTGRES_PORT`. With `ai_summary`, `SUMMARY_PROVIDER=none` skips the summaries and their model ([settings](../../../.env.example)).
3. **`crawler/.env`.** If it is missing, create it with the database URL of `.env`, for the debug UI and crawls by hand; in an existing one, set the line `DATABASE_URL` the same way:

   ```sh
   (. ./.env && sed "s|^DATABASE_URL=.*|DATABASE_URL=postgresql://$POSTGRES_USER:$POSTGRES_PASSWORD@127.0.0.1:${POSTGRES_PORT:-5432}/$POSTGRES_DB|" crawler/.env.example > crawler/.env)
   ```

   Ask for the API keys that the comments in `crawler/.env.example` mark as required or recommended. Keys can follow later.
4. **Database:** `make db` builds and starts PostgreSQL in Docker and creates the tables of `db/init/`.
5. **Documents and indexes.** With a dump, restore it ([references/restore.md](references/restore.md)). Without one, run `make seed`, then `make index` for the keyword and graph indexes. The first `make index` downloads the full texts within the rate limits of the sources, so it takes a while; Ctrl+C is safe, and the next run goes on. With `ai_summary`, then run `make index-ai`.
6. **Start** `make start`, or `make start-ai` with `ai_summary`, which also starts the encoder and downloads its models on the first start. Run it in the background and wait for `MCP server listening on http://127.0.0.1:3000/mcp`.
7. **Check** as in section 4.
8. **Client.** Offer to add the server to the user's MCP client, for example Claude Code: `claude mcp add --transport http patient-journey-matcher http://127.0.0.1:3000/mcp`. Every client with Streamable HTTP can use this URL; it has no authentication. `make debug` opens the [debug UI](../../../debug/README.md) at http://127.0.0.1:8765.

## 4. Check

1. **Crawler,** without storing anything: `cd crawler && uv run crawler zenodo --topic prostate_cancer --max-results 3` prints documents as JSON lines.
2. **MCP server:** list its tools, as in [try it](../../../Documentation/user/mcp-interface.md#try-it); the `algorithm` enum of `match_journey` names the algorithms:

   ```sh
   npx @modelcontextprotocol/inspector --cli http://127.0.0.1:3000/mcp --transport http --method tools/list
   ```

   Call `match_journey` once for each of them:

   ```sh
   npx @modelcontextprotocol/inspector --cli http://127.0.0.1:3000/mcp --transport http --method tools/call --tool-name match_journey --tool-args-json '{"journey":{"patient_id":"demo-1","events":[{"id":"e1","type":"progression","label":"PSA-Anstieg, biochemisches Rezidiv","date":"2028-12-25"}]},"algorithm":"keyword","limit":3}'
   ```

   Each algorithm that was set up must answer `"degraded": false` with results; the others answer `degraded`, and their `degraded_reason` goes into the report. Then call `get_source` with a `source_id` of the results: it returns the links of that source.

## 5. Report

Report in these lines:

- **Server:** where it runs and how to start it again.
- **Works:** the algorithms that answered.
- **Off:** the algorithms and parts that are not set up, each with what it needs: `ai_summary` (an encoder), the reranked variants (`RERANK_MODEL`, a GPU), the summaries (`SUMMARY_PROVIDER`) and the document classes (`make classify`, a classifier server).
- **To do:** what is left for the user, such as API keys.
- **Data:** how they stay current: on a server the timers; locally `docker compose run --rm crawler-pubmed`, likewise `-arxiv`, `-zenodo`, `-podcast` and `-youtube` with a key, then `make index`. Podcast audio without a transcript needs `make transcribe` ([options](../../../Documentation/build-deploy/build.md#options)).
- **Limits:** no authentication, so the server stays on `127.0.0.1`; each result keeps the terms of its source (`licence`), which the team used on a non-commercial basis; YouTube data must be refreshed or deleted within 30 days, so the YouTube crawl must run at least every 14 days; locally without a dump only a sample.
