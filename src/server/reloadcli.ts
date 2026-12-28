import { envLocale, type Locale } from "../locale.ts";
import type { Asked } from "./procscli.ts";
import { LOOK_MS } from "./reloadpass.ts";

// `cli.mjs reload` (docs/specs/2026-12-09-command-center.md §5, A server op, not a script): asks the running sb server to start a reload pass, shows it (`reload status`), or cancels it (`reload cancel`).
// The pass lives in the server, so this command may exit and the pass goes on; `--watch` prints one JSONL progress line per look until it ends, for MonitorCreate, and a last `monitorOutcome` line.
// Exit codes: 0 done (a watch: the pass ended with nothing failed), 1 the server refused or was not reached (a watch: something failed or was skipped), 2 usage.

export const RELOAD_USAGE = "usage: cli.mjs reload [--session ID|NAME[,…]] [--except ID[,…]] [--stale] [--include-armed] [--deadline 30m] [--why TEXT] [--watch] [--json] | reload status [PASS] [--json] [--watch] | reload cancel PASS";
export interface ReloadIo { lang?: Locale; ask(request: { cmd: string } & Record<string, unknown>): Promise<Asked>; out(text: string): void; err(text: string): void; env: NodeJS.ProcessEnv; sleep?(ms: number): Promise<void> }

/** `30m`, `1h`, `90s`, or a number of minutes; undefined when it is none of them. */
export function durationMs(text: string): number | undefined {
	const m = /^(\d+(?:\.\d+)?)(s|m|h)?$/.exec(text.trim());
	return m ? Math.round(Number(m[1]) * { s: 1000, m: 60_000, h: 3_600_000 }[(m[2] ?? "m") as "s" | "m" | "h"]) : undefined;
}

export async function runReload(argv: string[], io: ReloadIo): Promise<number> {
	const zh = (io.lang ?? envLocale(io.env)) === "zh-TW";
	const usage = (why?: string) => (io.err(`${why ? `${why}\n` : ""}${RELOAD_USAGE}\n`), 2);
	const sub = argv[0] === "status" || argv[0] === "cancel" ? argv[0] : "start", rest = sub === "start" ? argv : argv.slice(1);
	const flags: Record<string, string | true> = {}, words: string[] = [];
	const values = sub === "start" ? ["session", "except", "deadline", "why"] : [], switches = sub === "start" ? ["stale", "include-armed", "watch", "json"] : sub === "status" ? ["json", "watch"] : [];
	for (let i = 0; i < rest.length; i++) {
		const a = rest[i]!;
		if (!a.startsWith("--")) { words.push(a); continue; }
		const f = a.slice(2);
		if (switches.includes(f)) flags[f] = true;
		else if (values.includes(f)) {
			if (rest[i + 1] === undefined || rest[i + 1]!.startsWith("--")) return usage(`--${f} needs a value`);
			if (flags[f] !== undefined) return usage(`duplicate option --${f}`);
			flags[f] = rest[++i]!;
		} else return usage(`unknown option ${a}`);
	}
	if (sub === "start" ? words.length : sub === "cancel" ? words.length !== 1 : words.length > 1) return usage(sub === "cancel" ? "reload cancel needs the pass: reload cancel r3" : `unexpected argument ${words.at(-1)}`);
	const json = flags.json === true, say = (r: Record<string, unknown>) => io.out(`${json ? JSON.stringify(r) : String(r.line)}\n`);
	const fail = (error: string) => (io.err(`${json ? JSON.stringify({ error }) : error}\n`), 1);
	if (sub === "cancel") {
		const r = await io.ask({ cmd: "reload-cancel", pass: words[0] });
		return r.ok ? (say(r.reply), 0) : fail(r.error);
	}
	let pass: string | undefined = words[0];
	if (sub === "start") {
		const deadline = flags.deadline === undefined ? undefined : durationMs(String(flags.deadline));
		if (flags.deadline !== undefined && (deadline === undefined || deadline < 60_000 || deadline > 24 * 3_600_000)) return usage("--deadline is 1m to 24h: 30m, 1h, 90s");
		if (flags.why !== undefined && (!String(flags.why).trim() || String(flags.why).length > 200)) return usage("--why is one line of 1 to 200 characters");
		// A main's shell carries its intercom id: it asks as that main, which the server lets start a pass only when it is this computer's standing main, and it goes last. A plain shell is the boss's
		// (a slip guard, as for `park --all`). A subagent's shell is refused here.
		if (io.env.PI_SUBAGENT_ID?.trim()) return fail("a subagent does not start a reload pass: ask the standing main on this computer");
		const me = io.env.PI_INTERCOM_SESSION_ID?.trim();
		const list = (flag: string | true | undefined) => typeof flag === "string" ? flag.split(",").map(s => s.trim()) : undefined;
		const sessions = list(flags.session), except = list(flags.except);
		for (const [flag, names] of [["session", sessions], ["except", except]] as const) if (names && (names.length > 64 || names.some(s => !s || s.length > 200 || /[\r\n]/.test(s)))) return usage(zh ? `--${flag} 請填 1 到 64 個工作階段識別碼` : `--${flag} needs 1 to 64 session ids`);
		const r = await io.ask({ cmd: "reload-start", ...(me ? { by: "command", session: me } : { by: "boss" }), ...(sessions?.length ? { sessions } : {}), ...(except ? { except } : {}), ...(flags.stale ? { stale: true } : {}), ...(flags["include-armed"] ? { armed: true } : {}), ...(deadline ? { deadlineMs: deadline } : {}), ...(flags.why ? { why: String(flags.why).trim() } : {}) });
		if (!r.ok) return fail(r.error);
		pass = (r.reply.pass as { id: string }).id;
		const unmatched = (r.reply.pass as { unmatched?: string[] }).unmatched;
		const action = r.reply.joined ? (zh ? "已加入執行中的重載" : "joined the running pass") : (zh ? "已啟動" : "started");
		const line = `${action}: ${String(r.reply.line)}${unmatched?.length ? ` · ${zh ? "找不到" : "no session matches"} ${unmatched.join(", ")}` : ""}`;
		if (flags.watch && (r.reply.joined || unmatched?.length)) io.out(`${JSON.stringify({ progress: { message: line } })}\n`);
		if (!flags.watch) {
			say({ ...r.reply, line });
			return 0;
		}
	}
	if (!flags.watch) {
		const r = await io.ask({ cmd: "reload-status", ...(pass ? { pass } : {}) });
		return r.ok ? (say(r.reply), 0) : fail(r.error);
	}
	return watch(io, pass);
}

/** One JSONL line per look until the pass ends, then its outcome; a server that stops answering ends the watch with 1. */
async function watch(io: ReloadIo, pass: string | undefined): Promise<number> {
	const sleep = io.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
	for (;;) {
		const r = await io.ask({ cmd: "reload-status", ...(pass ? { pass } : {}) });
		if (!r.ok) return (io.out(`${JSON.stringify({ monitorOutcome: { status: "blocked", message: r.error } })}\n`), 1);
		const p = r.reply.pass as { id: string; ended?: number; targets: { state: string }[] };
		pass = p.id;
		if (p.ended) {
			const bad = p.targets.some((t) => t.state === "failed" || t.state === "skipped");
			io.out(`${JSON.stringify({ monitorOutcome: { status: bad ? "blocked" : "done", message: String(r.reply.line) }, pass: p })}\n`);
			return bad ? 1 : 0;
		}
		io.out(`${JSON.stringify({ progress: { message: String(r.reply.line) } })}\n`);
		await sleep(LOOK_MS);
	}
}
