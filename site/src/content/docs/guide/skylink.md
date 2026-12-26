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
Repeat `add` to change the grants or retry a trial check that could not start.
Revoking connection or lending stops active checks.

## Choose what may leave

Review the history as well as the check: the first bundle can include the entire ancestry of `HEAD`.
Add this section to sb's `config.json`, using the checkout's absolute physical path and the exact argument lists:

```json
{
  "skylink": { "projects": [{
    "root": "/path/to/checkout", "host": "box", "lockfile": "package-lock.json",
    "install": ["npm", "ci"], "commands": [["npm", "test"]]
  }] }
}
```

From that checkout, with `cli` pointing to `dist/server/cli.mjs`:

```sh
node "$cli" turn run --line mac --anywhere --what tests --est 5-10m -- npm test
```

Without `--what` and `--est`, this form uses the command and two minutes (a three-minute cap).
Unlisted commands, dirty checkouts and turns with bookings, dependencies or attached work stay local.
A host keeps dependencies for the lockfile; add `--fresh` before `--` to reinstall.
Only list checks that need no secrets, local scripts or persistent side effects.
The first ten comparisons run both ways; a different exit code disables that command and the local result stands.
After that, a program's own exit counts, even a failure.
After disconnection the client asks for the same run, never a second start.
A lost run, a cap or a host fault sends the entry back to its place.

## Shared Linux host

Review `src/skylink/prepare-linux.sh` on the host first.
Without arguments it prints the changes; applying them requires root, two new accounts, systemd with cgroup v2, ACLs, nftables and sudo.
Supply the owner's home and work directory to protect both.
Allow SSH public-key login for `skylink` in the host's access policy if necessary; never give it an ordinary shell key.
Use `skylink add box --closed` through an owner login that can run `sudo -n -Hu skylink` and authorize `/usr/local/sbin/skylink-grant`.
The guest sandbox serves one borrowing computer.
Verify access to the protected folders is denied and package registry access works before listing a project.

`skylink remove box` removes the host runner, its records, warm checkouts and marked keys through the owner login.
It refuses while checks run unless you add `--stop`.
It leaves the Linux accounts, ACLs, firewall and root policy under the administrator's control.
