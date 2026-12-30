#!/usr/bin/env bash
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin

state=/etc/skylink
check=/usr/local/sbin/skylink-check
grant=/usr/local/sbin/skylink-grant
unit=/etc/systemd/system/skylink-filter.service
rule=/etc/sudoers.d/skylink
home=/var/lib/skylink-guest
die() { echo "skylink: $*" >&2; exit 1; }
need_root() { [[ $EUID == 0 ]] || die 'root required'; }
owned() { [[ -f $state/created && ! -L $state && $(stat -c %u "$state") == 0 ]] || die 'no installer record'; }

installed() {
  local file
  for file in "$check" "$grant" "$unit" "$rule"; do
    [[ -f $file && ! -L $file && $(stat -c %u "$file") == 0 ]] || die "missing or unsafe file: $file"
    cmp -s "$state/${file##*/}" "$file" || die "changed file: $file"
  done
  cmp -s "$state/filter.source" "$state/filter.nft" || die 'changed filter source'
  nft -s -n list table inet skylink | cmp -s "$state/filter.live" - || die 'missing or changed live filter'
}

if [[ ${1-} == --undo ]]; then
  echo 'Undo this installation: stop guest services, remove its firewall, rules, ACL entries, accounts and guest data.'
  need_root; owned
  [[ ! -e /home/skylink/.skylink/current ]] || die 'remove the runner with skylink remove HOST --stop first'
  for file in "$check" "$grant" "$unit" "$rule"; do
    if [[ -e $file ]]; then cmp -s "$state/${file##*/}" "$file" || die "changed file: $file"; fi
  done
  for user in skylink skylink-guest; do
    if getent passwd "$user" >/dev/null; then
      [[ -f $state/$user.uid && $(id -u "$user") == "$(<"$state/$user.uid")" ]] || die "account changed: $user"
    fi
  done
  if [[ -x $check && -f $state/skylink-guest.uid ]] && id skylink-guest >/dev/null 2>&1; then "$check" purge; fi
  if [[ -e $unit ]]; then systemctl disable --now skylink-filter.service; fi
  if [[ -e $state/filter.nft ]] && nft list table inet skylink >/dev/null 2>&1; then nft delete table inet skylink; fi
  rm -f "$rule" "$unit" "$grant" "$check" /home/skylink/.ssh/authorized_keys
  systemctl daemon-reload
  # Without this record an earlier --undo, or one before the ACLs were set, has nothing left to do here.
  acls=$state/protected
  [[ -f $acls ]] || acls=/dev/null
  for user in skylink-guest skylink; do
    [[ -f $state/$user.uid ]] || continue
    uid=$(<"$state/$user.uid")
    while IFS= read -r dir; do
      if [[ -d $dir ]] && getfacl -cpn -- "$dir" | grep -q "^user:$uid:---$"; then setfacl -n -x "u:$uid" -- "$dir"; fi
    done < "$acls"
    if getent passwd "$user" >/dev/null; then
      # A past SSH login can leave its systemd user manager running.
      systemctl stop "user@$uid.service" 2>/dev/null || true
      if pgrep -u "$uid" >/dev/null; then timeout -k 1 5 pidwait -u "$uid" || true; fi
      userdel "$user"
    fi
  done
  # The first named entry added a mask. Drop it when no other named or default entry needs it.
  while IFS= read -r dir; do
    if [[ -d $dir ]] && ! getfacl -cpn -- "$dir" | grep -Eq '^(default:|(user|group):[^:]+:)'; then setfacl -b -- "$dir"; fi
  done < "$acls"
  for dir in "$home" /home/skylink/{.skylink,.ssh} /home/skylink; do
    if [[ -d $dir ]]; then rmdir "$dir" || die "left nonempty folder for inspection: $dir"; fi
  done
  rm -f -- "$state"/{skylink-check,skylink-grant,skylink-filter.service,skylink,skylink.uid,skylink-guest.uid,protected,filter.nft,filter.source,filter.live,permissions.json,computer,grants.lock,sweep.lock}
  rm -f -- "$state"/permissions.????????
  rm -f -- "$state/created"
  rmdir "$state" || { touch "$state/created"; die 'inspect the remaining policy files, then rerun --undo'; }
  exit 0
fi
if [[ ${1-} == --self-test ]]; then need_root; owned; installed; exec "$check" verify; fi
printf '%s\n' \
  'Create skylink (forced SSH commands only) and skylink-guest (no login or passwd home).' \
  'Deny both accounts access to the supplied owner and work directories by ACL.' \
  'Install root-owned grants, a guest-only network filter, its boot unit and a restricted sudo helper.' \
  'Run the guest isolation, registry and revoke tests before enabling borrowing.' \
  'This does not edit sshd. If AllowUsers is set, add skylink in the host configuration.'
if [[ $# -lt 3 || $1 != --apply ]]; then
  echo 'sudo bash prepare-linux.sh --apply OWNER_HOME WORK_DIRECTORY [DIRECTORY...] | --self-test | --undo'
  exit 0
fi
need_root
[[ -d /run/systemd/system ]] || die 'systemd required'
[[ -f /sys/fs/cgroup/cgroup.controllers ]] || die 'cgroup v2 required'
for cmd in useradd userdel setfacl getfacl nft visudo systemctl systemd-run loginctl getent flock curl pgrep pidwait timeout setpriv cmp realpath find mktemp ipcmk ipcrm; do
  command -v "$cmd" >/dev/null || die "missing $cmd"
done
[[ -x /usr/sbin/nologin && -x /usr/bin/sudo && -x /bin/kill && -d /etc/sudoers.d ]] || die 'need nologin, /bin/kill and sudo with sudoers.d'
for dir in "${@:2}"; do
  [[ $dir == /* && $dir != / && $dir != *$'\n'* && -d $dir && $(realpath "$dir") == "$dir" ]] || die "need a physical directory: $dir"
done
for user in skylink skylink-guest; do
  if getent passwd "$user" >/dev/null || getent group "$user" >/dev/null; then die "existing account or group: $user"; fi
done
for file in "$state" "$home" /home/skylink /nonexistent "$check" "$grant" "$rule" "$unit"; do
  [[ ! -e $file && ! -L $file ]] || die "existing path: $file"
done
if nft list table inet skylink >/dev/null 2>&1; then die 'existing nft filter'; fi
umask 022
[[ -d /usr/local/sbin ]] || die 'missing /usr/local/sbin'
install -d -m 0755 "$state"
touch "$state/created"
trap 'echo "Setup failed at line $LINENO. Inspect the error and run --undo before retrying." >&2' ERR
printf '%s\n' "${@:2}" > "$state/protected"
useradd --system --no-create-home --user-group --home-dir /home/skylink --shell /bin/sh skylink
id -u skylink > "$state/skylink.uid"
useradd --system --no-create-home --user-group --home-dir /nonexistent --shell /usr/sbin/nologin skylink-guest
id -u skylink-guest > "$state/skylink-guest.uid"
# Root owns the login folder and its key file: the runner's account can never add a login of its own.
install -d -m 0750 -o root -g skylink /home/skylink
install -d -m 0755 /home/skylink/.ssh
install -d -m 0700 -o skylink -g skylink /home/skylink/.skylink
install -d -m 0700 -o skylink-guest -g skylink-guest "$home"
setfacl -n -m u:skylink:---,u:skylink-guest:--- "${@:2}"
printf '{}\n' > "$state/permissions.json"
cat > "$state/skylink-grant" <<'GRANT'
#!/usr/bin/env bash
set -euo pipefail
[[ $EUID == 0 && ( $# == 1 || $# == 3 ) ]]
cd /etc/skylink
keys=/home/skylink/.ssh/authorized_keys
exec 9>grants.lock
flock -n 9
if [[ $1 == --clear ]]; then
  printf '{}\n' > permissions.json
  rm -f "$keys"
  /usr/local/sbin/skylink-check purge
  rm -f computer
  exit 0
fi
[[ $1 =~ ^[a-f0-9]{32}$ ]]
# Pairing: the id is its key's hash.
if [[ $# == 3 && ! ( $2 =~ ^AAAA[A-Za-z0-9+/]{64}$ && $(printf %s "$2" | sha256sum) == "$1"* ) ]]; then echo 'wrong key' >&2; exit 1; fi
if [[ -f computer && $(<computer) != "$1" ]]; then
  echo 'Only one guest computer per sandbox. Do not share its cache with another computer.' >&2
  exit 1
fi
ask() {
  local reply=''
  read -r -p "$1 [y/N] " reply </dev/tty || true
  if [[ $reply =~ ^([yY]|[yY][eE][sS])$ ]]; then printf true; else printf false; fi
}
connect=$(ask "Allow $1 to connect?")
lend=$(ask 'Allow arbitrary code as skylink-guest, including access to its other runs?')
duty=$(ask 'Allow remote duty (reserved; grants nothing yet)?')
if [[ $connect == true && $lend == true && ! -e computer ]]; then /usr/local/sbin/skylink-check verify; fi
printf '%s\n' "$1" > computer
if [[ $# == 3 ]]; then
  # A login that came over the tailnet stays bound to that address.
  from=''
  if [[ $3 =~ ^100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.[0-9]{1,3}\.[0-9]{1,3}$ || $3 =~ ^fd7a:115c:a1e0:[0-9a-f:]+$ ]]; then from="from=\"$3\","; fi
  printf 'restrict,%scommand=".skylink/current/bin/node .skylink/current/skylink.mjs link --as %s" ssh-ed25519 %s skylink:%s\n' "$from" "$1" "$2" "$1" > "$keys"
  chmod 0644 "$keys"
fi
tmp=$(mktemp ./permissions.XXXXXXXX)
printf '{"%s":{"connect":%s,"lend":%s,"duty":%s}}\n' "$1" "$connect" "$lend" "$duty" > "$tmp"
chmod 0644 "$tmp"
mv -f "$tmp" permissions.json
if [[ $connect == false || $lend == false ]]; then /usr/local/sbin/skylink-check sweep; fi
GRANT
cat > "$state/filter.nft" <<'FILTER'
table inet skylink
delete table inet skylink
table inet skylink {
  counter private_denied { }
  counter overlay_denied { }
  chain output {
    type filter hook output priority -10; policy accept;
    meta skuid != "skylink-guest" return
    ip daddr 127.0.0.53 udp dport 53 accept
    ip daddr 127.0.0.53 tcp dport 53 accept
    ip daddr 100.64.0.0/10 counter name overlay_denied reject
    ip daddr { 0.0.0.0/8, 10.0.0.0/8, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16, 224.0.0.0/4 } counter name private_denied reject
    oifname "tailscale*" reject
    fib daddr type { local, broadcast, multicast } reject
    ip6 daddr { ::/128, ::1/128, fc00::/7, fe80::/10, ff00::/8 } reject
  }
}
FILTER
cat > "$state/skylink-filter.service" <<UNIT
[Unit]
Description=Limit Skylink guest network access
After=nftables.service
PartOf=nftables.service
ReloadPropagatedFrom=nftables.service
[Service]
Type=oneshot
ExecStart=$(command -v nft) -f /etc/skylink/filter.nft
ExecReload=$(command -v nft) -f /etc/skylink/filter.nft
RemainAfterExit=yes
[Install]
WantedBy=multi-user.target
UNIT
install -m 0644 "$state/skylink-filter.service" "$unit"
cp "$state/filter.nft" "$state/filter.source"
systemctl daemon-reload
systemctl enable --now skylink-filter.service
# Compare the canonical rules, never the packet and byte counts changed by each probe.
nft -s -n list table inet skylink > "$state/filter.live"
cat > "$state/skylink-check" <<'CHECK'
#!/usr/bin/env bash
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
[[ $EUID == 0 ]]
uid=$(id -u skylink-guest)
[[ $uid -gt 0 && $uid == "$(</etc/skylink/skylink-guest.uid)" ]]
home=/var/lib/skylink-guest
linger=/var/lib/systemd/linger/skylink-guest
fail() { echo "Skylink: $*" >&2; exit 1; }
empty() { local rc=0; pgrep -u "$uid" >/dev/null || rc=$?; [[ $rc == 1 ]]; }
# Both guest slots share a system uid. Clean System V objects only when the whole uid is idle.
ipc_ids() {
  awk -v uid="$uid" 'NR == 1 { for (i = 1; i <= NF; i++) if ($i == "uid") owner = i; if (!owner) exit 1; next }
    $owner == uid { print $2 }' "/proc/sysvipc/$1"
}
sweep() {
  exec 8>/etc/skylink/sweep.lock
  flock -w 8 8
  if [[ -e $linger ]]; then loginctl disable-linger skylink-guest; fi
  systemctl list-units --no-legend --plain 'skylink-check-*.service' | while read -r unit _; do
    if [[ $unit =~ ^skylink-check-[0-9a-f]{32}\.service$ ]]; then systemctl stop "$unit"; fi
  done
  if systemctl is-active --quiet "user@$uid.service"; then systemctl stop "user@$uid.service"; fi
  # Signal only the dedicated uid, and drop privilege before signalling so pid reuse cannot hit another user.
  local pid
  while read -r pid; do
    [[ $pid =~ ^[0-9]+$ ]] || continue
    setpriv --reuid="$uid" --regid=skylink-guest --clear-groups /bin/kill -KILL "$pid" || true
  done < <(pgrep -u "$uid" || true)
  if ! empty; then timeout -k 1 3 pidwait -u "$uid" || true; fi
  # pidwait returns at death; pgrep still counts a process that nobody has reaped yet.
  for _ in {1..60}; do if empty; then break; fi; sleep 0.05; done
  empty && [[ ! -e $linger ]] || fail 'guest processes or linger remain after revoke'
  # Only this uid's entries, children first. Never descend through a symlink or erase a foreign child.
  find /dev/shm -xdev -depth -mindepth 1 -uid "$uid" ! -type d -execdir rm -f -- {} +
  find /dev/shm -xdev -depth -mindepth 1 -uid "$uid" -type d -execdir rmdir -- {} \;
  left=$(find /dev/shm -xdev -mindepth 1 -uid "$uid" -print -quit)
  [[ -z $left ]] || fail 'guest files remain in /dev/shm'
  local kind flag entries object
  for kind in shm msg sem; do
    case $kind in shm) flag=-m ;; msg) flag=-q ;; sem) flag=-s ;; esac
    entries=$(ipc_ids "$kind")
    while read -r object; do
      [[ $object =~ ^[0-9]+$ ]] || continue
      setpriv --reuid="$uid" --regid=skylink-guest --clear-groups ipcrm "$flag" "$object" || true
    done <<< "$entries"
    entries=$(ipc_ids "$kind")
    [[ -z $entries ]] || fail "guest System V objects remain: $kind"
  done
  exec 8>&-
}
count() { nft list counter inet skylink "$1" | awk '/packets/ {print $2}'; }
case ${1-} in
  stop|run)
    [[ $2 =~ ^[a-f0-9]{32}$ ]]
    unit="skylink-check-$2.service"
    if [[ $1 == stop && $# == 2 ]]; then exec systemctl stop "$unit"; fi
    [[ $1 == run && $# == 3 && $3 =~ ^[1-9][0-9]{0,5}$ && $3 -le 172800 ]]
    cap=$3; mode=guest ;;
  sweep) [[ $# == 1 ]]; sweep; exit 0 ;;
  purge)
    [[ $# == 1 ]]; sweep
    rm -rf --one-file-system -- "$home"
    install -d -m 0700 -o skylink-guest -g skylink-guest "$home"
    exit 0 ;;
  verify)
    [[ $# == 1 && ${SUDO_USER-} != skylink ]] || fail 'owner only'
    empty || fail 'refusing a self-test while guest processes run'
    [[ ! -e $linger ]] || fail 'linger already enabled'
    [[ $(getent passwd skylink-guest | cut -d: -f6) == /nonexistent && ! -e /nonexistent ]] || fail 'unsafe passwd home'
    # ProtectHome hides /home even when an ACL has gone. Test both real accounts in the host namespace too.
    mapfile -t protected < /etc/skylink/protected
    [[ ${#protected[@]} -ge 2 ]] || fail 'missing directory record'
    for who in skylink skylink-guest; do
      id_number=$(id -u "$who")
      [[ $id_number == "$(<"/etc/skylink/$who.uid")" ]] || fail "changed uid: $who"
      for dir in "${protected[@]}"; do
        [[ -d $dir ]] || fail "missing protected directory: $dir"
        getfacl -cpn -- "$dir" | grep -Fx "user:$id_number:---" >/dev/null || fail "missing ACL for $who: $dir"
        # Bash asks the kernel. The test of uutils reads only the mode bits and misses the ACL.
        # shellcheck disable=SC2016
        setpriv --reuid="$who" --regid="$who" --clear-groups /bin/bash -c '[[ ! -r $1 && ! -x $1 ]]' _ "$dir" || fail "$who can access $dir"
      done
    done
    private=$(count private_denied); overlay=$(count overlay_denied)
    trap sweep EXIT
    shm=$("$0" probe)
    [[ $shm == /dev/shm/skylink.???????? ]] || fail 'check did not create a shared memory file'
    [[ -n $(ipc_ids shm) && -n $(ipc_ids msg) ]] || fail 'check did not create both System V objects'
    # A private /dev/shm may already have vanished. Also exercise cleanup on the host mount.
    outside=$(setpriv --reuid="$uid" --regid=skylink-guest --clear-groups mktemp /dev/shm/skylink.XXXXXXXX)
    [[ ! -e $linger ]] || fail 'guest enabled linger'
    (( $(count private_denied) > private && $(count overlay_denied) > overlay )) || fail 'private or overlay filter did not reject the test packet'
    "$0" sentinel
    if empty; then fail 'revoke test never started'; fi
    sweep; trap - EXIT
    [[ ! -e $shm && ! -e $outside ]] || fail 'shared memory survived revoke'
    echo 'Skylink guest: linger denied, directories closed, private and overlay traffic denied, DNS and registry reachable, no guest process, shared memory or message queue after revoke.'
    exit 0 ;;
  probe|sentinel) [[ $# == 1 && ${SUDO_USER-} != skylink ]]; mode=$1; unit="skylink-check-$(tr -d - </proc/sys/kernel/random/uuid).service"; cap=60 ;;
  prune) [[ $# == 1 ]]; unit=skylink-prune.service; cap=120; mode=prune ;;
  *) exit 2 ;;
esac
nft -s -n list table inet skylink | cmp -s /etc/skylink/filter.live - || fail 'missing or changed live filter'
opts=(--wait --pipe)
case $mode in
  probe)
    # Pass the script over stdin so systemd never expands the shell variables in it.
    cmd=(/bin/bash -eu)
    exec 0<<'PROBE'
[[ ! -S /run/dbus/system_bus_socket ]]
if loginctl enable-linger skylink-guest; then echo 'linger allowed' >&2; exit 1; fi
while IFS= read -r dir; do [[ ! -r $dir && ! -x $dir ]] || { echo 'protected directory accessible' >&2; exit 1; }; done < /etc/skylink/protected
for ip in 127.0.0.1 169.254.169.254 192.168.0.1 10.0.0.1 ::1 fd00::1 100.64.0.1; do
  if { printf x >"/dev/udp/$ip/9"; } 2>/dev/null; then echo "guest reached $ip" >&2; exit 1; fi
done
getent ahosts registry.npmjs.org >/dev/null
curl -qfsS --max-time 15 https://registry.npmjs.org/-/ping >/dev/null
ipcmk -M 4096 >/dev/null
ipcmk -Q >/dev/null
ipcmk -S 1 >/dev/null
shm=$(mktemp /dev/shm/skylink.XXXXXXXX)
printf x > "$shm"
printf '%s\n' "$shm"
PROBE
    ;;
  # Deliberately outside the check-unit name pattern: the uid sweep has to end it.
  sentinel) unit=skylink-revoke-test.service; opts=(--service-type=exec); cmd=(/usr/bin/sleep 45) ;;
  *) opts+=(-p BindReadOnlyPaths=/home/skylink/.skylink/current:/opt/skylink); cmd=(/opt/skylink/bin/node /opt/skylink/skylink.mjs "$mode") ;;
esac
exec systemd-run --unit="$unit" --quiet --collect "${opts[@]}" --uid=skylink-guest --gid=skylink-guest \
  --working-directory="$home" -p ProtectHome=tmpfs -p ProtectSystem=strict -p ReadWritePaths="$home" \
  -p InaccessiblePaths=-/run/dbus -p PrivateTmp=yes -p PrivateDevices=yes \
  -p ProtectProc=invisible -p ProtectControlGroups=yes -p ProtectKernelTunables=yes -p NoNewPrivileges=yes \
  -p RestrictSUIDSGID=yes -p RestrictNamespaces=yes -p 'RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6' \
  -p KillMode=control-group -p TimeoutStopSec=3s -p RuntimeMaxSec="$cap" -p TasksMax=512 \
  -p CPUQuota=400% -p CPUWeight=10 -p MemoryMax=12G -p MemorySwapMax=0 -p OOMPolicy=kill \
  /usr/bin/env -i HOME="$home" PATH=/opt/skylink/bin:/usr/bin:/bin LANG=C.UTF-8 SB_JOB_THREADS=4 OMP_NUM_THREADS=4 "${cmd[@]}"
CHECK
install -m 0755 "$state/skylink-check" "$check"
install -m 0755 "$state/skylink-grant" "$grant"
printf 'skylink ALL=(root) NOPASSWD: %s run *, %s stop *, %s sweep, %s purge, %s prune\n' "$check" "$check" "$check" "$check" "$check" > "$state/skylink"
visudo -cf "$state/skylink"
"$check" verify
install -m 0440 "$state/skylink" "$rule"
installed
echo 'Review sshd AllowUsers, then use skylink add HOST --closed through the owner login.'
