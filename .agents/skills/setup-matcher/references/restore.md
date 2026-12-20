# Restore a dump

For a local test or a server, as [the skill](../SKILL.md) leads here. Run it in the repository folder, with the database of `make db` or of the setup running. `<dump>` is the path of the dump.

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

   The documents per data source must match. The schemas `keyword`, `graph` and `ai_summary` hold the indexes. YouTube videos may be missing, as their data must be refreshed or deleted within 30 days: a YouTube crawl with the user's key stores them again. The first `make index` after a restore also tries again the full texts that failed before, which can take hours.
5. **Benchmark snapshot**, if a dump of `benchmark_v1` came with it ([benchmark](../../../../research/benchmark-dataset.md#corpus-snapshot)): restore it into a database of its own, make it read-only and check it. `<url>` is the `DATABASE_URL` of `crawler/.env` with the database `benchmark_v1`. If `createdb` finds the database, ask before you replace it.

   ```sh
   docker compose cp "<benchmark dump>" postgres:/tmp/benchmark.dump
   docker compose exec -T postgres sh -c 'createdb -U "$POSTGRES_USER" benchmark_v1 && pg_restore -U "$POSTGRES_USER" -d benchmark_v1 --no-owner --no-privileges --jobs 4 /tmp/benchmark.dump; s=$?; rm -f /tmp/benchmark.dump; exit $s'
   DATABASE_URL=<url> node scripts/benchmark-v1.mjs freeze
   DATABASE_URL=<url> node scripts/benchmark-v1.mjs check research/approach-comparison/runs
   ```

   `check` needs the packages of `make build`. It ends with exit code 0 when every list it compares matches the committed runs; otherwise report its output.
