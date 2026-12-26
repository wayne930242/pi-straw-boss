---
title: Skylink
description: Run a check of an unpushed commit on a spare SSH host.
---

When the `mac` line is busy, `--anywhere` can run a check elsewhere without giving up its place.
Skylink uses the system SSH client directly, without Straw Link, a model account or a repository login.

## Pair a host

The host needs git, tar and macOS or glibc Linux on x64 or arm64.
Use the built package (`npm run build:server` in a source checkout).
Run these commands from the package directory, substituting the SSH name for `box`:

```sh
node dist/server/cli.mjs skylink add box
node dist/server/cli.mjs skylink status box
```

An ordinary install lets a borrower run arbitrary code as the owner, including reading the owner's files and changing permissions.
Use it only for your own trusted checks.
If a check starts a detached child and exits immediately, the runner can miss the child and leave it running even after removal.
For a shared Linux host see below **before pairing**.

SSH handles host keys and the owner's login.
The client sends a checked copy of Node and the runner on first install and generates a separate key in sb's state directory.
The host asks whether this key may connect, run checks and direct remote duty.
Each defaults to no; remote duty has no effect yet.
Repeat `add` to retry a trial check that could not start.
Revoking connection or lending stops active checks.
In an ordinary install the owner can list the paired ids and change a grant on the host, without a request from the borrower:

```sh
~/.skylink/current/bin/skylink grants
~/.skylink/current/bin/skylink revoke ID lend
~/.skylink/current/bin/skylink grant ID connect
```

Use `connect`, `lend` or `duty` as the last argument.
On a shared host only the administrator changes grants, with `sudo /usr/local/sbin/skylink-grant ID`.

## Choose what may leave

Review the history as well as the check: the first bundle can include the entire ancestry of `HEAD`.
One entry covers all linked worktrees sharing the same git directory.
Add this section to sb's `config.json`, using the absolute path to one checkout root and the exact argument lists:

```json
{
  "skylink": { "projects": [{
    "root": "/path/to/checkout", "host": "box", "lockfile": "package-lock.json",
    "install": ["npm", "ci"], "setupMs": 600000, "commands": [["npm", "test"]]
  }] }
}
```

From that checkout, with `cli` pointing to `dist/server/cli.mjs`:

```sh
node "$cli" turn run --line mac --anywhere --what tests --est 5-10m -- npm test
```

Without `--what` and `--est`, this form uses the command and two minutes (a three-minute cap).
Unlisted commands, dirty checkouts, trees with gitlinks or Git LFS inputs and turns with bookings, dependencies or attached work stay local.
Older versions of sb ignore `away` and may wait behind a borrowed entry until it returns.
The host keeps ignored paths created by installation and removes other ignored outputs before a check; add `--fresh` before `--` to reinstall.
`install` must depend on the lockfile alone: a change to tracked sources does not trigger a reinstall.
Run generators in the check command, not in `install`.
For example, do not list sb's `check:fast` alone: the command must run `npm run gui:i18n` first.
Upload and installation have their own limit (`setupMs`, ten minutes by default); only then does the program's cap begin.
Only list checks that need no secrets, local scripts or persistent side effects.
Each command runs both ways for its first ten comparisons; a different exit code disables that command and the local result stands.
Stops and caps do not count as comparisons.
After fixing a difference, run `node "$cli" skylink reset npm test` from the checkout to start that command's ten comparisons again.
After that, a program's own exit counts, even a failure.
After disconnection the client retries the same run for up to five minutes of awake time, including a retry after waking.
After 30 seconds back online, another outage gets a new five minutes.
The host removes records older than seven days when it starts another check for that computer.
A lost run, a cap or a host fault sends the entry back to its place.

## Shared Linux host

Review `src/skylink/prepare-linux.sh` on the host first.
Without arguments it prints the changes; applying them requires root, two new accounts, systemd with cgroup v2, ACLs, nftables and sudo.
The sandbox serves one borrowing computer.
Use an owner login that can run `sudo -n -Hu skylink` and authorize `/usr/local/sbin/skylink-grant`.
The filter can still allow LAN hosts with public IPv6 addresses and outside services that trust the host's public IP.

### Supervised first install

1. First pass the interrupted SSH test on Linux.
   On the host, check that DNS uses `127.0.0.53` and SSH admits only `skylink` of the two new accounts, by forced command only.
   Check that production services neither rely on free space in `/dev/shm` nor trust this host's public IP.
   Save `sudo nft list ruleset`, `sudo ipcs -a` and `sudo getfacl -p OWNER_HOME WORK_DIRECTORY` using both physical paths.
2. Run `sudo bash prepare-linux.sh --apply OWNER_HOME WORK_DIRECTORY [DIRECTORY...]` on the host, naming every other folder the guest must not enter, and wait for the `Skylink guest:` success line.
3. With no guest work running, run `sudo systemctl reload skylink-filter`, then `sudo bash prepare-linux.sh --self-test`.
   It tests both accounts outside the sandbox, checks the installed files and live filter, then tests linger, private addresses, DNS, the npm registry and cleanup after revocation.
   Compare the live table with `/etc/skylink/filter.nft` and confirm no other firewall rules changed.
4. If SSH uses `AllowUsers`, add a drop-in with `AllowUsers skylink`, check `sshd -t` and reload with a second login held open.
   On the client run `node "$cli" skylink add HOST --closed`.
   Root owns the key file; a key paired over the tailnet works from that address only.
   Answer yes to connection and lending, no to duty.
5. With a temporary test entry and an unpushed commit, try a passing check, a failing check and one interrupted SSH connection.
   Confirm from inside a check that the owner's files, localhost and the private overlay are inaccessible.
6. During a check, run `sudo /usr/local/sbin/skylink-grant ID` on the host and answer no to all three questions.
   `pgrep -u skylink-guest` must find nothing, `/var/lib/systemd/linger/skylink-guest` must not exist and `sudo find /dev/shm -user skylink-guest` must print nothing.
   Compare `sudo ipcs -a` with the saved copy: nothing of the guest may remain.
   Only then restore the intended grants and list a reviewed project.

**Do not reload or restart nftables, or run `nft -f` by hand, while a check runs.**
That can leave the running check without its filter; new checks are refused until the filter is back.

**Stop and undo** if a protected folder or private address is reachable, a guest process survives, another firewall rule or service changes, or production load or disk space suffers.
Revoke first, run `node "$cli" skylink remove HOST --stop` on the client if paired, then `sudo bash prepare-linux.sh --undo` on the host.
Compare the ruleset and ACLs with the saved copies.
If undo stops, follow its message and retry; do not delete `/etc/skylink` by hand.

`skylink remove HOST` alone refuses while checks run and otherwise removes the runner, its records, warm checkouts and marked keys.
On a shared host it also clears the grant and guest caches.
`--undo` removes the two accounts, their ACL entries, the firewall table, boot unit, sudo rule and helpers.
