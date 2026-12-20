# Set up a server

Follow this instead of section 3 of [the skill](../SKILL.md). It needs a Debian server (the version that [`deploy/vm-setup.sh`](../../../../deploy/vm-setup.sh) names in its first lines), a login user with sudo rights (not root), outbound internet, and only SSH open to the outside, as the MCP server has no authentication. The team's VM, for its size: [deployment](../../../../Documentation/build-deploy/deployment.md#the-vm). With a dump, plan disk for the database plus as many dumps as `KEEP` in [`deploy/backup-db.sh`](../../../../deploy/backup-db.sh), as the nightly backups keep them.

Run each step on the server. Copy a dump from this computer there first, for example `scp <dump> <user>@<host>:/var/tmp/`.

1. **Code:**

   ```sh
   sudo apt-get update && sudo apt-get install -y git
   sudo install -d -o "$USER" /opt/patient-journey-matcher
   git clone <url> /opt/patient-journey-matcher
   ```

   With a release tag from the manifest, also run `git -C /opt/patient-journey-matcher checkout <tag>`: the setup keeps a checked-out tag.
2. **Setup:** `sudo bash /opt/patient-journey-matcher/deploy/vm-setup.sh`. In a few minutes it installs the tools, writes `.env`, starts the database, runs the tests, starts the MCP server (`matcher-mcp`) and the timers ([deployment](../../../../Documentation/build-deploy/deployment.md)). The services run as the owner of the folder, the login user. The setup ends with `=== matcher-setup: done`, and its log is `/var/log/matcher-setup.log`. Failed tests do not stop it: report them. It adds the user to the group `docker`, which this shell does not have yet: log in again before step 3, or run the `docker compose` commands and `make db` of the restore with `sudo`.
3. **With a dump,** stop all services and timers of the matcher, restore the dump in `/opt/patient-journey-matcher` ([restore.md](restore.md)), then run the setup of step 2 again, which starts them all again:

   ```sh
   sudo systemctl stop 'matcher-*' 'crawler-*' 'crawler@*'
   ```

   **Without a dump,** the timers fill the database: `systemctl list-timers 'crawler-*' 'matcher-*'` shows when the crawls and the index run next. Do not run `make seed` on a server: a sample counts as the last crawl of its topics, and the nightly runs would then miss their older documents.
4. **API keys** go into `/opt/patient-journey-matcher/crawler/.env`, as in section 3 of the skill. Without `YOUTUBE_API_KEY`, turn off the YouTube crawl with `sudo systemctl disable --now crawler-youtube.timer`; every run of the setup turns it on again.
5. **`ai_summary`** needs a second server with an NVIDIA GPU, set up like [the GPU VM](../../../../Documentation/build-deploy/deployment.md#the-gpu-vm). That is beyond this skill: point the user there.
6. **Check** as in section 4 of the skill, on the server. Without a dump, `match_journey` answers `degraded` until the first index run after the first night of crawls: check now only that the server lists its tools, and tell the user when `matcher-index.timer` runs. From their computer the user then reaches the MCP server through a tunnel, `ssh -N -L 3000:127.0.0.1:3000 <user>@<host>`, at `http://127.0.0.1:3000/mcp`.
