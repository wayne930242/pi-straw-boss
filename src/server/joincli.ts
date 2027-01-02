import { attach, type Caller, changed, end, extend, join, order, start, withCli, yours } from "../lineops.ts";
import { type Line, lineNames, ownsIn } from "../lines.ts";
import { borrowHint, readLoan, screenLines, standsText } from "../loan.ts";
import { missText, parseSpan } from "../linetext.ts";
import { seatOwner } from "../seat.ts";
import { TOP_SESSION } from "../turnmark.ts";
import { LOCK_NAME } from "./trainlock.ts";
import { callerOf, parseTurn, readOptions } from "./turnargs.ts";
import { cliCommand } from "./version.ts";

// `cli.mjs turn join | start | end | extend | attach | order` (docs/specs/2026-12-23-baton.md): one change of a line each, made at once by this process (lineops.ts). Nothing waits here and no server is asked: at the turn the
// sb server wakes the session, and with no server running the offer still stands in the table for `turn start`.

export const JOINED = new Set(["join", "start", "end", "extend", "attach", "order"]);
export interface JoinIo { stateDir: string; env: NodeJS.ProcessEnv; cwd?: string; out(text: string): void; err(text: string): void; now(): number; open(line: string): Line; usage(why: string): number }

/** On a screen line: how the loan of his computer stands for this session, and before a turn of one without it how to borrow it. */
export function loanText(stateDir: string, line: string, { session, top }: { session: string; top?: string }, now: number, end = false): string | undefined {
	if (!screenLines(stateDir).includes(line)) return undefined;
	const owns = ownsIn(stateDir), mine = (holder: string) => owns(holder, session) || (top !== undefined && owns(holder, top)), file = readLoan(stateDir);
	return standsText(file, mine, now, end) ?? (end ? undefined : borrowHint(file, mine, now));
}
export async function runJoined(sub: string, argv: readonly string[], io: JoinIo): Promise<number> {
	const cli = (text: string) => withCli(text, cliCommand()), say = (text: string) => (io.out(`${cli(text)}\n`), 0);
	try {
		if (sub === "join") {
			const asked = parseTurn("join", argv, io.env, io.now(), io.cwd ?? process.cwd());
			if (typeof asked === "string") return io.usage(asked);
			const line = io.open(asked.line), by = callerOf(io.stateDir, io.env), done = await changed(line, (t) => join(t, line.name, asked.req, by, io.now())), hint = missText(line.past(), asked.req.key, asked.req.est);
			// A free line offers the turn in that same step; the caller is here, so no message wakes it.
			const offered = await changed(line, (t) => { const at = t.find(done.id); if (at?.k === undefined || at.entry.state !== "offered") return false; t.put({ ...at.entry, told: io.now() }, at.k); return true; });
			return say([done.text, offered && !done.text.includes("turn start") ? `your turn is here: cli.mjs turn start ${done.id} takes it within 5 minutes` : undefined, offered ? undefined : "sb wakes this session at its turn", hint, loanText(io.stateDir, line.name, asked.req, io.now())].filter(Boolean).join("\n"));
		}
		const read = readOptions(argv, ["line", "by", "to", "before"], ["failed", "yield"], 1);
		if (typeof read === "string") return io.usage(read);
		const { flags, words: [id], rest } = read, allowed: Record<string, readonly string[]> = { start: [], end: ["failed", "yield"], extend: ["by"], attach: ["to"], order: ["before"] }, odd = Object.keys(flags).find((f) => f !== "line" && !allowed[sub]!.includes(f));
		if (odd || rest.length) return io.usage(odd ? `turn ${sub} takes no --${odd}` : `turn ${sub} takes no program`);
		if (flags.line !== undefined && !LOCK_NAME.test(flags.line)) return io.usage("--line needs a line's name");
		if (flags.failed !== undefined && flags.yield !== undefined) return io.usage("--failed or --yield, not both");
		const more = sub === "extend" ? parseSpan(flags.by ?? "") : 0;
		if (more === undefined) return io.usage("turn extend needs --by, a time such as 10m");
		if (sub === "attach" && !flags.to) return io.usage("turn attach needs --to, the entry that carries the run");
		if (sub === "order" && !(id && flags.before)) return io.usage("turn order needs an entry and --before another");
		const by = callerOf(io.stateDir, io.env), line = lineFor(io, by, id, flags.line), now = io.now(), me = { session: by.session, top: io.env[TOP_SESSION] };
		if (sub === "start") { const { started, text } = await changed(line, (t) => start(t, line.name, by, id, now)); return (say([text, started ? loanText(io.stateDir, line.name, me, now) : undefined].filter(Boolean).join("\n")), started ? 0 : 1); }
		if (sub === "end") return say([await changed(line, (t) => end(t, line.name, by, id, flags.yield !== undefined ? "yielded" : flags.failed !== undefined ? "failed" : "done", now)), loanText(io.stateDir, line.name, me, now, true)].filter(Boolean).join("\n"));
		if (sub === "extend") return say(await changed(line, (t) => extend(t, line.name, by, id, more)));
		if (sub === "attach") return say(await changed(line, (t) => attach(t, line.name, by, id, flags.to!, now)));
		return say(await changed(line, (t) => order(t, line.name, id!, flags.before!, now, (e) => e.project !== undefined && seatOwner(io.stateDir, "leads", e.project) === by.session)));
	} catch (error) {
		return (io.err(`sb: ${cli((error as Error).message)}\n`), 1);
	}
}

/** The line a call means: the one named, else the one the entry is on, else the only one with a joined entry of the caller. */
function lineFor(io: JoinIo, by: Caller, id: string | undefined, named: string | undefined): Line {
	if (named !== undefined) return io.open(named);
	const found = lineNames(io.stateDir).filter((name) => { const look = io.open(name).look(), all = [...look.holders.flatMap((h) => h.entry ?? []), ...look.waiters.map((w) => w.entry)]; return all.some((e) => (id !== undefined ? e.id === id : e.kind === "join" && yours(by, e))); });
	if (found.length === 1) return io.open(found[0]!);
	throw new Error(id !== undefined ? `no entry ${id} is on any line: it left the line, or its turn is over` : found.length ? `you have entries on ${found.join(" and ")}: name the entry or its --line` : "you have no joined entry on any line: cli.mjs turn join makes one");
}
