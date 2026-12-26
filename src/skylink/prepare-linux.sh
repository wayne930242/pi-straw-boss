#!/usr/bin/env bash
set -euo pipefail

# Run once as the host owner. Do not grant an ordinary SSH key to either service account.
printf '%s\n' \
  'Create skylink (forced SSH commands only) and skylink-guest (no login).' \
  'Deny both accounts access to the supplied owner and work directories by ACL.' \
  'Install root-owned grants, a guest-only network filter and its boot unit.' \
  'Permit skylink to start and stop only the guest sandbox through sudo.' \
  'This does not edit sshd or install Skylink. If AllowUsers is set, add skylink to it in the host configuration.'
if [[ $# != 3 || $1 != --apply ]]; then
  echo 'To apply: sudo bash prepare-linux.sh --apply OWNER_HOME WORK_DIRECTORY'
  exit 0
fi
[[ $EUID == 0 && -d /run/systemd/system && -f /sys/fs/cgroup/cgroup.controllers ]]
for cmd in useradd setfacl nft visudo systemctl systemd-run getent flock; do command -v "$cmd" >/dev/null; done
for dir in "$2" "$3"; do
  [[ $dir == /* && $dir != / && -d $dir && $(realpath "$dir") == "$dir" ]]
done
for user in skylink skylink-guest; do
  if getent passwd "$user" >/dev/null; then echo "Refusing existing account: $user" >&2; exit 1; fi
done
for file in /etc/skylink /var/lib/skylink-guest /home/skylink /usr/local/sbin/skylink-{check,grant} /etc/sudoers.d/skylink /etc/systemd/system/skylink-filter.service; do
  [[ ! -e $file && ! -L $file ]] || { echo "Refusing existing path: $file" >&2; exit 1; }
done
if nft list table inet skylink >/dev/null 2>&1; then echo 'Refusing existing filter' >&2; exit 1; fi
umask 022
useradd --system --create-home --user-group --home-dir /home/skylink --shell /bin/sh skylink
useradd --system --create-home --user-group --home-dir /var/lib/skylink-guest --shell /usr/sbin/nologin skylink-guest
chmod 0700 /home/skylink /var/lib/skylink-guest
setfacl -n -m u:skylink:---,u:skylink-guest:--- "$2" "$3"
install -d -m 0755 /etc/skylink /usr/local/sbin
printf '{}\n' > /etc/skylink/permissions.json
cat > /usr/local/sbin/skylink-grant <<'GRANT'
#!/usr/bin/env bash
set -euo pipefail
[[ $EUID == 0 && $# == 1 && $1 =~ ^[a-f0-9]{32}$ ]]
cd /etc/skylink
exec 9>grants.lock
flock -n 9
if [[ -f computer && $(<computer) != "$1" ]]; then
  echo 'Only one guest computer per sandbox. Do not reuse another computer’s cache.' >&2
  exit 1
fi
printf '%s\n' "$1" > computer
ask() {
  local reply=''
  read -r -p "$1 [y/N] " reply </dev/tty || true
  if [[ $reply =~ ^([yY]|[yY][eE][sS])$ ]]; then printf true; else printf false; fi
}
connect=$(ask "Allow $1 to connect?")
lend=$(ask 'Allow arbitrary code as skylink-guest, including access to its other runs?')
duty=$(ask 'Allow remote duty (reserved; grants nothing yet)?')
tmp=$(mktemp ./permissions.XXXXXXXX)
printf '{"%s":{"connect":%s,"lend":%s,"duty":%s}}\n' "$1" "$connect" "$lend" "$duty" > "$tmp"
chmod 0644 "$tmp"
mv -f "$tmp" permissions.json
GRANT
cat > /etc/skylink/filter.nft <<'FILTER'
table inet skylink {
  chain output {
    type filter hook output priority -10; policy accept;
    meta skuid != "skylink-guest" return
    ip daddr 127.0.0.53 udp dport 53 accept
    ip daddr 127.0.0.53 tcp dport 53 accept
    oifname "tailscale*" reject
    fib daddr type { local, broadcast, multicast } reject
    ip daddr { 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16, 224.0.0.0/4 } reject
    ip6 daddr { ::/128, ::1/128, fc00::/7, fe80::/10, ff00::/8 } reject
  }
}
FILTER
cat > /etc/systemd/system/skylink-filter.service <<UNIT
[Unit]
Description=Limit Skylink guest network access
After=nftables.service
[Service]
Type=oneshot
ExecStart=$(command -v nft) -f /etc/skylink/filter.nft
RemainAfterExit=yes
[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now skylink-filter.service
cat > /usr/local/sbin/skylink-check <<'CHECK'
#!/usr/bin/env bash
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
[[ $EUID == 0 ]]
case ${1-} in
  stop|run)
    [[ $2 =~ ^[a-f0-9]{32}$ ]]
    unit="skylink-check-$2.service"
    if [[ $1 == stop && $# == 2 ]]; then exec systemctl stop "$unit"; fi
    [[ $1 == run && $# == 3 && $3 =~ ^[1-9][0-9]{0,4}$ && $3 -le 86400 ]]
    cap=$3; mode=guest ;;
  sweep)
    [[ $# == 1 ]]
    systemctl list-units --no-legend --plain 'skylink-check-*.service' | while read -r unit _; do
      if [[ $unit =~ ^skylink-check-[0-9a-f]{32}\.service$ ]]; then systemctl stop "$unit"; fi
    done
    exit 0 ;;
  prune) [[ $# == 1 ]]; unit=skylink-prune.service; cap=120; mode=prune ;;
  *) exit 2 ;;
esac
nft list chain inet skylink output >/dev/null
home=/var/lib/skylink-guest
# The guest needs Node and npm, not a readable runner home. The service owns all descendants, even after setsid.
exec systemd-run --unit="$unit" --quiet --wait --pipe --collect --uid=skylink-guest --gid=skylink-guest \
  --working-directory="$home" -p ProtectHome=tmpfs -p ProtectSystem=strict -p ReadWritePaths="$home" \
  -p BindReadOnlyPaths=/home/skylink/.skylink/current:/opt/skylink -p PrivateTmp=yes -p PrivateDevices=yes \
  -p ProtectProc=invisible -p ProtectControlGroups=yes -p ProtectKernelTunables=yes -p NoNewPrivileges=yes \
  -p RestrictSUIDSGID=yes -p RestrictNamespaces=yes -p 'RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6' \
  -p KillMode=control-group -p TimeoutStopSec=3s -p RuntimeMaxSec="$cap" -p TasksMax=512 \
  -p CPUQuota=400% -p CPUWeight=10 -p MemoryMax=12G -p MemorySwapMax=0 -p OOMPolicy=kill \
  /usr/bin/env -i HOME="$home" PATH=/opt/skylink/bin:/usr/bin:/bin LANG=C.UTF-8 SB_JOB_THREADS=4 OMP_NUM_THREADS=4 \
  /opt/skylink/bin/node /opt/skylink/skylink.mjs "$mode"
CHECK
chmod 0755 /usr/local/sbin/skylink-{check,grant}
printf 'skylink ALL=(root) NOPASSWD: /usr/local/sbin/skylink-check *\n' > /etc/skylink/sudoers
visudo -cf /etc/skylink/sudoers
install -m 0440 /etc/skylink/sudoers /etc/sudoers.d/skylink
echo 'Review sshd AllowUsers, then use skylink add HOST --closed through the owner login.'
