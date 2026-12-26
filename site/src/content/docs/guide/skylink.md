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
Upload and installation have their own limit (`setupMs`, ten minutes by default); only then does the program's cap begin.
Only list checks that need no secrets, local scripts or persistent side effects.
Each command runs both ways for its first ten comparisons; a different exit code disables that command and the local result stands.
Stops and caps do not count as comparisons.
After fixing a difference, run `node "$cli" skylink reset npm test` from the checkout to start that command's ten comparisons again.
After that, a program's own exit counts, even a failure.
After disconnection the client retries the same run for up to five minutes of awake time, including a retry after waking.
The host removes records older than seven days when it starts another check for that computer.
A lost run, a cap or a host fault sends the entry back to its place.

## Shared Linux host

Review `src/skylink/prepare-linux.sh` on the host first.
Without arguments it prints the changes; applying them requires root, two new accounts, systemd with cgroup v2, ACLs, nftables and sudo.
Substitute the two physical directory paths below.
Installation tests the restrictions as the guest and refuses to finish if any test fails.
Repeat the test when no guest work is running:

```sh
sudo bash prepare-linux.sh --apply OWNER_HOME WORK_DIRECTORY
sudo bash prepare-linux.sh --self-test
```

The test checks denial of linger, both protected directories, firewall rejection of private and overlay traffic, DNS, access to the npm registry and whether any guest process survives revocation.
The filter does not exclude every LAN host with a public IPv6 address or external services that trust this host's public IP.
Check those exceptions before lending.
Allow SSH public-key login for `skylink` in the host's access policy if necessary; never give it an ordinary shell key.
Use `skylink add box --closed` through an owner login that can run `sudo -n -Hu skylink` and authorize `/usr/local/sbin/skylink-grant`.
The guest sandbox serves one borrowing computer.
Verify access to the protected folders is denied and package registry access works before listing a project.

`skylink remove box` removes the host runner, its records, warm checkouts and marked keys through the owner login.
It refuses while checks run unless you add `--stop`.
On a shared host removal also clears the grant and guest caches.
After removal or a failed setup, the administrator can run `sudo bash prepare-linux.sh --undo` to remove the two accounts, their ACL entries, the firewall table, boot unit, sudo rule and helpers.
