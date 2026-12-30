import { readdirSync } from "node:fs";
import { join } from "node:path";
import { capDir, clock, readCaps, readDevice } from "../capacity.ts";
import { changeHolds, endsText, HOLD_MAX_MS, HOLD_SCOPES, type HeavyHold, type HoldReadings, holdReader, type HoldScope, holdText, idsOf, type MemoryStep, metBy, newHoldId, readingsOf, sizeText, STEP_TEXT } from "../heavyhold.ts";
import { heavyLog, type HeavyLog, readHeavyConfig } from "../heavyslots.ts";
import { ownsIn } from "../lines.ts";
import { parseAt, parseSpan, spanText } from "../linetext.ts";
import { sessionsDir } from "../revive.ts";
import { idOfFile } from "../stragglerscan.ts";
import { TURN_BOSS, TURN_REMOTE } from "../turnmark.ts";
import { NONCE_ENV } from "./runchild.ts";
import { oneLine, readOptions, sessionOf } from "./turnargs.ts";
import { cliCommand } from "./version.ts";

// `cli.mjs hold` (docs/how-it-works.md, "A hold on heavy work"): starts, extends and ends a hold on the heavy work of this computer, and lets single sessions through. It writes the file itself (heavyhold.ts), with or without a server.
// Who calls is read as `turn run` reads it, from the environment pi gives its shells: a subagent by its own mark, a session by its id, a tower by its role or its run's nonce, and the boss by the mark of his own turn, or by a shell of no
// session. Exit codes: 0 done, 1 refused, 2 usage.

export const HOLD_USAGE = `usage: cli.mjs hold start --scope test|build|browser|all --why TEXT --until 12:30|2h [--disk 40G] [--pressure 1|2]
       cli.mjs hold except [HOLD] --session ID [--with TEXT]
       cli.mjs hold extend [HOLD] --until 14:00|1h
       cli.mjs hold end [HOLD]
       cli.mjs hold list [--json]
  Stops the tests, builds and browser runs of this computer for a while. What runs already goes on; a bash call is refused with the way
  out, and heavy run and turn run wait and keep their places. Light commands, deployments, rollbacks and the boss's own turns are never held.
  start    for a main, a tower or the boss; a subagent asks its main
  except   lets one session through, or with --with only its commands that contain the text (4 characters or more); for
           the owner, a tower or the boss
  extend   another end, for the owner
  end      ends it now; for the owner, a tower or the boss
  --until  the end, at most 6 hours from now, always
  --disk   ends it sooner, once so much is free where sb keeps its state (40G)
  --pressure  ends it sooner, once the memory is at ease (1), or no more than short (2)
  HOLD     its id, needed only while more than one stands
`;
/** How short the text of an exception may be. */
const WITH_MIN = 4;
export interface HoldIo { stateDir: string; env: NodeJS.ProcessEnv; out(text: string): void; err(text: string): void; /** For tests: the clock, the readings, the log, and the wait for another process's change. */ now?(): number; readings?: HoldReadings; log?: HeavyLog; sleep?(ms: number): Promise<void> }

interface Who { session: string; name: string; boss: boolean; tower: boolean }
/** Who calls, or why it may change nothing. */
function callerIn({ env, stateDir }: HoldIo, now: number): Who | string {
	if (env.PI_SUBAGENT_ID?.trim()) return "a subagent neither starts nor changes a hold: ask your main (caller_ping)";
	if (env[TURN_REMOTE]?.trim()) return "a turn for a teammate neither starts nor changes a hold on this computer";
	const tower = env.STRAW_BOSS_ROLE === "tower" || Boolean(env[NONCE_ENV]?.trim()), { session } = sessionOf(env), plain = session === "terminal";
	const name = plain ? undefined : (() => { try { return readDevice(capDir(join(stateDir, "board")), now, Infinity)?.mains.find((m) => m.session === session)?.name; } catch { return undefined; } })();
	return { session, name: oneLine(name ?? "", 80) || (tower ? "the tower" : plain ? "the boss" : session.slice(0, 8)), tower, boss: Boolean(env[TURN_BOSS]) || (plain && !tower) };
}
/** The sessions this computer knows whose ids begin with `start`: by their session files, and the mains by their capacity files. Ids begin with the time, so those opened within a minute begin alike. */
function sessionsLike(start: string, { env, stateDir }: HoldIo): string[] {
	const ids = new Set(readCaps(capDir(join(stateDir, "board"))).map((c) => c.session)), list = (dir: string) => { try { return readdirSync(dir); } catch { return []; } }, root = sessionsDir(env);
	for (const folder of list(root)) for (const file of list(join(root, folder))) if (file.endsWith(".jsonl")) ids.add(idOfFile(file));
	return [...ids].filter((id) => id.startsWith(start)).sort();
}
/** `40G`, `1.5T`, `40`: bytes, in GB when no unit is said. */
function parseSize(text: string): number | undefined {
	const m = /^(\d+(?:\.\d+)?)\s*([MGT])?B?$/i.exec(text.trim()), n = m ? Number(m[1]) * { M: 1e6, G: 1e9, T: 1e12 }[(m[2] ?? "G").toUpperCase() as "M" | "G" | "T"] : 0;
	return n > 0 ? n : undefined;
}
/** The end `--until` names, or what is wrong with it. */
function endAt(text: string | undefined, now: number): number | string {
	if (text === undefined) return "hold needs --until, a time such as 12:30 or a duration such as 2h: a hold without an end would lock everybody out once its owner is gone";
	const span = parseSpan(text), read = span === undefined ? parseAt(text, now) : { at: now + span };
	if (typeof read === "string") return `--until ${text} is neither a time to come, such as 12:30, nor a duration, such as 2h`;
	return read.at - now > HOLD_MAX_MS ? `--until ${text} is ${spanText(read.at - now)} away; a hold ends within ${spanText(HOLD_MAX_MS)}, and its owner may extend it` : read.at > now ? read.at : `--until ${text} is past`;
}

export async function runHold(argv: string[], io: HoldIo): Promise<number> {
	const now = (io.now ?? Date.now)(), [sub, ...rest] = argv, readings = io.readings ?? readingsOf(io.stateDir, () => now), log = io.log ?? heavyLog(io.stateDir, io.env);
	const usage = (why: string) => (io.err(`${why}\n${HOLD_USAGE}`), 2), fail = (why: string) => (io.err(`sb: ${why}\n`), 1), say = (text: string) => (io.out(`${text}\n`), 0);
	const known: Record<string, [values: string[], switches: string[], words: number]> = { start: [["scope", "why", "until", "disk", "pressure"], [], 0], except: [["session", "with"], [], 1], extend: [["until"], [], 1], end: [[], [], 1], list: [[], ["json"], 0] };
	if (sub === undefined || !Object.hasOwn(known, sub)) return usage(sub === undefined ? "hold needs start, except, extend, end or list" : `unknown command hold ${sub}`);
	const read = readOptions(rest, ...known[sub]!);
	if (typeof read === "string" || read.rest.length) return usage(typeof read === "string" ? read : `unexpected argument ${read.rest[0]}`);
	const { flags, words: [id] } = read, reader = holdReader(io.stateDir, () => now, log, readings);
	const row = (h: HeavyHold) => `${holdText(h, now)}${h.except.length ? `; let through: ${h.except.map((x) => `${x.session}${x.text === undefined ? "" : ` for «${x.text}»`}`).join(", ")}` : ""}`;
	if (sub === "list") {
		const standing = reader.standing(), free = standing.some((h) => h.disk !== undefined) ? readings.disk() : undefined;
		if ("json" in flags) return say(JSON.stringify({ at: now, holds: standing }));
		return say([...standing.map(row), ...(free === undefined ? [] : [`${sizeText(free)} are free now`])].join("\n") || "no hold on heavy work stands");
	}
	const who = callerIn(io, now);
	if (typeof who === "string") return fail(who);
	/** One change of the file, once no other process is in it. */
	const change = async <T>(work: (holds: HeavyHold[]) => T): Promise<T> => {
		for (let i = 0; i < 100; i++) {
			const done = changeHolds(io.stateDir, now, work);
			if (done) return done.done;
			await (io.sleep ?? ((ms) => new Promise<void>((next) => setTimeout(next, ms))))(30);
		}
		throw new Error("another process is changing the holds: try again");
	};
	try {
		if (sub === "start") {
			const why = oneLine(flags.why ?? "", 200), scope = flags.scope as HoldScope, until = endAt(flags.until, now), disk = flags.disk === undefined ? undefined : parseSize(flags.disk), pressure = flags.pressure === undefined ? undefined : Number(flags.pressure);
			if (!HOLD_SCOPES.includes(scope)) return usage(`hold start needs --scope, one of ${HOLD_SCOPES.join(", ")}`);
			if (!why) return usage("hold start needs --why: a line on the reason, which everybody reads whom it stops");
			if (typeof until === "string") return usage(until);
			if (flags.disk !== undefined && disk === undefined) return usage(`--disk ${flags.disk} is not a size such as 40G`);
			if (pressure !== undefined && pressure !== 1 && pressure !== 2) return usage(`--pressure ${flags.pressure} is neither 1 (the memory is at ease) nor 2 (short at most)`);
			if (readHeavyConfig(io.stateDir).slots <= 0) return fail("the heavy slots of this computer are off (capacity.heavySlots: 0), so a hold would stop nothing");
			const h: HeavyHold = { id: newHoldId(), session: who.session, name: who.name, ...(who.boss ? { boss: true as const } : {}), ...(who.tower ? { tower: true as const } : {}), why, scope, from: now, until, ...(disk !== undefined ? { disk } : {}), ...(pressure !== undefined ? { pressure: pressure as MemoryStep } : {}), except: [] };
			const met = metBy(h, readings);
			if (met) return fail(`not started, since ${met === "disk" ? `${sizeText(readings.disk()!)} are free already` : `the memory is ${STEP_TEXT[readings.memory()!]} already`}: it would end at once`);
			await change((holds) => void holds.push(h));
			log("hold-started", { id: h.id, scope, session: who.session, untilMin: Math.round((until - now) / 60_000), ...(who.boss ? { boss: true } : {}) });
			return say(`${row(h)}\nWork that runs goes on. Let a session through with \`${cliCommand()} hold except ${h.id} --session ID\`; end it with \`${cliCommand()} hold end ${h.id}\` as soon as the reason is gone.${pressure !== undefined && readings.memory() === undefined ? " sb has no memory reading now, so only the time ends it until there is one." : ""}`);
		}
		const standing = reader.standing(), mine = (h: HeavyHold) => (h.boss === true && who.boss) || (h.tower === true && who.tower) || ownsIn(io.stateDir)(h.session, who.session);
		const h = id === undefined ? (standing.length === 1 ? standing[0] : undefined) : standing.find((x) => x.id === id);
		if (!h) return fail(!standing.length ? "no hold on heavy work stands" : id === undefined ? `${standing.length} holds stand, so name one: ${standing.map((x) => `${x.id} (${x.scope}, ${x.name})`).join(", ")}` : `no hold ${id} stands; there is ${standing.map((x) => x.id).join(", ")}`);
		const owner = mine(h);
		if (!(owner || (sub !== "extend" && (who.tower || who.boss)))) return fail(`${h.id} is ${h.boss ? "the boss's" : `${h.name}'s`} hold (session ${h.session}): ${sub === "extend" ? "only its owner extends it" : `its owner, a tower or the boss ${sub === "end" ? "ends it" : "lets somebody through"}`}`);
		/** Rewrites the hold as it is by now; false when it ended meanwhile. */
		const put = (work: (it: HeavyHold) => void) => change((holds) => { const it = holds.find((x) => x.id === h.id && !x.ended); if (it) (work(it), Object.assign(h, it)); return Boolean(it); });
		let ok: boolean;
		if (sub === "except") {
			const session = (flags.session ?? "").trim(), text = flags.with;
			if (session.length < 8 || session.length > 200) return usage("hold except needs --session: a session's id, or its first 8 characters or more");
			if (text !== undefined && text.trim().length < WITH_MIN) return usage(`--with needs at least ${WITH_MIN} characters of the commands it lets through: a shorter text is in nearly any command`);
			const like = session.length < 36 ? sessionsLike(session, io) : []; // a whole id is of one session
			if (like.length > 1 && !like.includes(session)) return fail(`${session} fits ${like.length} sessions: ${like.slice(0, 5).join(", ")}${like.length > 5 ? ", …" : ""}. Give the whole id; the refusal that the session got names it`);
			ok = await put((it) => { if (!it.except.some((x) => x.session === session && x.text === text)) it.except.push({ session, ...(text === undefined ? {} : { text }), at: now }); });
			if (ok) log("hold-except", { id: h.id, session, by: who.session });
		} else if (sub === "extend") {
			const until = endAt(flags.until, now);
			if (typeof until === "string") return usage(until);
			if (until <= h.until) return fail(`${h.id} stands until ${clock(h.until, now)} already; \`${cliCommand()} hold end ${h.id}\` ends it now`);
			ok = await put((it) => { it.extended = { name: who.name, ...(who.boss ? { boss: true as const } : {}), was: it.extended && !it.extended.boss ? it.extended.was : it.until }; it.until = until; });
			if (ok) log("hold-extended", { id: h.id, by: who.session, ...(who.boss ? { boss: true } : {}), untilMin: Math.round((until - now) / 60_000) });
		} else {
			ok = await put((it) => { it.ended = { at: now, why: "by", by: owner ? it.name : who.name }; });
			if (ok) log("hold-ended", { id: h.id, why: "by", by: who.session });
		}
		if (!ok) return fail(`${h.id} is over already`);
		return say(sub === "end" ? `the hold ${h.id} is over; what waited for it goes on by itself` : sub === "extend" ? `${h.id} stands until ${endsText(h, now)}` : row(h));
	} catch (error) { return fail((error as Error).message); }
}
