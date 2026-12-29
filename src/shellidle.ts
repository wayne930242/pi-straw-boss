import { execFileExe } from "./exe.mjs";

// Whether a terminal's shell sits at its prompt with nothing else running (docs/specs/2026-12-24-ade.md §4, "Closing an idle terminal"). It decides what a page may close with one press, so whatever cannot be read, or is not known, counts as running.
// Idle is all of: no other process has the terminal, in front, in the background, stopped or disowned, but for the prompt's own helpers; the pid is a shell by name (`exec vim` keeps the pid); the shell's group is the one in front;
// and its line editor is on: it takes each key itself and writes it itself. It does not while the shell works (`while :; do …`, `read x`), nor while a sourced script asks for one key (`read -k`, `read -n1`), which leaves the terminal's echo on.
// Seen as idle all the same: a text typed and not sent; a question asked with the line editor itself (`select`, `vared`, `read -e`, `read -sk1`); on a terminal with gitstatusd, a zsh job let go that has no program under it now.
// A program that made a session of its own has no terminal: it is not seen, and closing does not touch it, unless the shell holds that session's terminal (`zpty`).

/** One process that has a terminal, by the terminal's device number. */
export interface Proc { tty: number; pid: number; ppid: number; pgid: number; /** The group in front on its terminal. */ tpgid: number; name: string }
/** One look at the terminals of some shells: every process on them, and those whose line editor is on. */
export interface TtyReading { procs: Proc[]; raw: ReadonlySet<number> }

const SHELLS = new Set(["zsh", "bash", "fish", "sh", "dash", "ksh"]);

/** What runs in the terminal of `shell`, by name: undefined when nothing does, "" when nobody can say. */
export function runningOn(shell: number | undefined, reading: TtyReading | undefined): string | undefined {
	const me = reading?.procs.find((p) => p.pid === shell);
	if (!me) return "";
	const groups = Map.groupBy(reading!.procs.filter((p) => p.tty === me.tty && p !== me), (p) => p.pgid);
	// A prompt such as Powerlevel10k keeps gitstatusd and a few copies of its shell on every terminal, let go by the shell: a group of nothing else, that hangs on init and not on the shell, is its helper. Without gitstatusd there is no such prompt, and a copy of the shell is a job let go.
	const status = (p: Proc) => p.name.startsWith("gitstatusd"), prompt = [...groups.values()].flat().some(status);
	const helper = (group: Proc[]) => prompt && group.every((p) => (p.name === me.name || status(p)) && (p.ppid === 1 || group.some((q) => q.pid === p.ppid)));
	const busy = [...groups.values()].filter((g) => !helper(g)).flat();
	if (busy.length) return (busy.find((p) => p.pid === me.tpgid) ?? busy.find((p) => !SHELLS.has(p.name)) ?? busy[0]!).name;
	return SHELLS.has(me.name) && me.tpgid === me.pgid && reading!.raw.has(me.tty) ? undefined : me.name;
}

// One perl for every terminal at once: macOS and Linux both have it, and it can ask a terminal for its settings, which Node cannot. `ps` would do for the processes, but on a Mac with 1,500 of them it takes 0.8 s of a core each time, the table alone 5 ms.
// The table: on a Mac `sysctl kern.proc.all`, whose record (struct kinfo_proc) is the same 648 bytes on every 64-bit Mac; on Linux /proc/<pid>/stat. It must hold this very perl under its own parent, or the reading is thrown away.
// A terminal is opened without becoming anybody's own (O_NOCTTY) and without waiting, nothing is read from it, and its device number must be the one the process table named. Its line editor must be on before and after the table is read, so a command that starts meanwhile is seen as one or the other.
const SCRIPT = String.raw`
use strict; use Fcntl; use POSIX ();
my $mac = $^O eq 'darwin';
my %shell = map { $_ => 1 } @ARGV;
sub procs {
	my @all;
	if ($mac) {
		my $mib = pack 'i4', 1, 14, 0, 0;
		my $len = pack 'Q', 0;
		syscall(202, $mib, 4, 0, $len, 0, 0) == 0 or exit 1;
		my $room = unpack('Q', $len) + 65536;
		my $table = "\0" x $room;
		$len = pack 'Q', $room;
		syscall(202, $mib, 4, $table, $len, 0, 0) == 0 or exit 1;
		for (my $at = 0; $at + 648 <= unpack('Q', $len); $at += 648) {
			my ($pid, $name, $ppid, $pgid, $tty, $front) = unpack 'x40 l x199 Z17 x300 l l x4 l l', substr($table, $at, 648);
			push @all, [$tty, $pid, $ppid, $pgid, $front, $name];
		}
	} else {
		for my $file (glob '/proc/[0-9]*/stat') {
			open my $in, '<', $file or next;
			local $/;
			push @all, [$5, $1, $3, $4, $6, $2] if (<$in> // '') =~ /^(\d+) \((.*)\) \S (-?\d+) (-?\d+) -?\d+ (-?\d+) (-?\d+)/s;
		}
	}
	return @all;
}
sub raw {
	my $tty = shift;
	my $path = $mac ? sprintf('/dev/ttys%03d', $tty & 0xffffff) : '/dev/pts/' . ($tty & 0xff | $tty >> 12 & 0xfff00);
	sysopen(my $dev, $path, O_RDONLY | O_NOCTTY | O_NONBLOCK) or return 0;
	my $set = POSIX::Termios->new;
	return (stat $dev)[6] == $tty && $set->getattr(fileno $dev) && !($set->getlflag & (POSIX::ICANON | POSIX::ECHO));
}
my %tty = map { $_->[0] => 1 } grep { $shell{$_->[1]} && $_->[0] > 0 } procs();
my @raw = grep { raw($_) } keys %tty;
my @all = procs();
grep { $_->[1] == $$ && $_->[2] == getppid } @all or exit 1;
@raw = grep { raw($_) } @raw;
for (grep { $tty{$_->[0]} } @all) {
	$_->[5] =~ s/[^\x21-\x7e]+/ /g;
	print "@$_\n";
}
print "raw @raw\n";
`;

/** The terminals of these shells now; undefined when they cannot be read in time, or on Windows. `deadline`: in ms. */
export const readTtys = (shells: number[], deadline = 5000): Promise<TtyReading | undefined> => new Promise((done) => {
	if (process.platform === "win32") return done(undefined);
	try {
		execFileExe("perl", ["-e", SCRIPT, ...shells.map(String)], { deadline, maxBuffer: 16 << 20, env: { PATH: process.env.PATH, LC_ALL: "C" } }, (error, out) => done(error ? undefined : parseTtys(out)));
	} catch {
		done(undefined); // no perl here
	}
});
/** What the script wrote; its last line is the terminals whose line editor is on, and without it the reading was cut short. */
export function parseTtys(out: string): TtyReading | undefined {
	const lines = out.trimEnd().split("\n"), last = /^raw ?([\d ]*)$/.exec(lines.pop() ?? "");
	if (!last) return undefined;
	const procs = lines.map((line) => /^(\d+) (\d+) (\d+) (-?\d+) (-?\d+) (.*)$/.exec(line));
	return procs.every((x) => x !== null) ? { procs: procs.map(([, tty, pid, ppid, pgid, tpgid, name]) => ({ tty: Number(tty), pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid), tpgid: Number(tpgid), name: name!.trim() })), raw: new Set(last[1]!.split(" ").filter(Boolean).map(Number)) } : undefined;
}
