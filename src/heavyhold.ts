import { mkdirSync, readFileSync, renameSync, statfsSync, statSync } from "node:fs";
import { join } from "node:path";
import { capDir, clock, readDevice } from "./capacity.ts";
import { type HeavyClass, scriptCall } from "./heavy.ts";
import { shellCalls } from "./heavy/commands.ts";
import { core, nameOf } from "./heavy/prefix.ts";
import { lineageHead } from "./pool/lineage.ts";
import { PRESSURE } from "./pressurefigures.ts";
import { lockDirOf, takeLock } from "./server/trainlock.ts";
import { hex, type SlotLog, slotFiles } from "./slotfiles.ts";

// A hold on heavy work (docs/how-it-works.md, "A hold on heavy work"): somebody stops the tests, builds or browser runs of this computer for a while, as when its disk is nearly full. The holds stand in one file, `<state dir>/locks/heavy/holds.json`,
// beside the slots they close. The two tables ask it at the one place where each gives out a turn (heavyslots.ts `try`, lines.ts `try`), so no caller has a rule of its own.
// - A hold always has an end, 6 hours ahead at most, so an owner that is gone locks nobody out. It is a time of the clock: a restart or a sleep neither loses nor prolongs it.
// - It may end sooner, once so much of the disk is free or the memory has eased. Whoever looks and finds that writes the end down, so a disk that fills again does not bring the hold back.
// - A file that does not read holds nobody.
// This is not the hold of a teammate's box (hold.ts).

export type HoldScope = HeavyClass | "all";
export const HOLD_SCOPES: readonly HoldScope[] = ["test", "build", "browser", "all"];
/** How far ahead a hold may end. */
export const HOLD_MAX_MS = 6 * 3600_000;
/** How long an ended hold stays in the file, for the words to those who waited for it. */
const KEEP_MS = 24 * 3600_000;
/** 1: the memory is at ease, 2: short, 3: scarce, by the figures at which sb's own pressure level goes down again (pressurefigures.ts). */
export type MemoryStep = 1 | 2 | 3;
/** A session the owner let through; `text`: only for commands that contain it. */
export interface HoldExcept { session: string; text?: string; at: number }
export type HoldEnd = { at: number; why: "disk" | "pressure" } | { at: number; why: "by"; by: string };
export interface HeavyHold {
	id: string; /** Who started it. */ session: string; name: string; /** The boss did: in his own turn of that session, or from a terminal. */ boss?: true; /** A tower did: its runs come and go, so any of them speaks for it. */ tower?: true; why: string; scope: HoldScope; from: number; until: number;
	/** Ends it once this many bytes are free. */ disk?: number; /** Ends it once the memory is at this step or below. */ pressure?: MemoryStep;
	/** Who set the end last, where somebody extended it; `was`: the end before others than the boss did. */ extended?: { name: string; boss?: true; was: number };
	except: HoldExcept[]; ended?: HoldEnd;
}
/** Work that a hold may stop: its class, every id its session goes by, and the whole command; `typed`: as it was typed, where sb quoted it or made its path absolute. */
export interface HeldFor { class: HeavyClass; ids: readonly string[]; command?: string; typed?: string; /** It carries the boss's bypass. */ boss?: boolean }
/** What a table asks: the holds that stand now, and those of them that stop this work, the longest-standing first. */
export interface HoldReader { standing(): HeavyHold[]; over(who: HeldFor): HeavyHold[] }
/** The readings a hold may end by; undefined where one is not known, which ends nothing. */
export interface HoldReadings { disk(): number | undefined; memory(): MemoryStep | undefined }

const dirOf = (stateDir: string) => join(lockDirOf(stateDir), "heavy");
export const holdsFile = (stateDir: string) => join(dirOf(stateDir), "holds.json");

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const str = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 1000;
const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isExcept = (x: unknown): x is HoldExcept => object(x) && str(x.session) && (x.text === undefined || str(x.text));
const isHold = (h: unknown): h is HeavyHold => object(h) && str(h.id) && str(h.session) && str(h.name) && str(h.why) && HOLD_SCOPES.includes(h.scope as HoldScope) && num(h.from) && num(h.until) && (h.disk === undefined || num(h.disk)) && (h.pressure === undefined || num(h.pressure)) && Array.isArray(h.except) && h.except.every(isExcept) && (h.extended === undefined || (object(h.extended) && str(h.extended.name) && num(h.extended.was))) && (h.ended === undefined || object(h.ended));

const told = new Map<string, number>();
/** Every hold in the file, ended ones too. One that does not read is none, and is logged once for each state of the file. */
export function readHolds(stateDir: string, log?: SlotLog): HeavyHold[] {
	const file = holdsFile(stateDir);
	let raw: string;
	try { raw = readFileSync(file, "utf8"); } catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? [] : (bad(file, (error as Error).message, log), []); }
	try {
		const read: unknown = JSON.parse(raw);
		if (!object(read) || !Array.isArray(read.holds)) throw new Error("no list of holds");
		const holds = read.holds.filter(isHold);
		if (holds.length < read.holds.length) bad(file, `${read.holds.length - holds.length} of ${read.holds.length} holds cannot be read`, log);
		return holds;
	} catch (error) { return (bad(file, (error as Error).message, log), []); }
}
function bad(file: string, text: string, log?: SlotLog) {
	const at = (() => { try { return statSync(file).mtimeMs; } catch { return 0; } })();
	if (!log || told.get(file) === at) return;
	told.set(file, at);
	log("hold-unreadable", { text: text.slice(0, 200) });
}

/** What sb measures: the free space where its state folder lies, and the memory as the server's last device row has it. */
export const readingsOf = (stateDir: string, now: () => number): HoldReadings => ({
	disk() { try { const s = statfsSync(stateDir); return s.bavail * s.bsize; } catch { return undefined; } },
	memory() {
		const row = readDevice(capDir(join(stateDir, "board")), now()), { amberOut: easy, redOut: short } = PRESSURE;
		if (row?.memPct === undefined) return undefined;
		const under = (mem: number, grow: number, full: number) => row.memPct! >= mem && (row.swapGrowPct ?? 0) < grow && (row.psiFull60 ?? 0) < full;
		return under(easy.mem, easy.signals.swapGrowPct, short.signals.psiFull60) ? 1 : under(short.mem, short.signals.swapGrowPct, short.signals.psiFull60) ? 2 : 3;
	},
});
/** Why a hold is over by a reading now. */
export function metBy(h: Pick<HeavyHold, "disk" | "pressure">, r: HoldReadings): "disk" | "pressure" | undefined {
	const free = h.disk === undefined ? undefined : r.disk(), step = h.pressure === undefined ? undefined : r.memory();
	return free !== undefined && free >= h.disk! ? "disk" : step !== undefined && step <= h.pressure! ? "pressure" : undefined;
}

/** The words of `args` without its flags and the values of those in `valued`. */
const wordsOf = (args: readonly string[], ...valued: string[]) => args.filter((a, i) => !a.startsWith("-") && !valued.includes(args[i - 1] ?? ""));
/** A program or a script of that name, wherever it lies: `deploy`, `./scripts/rollback.sh`; not `deploy-check` or `deploy:docs`, which may do anything. */
const named = (word = "") => /^(?:deploy|rollback)(?:\.\w+)?$/.test(nameOf(word)), does = (word?: string) => word === "deploy" || word === "rollback";
/** Whether one segment deploys or rolls back: by the name of its program, script or make target, or as a release tool sb knows. The words beside another tool say nothing (`ssh deploy uptime`). */
function release([first = "", ...args]: readonly string[]): boolean {
	const tool = nameOf(first).replace(/@.*$/, ""); // `npx vercel@latest`
	if (args.includes("--help")) return false;
	if (named(first)) return true;
	switch (tool) {
		case "make": case "gmake": return wordsOf(args, "-C", "--directory", "-f", "--file", "--makefile", "-I", "--include-dir", "-o", "--old-file", "-W", "--what-if").some(named);
		case "npm": case "pnpm": case "yarn": case "bun": return named(scriptCall(tool, args)?.script);
		case "sh": case "bash": case "zsh": case "dash": return named(wordsOf(args, "-o", "-O")[0]);
		case "node": case "tsx": return !args.includes("--test") && named(wordsOf(args, "-r", "--require", "--import", "--loader", "--env-file")[0]);
		case "python": case "python3": return named(wordsOf(args)[0]);
		case "vercel": { const [word] = wordsOf(args, "--cwd", "-A", "--local-config", "-Q", "--global-config", "-t", "--token", "-S", "--scope", "-T", "--team"); return word === undefined || /^[.~/]/.test(word) ? args.includes("--prod") : does(word) || word === "redeploy"; }
		case "wrangler": { const [word = "", next] = wordsOf(args, "-c", "--config", "--cwd", "-e", "--env", "--env-file"); return does(word) || (["pages", "versions", "triggers"].includes(word) && next === "deploy"); }
		case "netlify": case "ntl": return does(wordsOf(args, "--auth", "--filter", "-s", "--site")[0]);
		case "fly": case "flyctl": return does(wordsOf(args, "-a", "--app", "-c", "--config", "-t", "--access-token")[0]);
		case "firebase": return does(wordsOf(args, "-P", "--project", "-c", "--config", "--token", "--account")[0]);
		case "kubectl": { const [word, next] = wordsOf(args, "-n", "--namespace", "--context", "--cluster", "--kubeconfig", "--user", "-s", "--server", "--token"); return word === "rollout" && (next === "undo" || next === "restart"); }
		default: return false;
	}
}
/** Whether a command deploys or rolls back. It is never held, even where a build is a part of it. */
export function releases(command: string): boolean {
	try { return shellCalls(command, core, () => []).some(({ argv }) => release(argv)); } catch { return false; }
}

/** Whether an exception names one of `ids`: whole, by its first 8 characters or more, or a session that handed over to it. */
const names = (x: HoldExcept, ids: readonly string[], heir: (session: string) => string) => ids.some((id) => id === x.session || (x.session.length >= 8 && id.startsWith(x.session))) || ids.includes(heir(x.session));
/** The holds of `standing` that stop this work. */
export function covering(standing: readonly HeavyHold[], who: HeldFor, heir: (session: string) => string = (s) => s): HeavyHold[] {
	const over = who.boss ? [] : standing.filter((h) => (h.scope === "all" || h.scope === who.class) && !h.except.some((x) => (x.text === undefined || who.command?.includes(x.text) || who.typed?.includes(x.text)) && names(x, who.ids, heir)));
	return over.length && who.command !== undefined && releases(who.command) ? [] : over.sort((a, b) => a.from - b.from);
}
/** The holds of a state folder, read anew at each question. */
export function holdReader(stateDir: string, now: () => number, log?: SlotLog, readings: HoldReadings = readingsOf(stateDir, now)): HoldReader {
	const standing = () => readHolds(stateDir, log).filter((h) => {
		if (h.ended || now() >= h.until || h.until - now() > HOLD_MAX_MS + 60_000) return false; // one further ahead was written by hand, or the clock was set back
		const why = metBy(h, readings);
		if (!why) return true;
		try { if (changeHolds(stateDir, now(), (all) => { const it = all.find((x) => x.id === h.id); if (it && !it.ended) it.ended = { at: now(), why }; })) log?.("hold-ended", { id: h.id, why }); } catch { /* the next look writes it */ }
		return false;
	});
	return { standing, over: (who) => covering(standing(), who, (session) => { try { return lineageHead(stateDir, session); } catch { return session; } }) };
}

/** Changes the file in one step; undefined while another process is in it. What `work` throws leaves it as it was. */
export function changeHolds<T>(stateDir: string, now: number, work: (holds: HeavyHold[]) => T): { done: T } | undefined {
	const dir = dirOf(stateDir);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const lock = takeLock(dir, "holds", { train: "hold", step: 0 });
	if (!lock.ok) return undefined;
	try {
		const holds = readHolds(stateDir).filter((h) => now - (h.ended?.at ?? h.until) < KEEP_MS), done = work(holds);
		slotFiles(dir, Date.now, () => true).finished(dir, "holds", JSON.stringify({ v: 1, holds }), (temp) => renameSync(temp, holdsFile(stateDir)));
		return { done };
	} finally { lock.release(); }
}
export const newHoldId = () => hex(4);

/** The ids a process's session goes by. */
export const idsOf = (env: NodeJS.ProcessEnv, ...more: (string | undefined)[]): string[] => [...new Set([...more, env.PI_INTERCOM_SESSION_ID, env.PI_SESSION_ID, env.PI_SUBAGENT_ID].filter((x): x is string => Boolean(x)))];

// ---- the words

export const sizeText = (bytes: number) => `${Math.round(bytes / 1e8) / 10} GB`;
export const STEP_TEXT: Readonly<Record<MemoryStep, string>> = { 1: "at ease (1)", 2: "short (2)", 3: "scarce (3)" };
/** `12:59 at the latest, or once 40 GB are free`. */
export const endsText = (h: HeavyHold, now: number) => `${clock(h.until, now)}${h.disk !== undefined || h.pressure !== undefined ? ` at the latest, or once ${[h.disk !== undefined && `${sizeText(h.disk)} are free`, h.pressure !== undefined && `the memory is ${STEP_TEXT[h.pressure]}${h.pressure > 1 ? " or better" : ""}`].filter(Boolean).join(" or ")}` : ""}`;
/** Who set the end of a hold the boss started, where he did not. */
export const laterBy = (h: Pick<HeavyHold, "boss" | "extended">) => (h.boss && h.extended && !h.extended.boss ? h.extended.name : undefined);
/** `held by lead until 12:59`: beside a place in a list. */
export const heldBy = (h: Pick<HeavyHold, "name" | "until" | "boss" | "extended">, now: number) => `held by ${h.boss ? "the boss" : h.name} until ${clock(h.until, now)}${laterBy(h) ? ` (extended by ${laterBy(h)})` : ""}`;
/** The row of a list: what is held, by whom, why and until when. */
export const holdText = (h: HeavyHold, now: number) => `heavy work held (${h.scope}) by ${h.boss ? `the boss${h.session === "terminal" ? "" : `, through ${h.name}`}` : h.name}, ${h.id}, since ${clock(h.from, now)} until ${endsText(h, now)}${h.extended && !(h.boss && h.extended.boss) ? `, extended by ${h.extended.boss ? "the boss" : h.extended.name}` : ""}: ${h.why}`;
/** Whose word it is, so nobody takes a session's hold for the boss's. */
const whose = (h: HeavyHold, now: number) => (laterBy(h) ? `The boss started it, until ${clock(h.extended!.was, now)}; the later end is ${laterBy(h)}'s, not his.` : h.boss ? "The boss started it." : `It is ${h.name}'s hold, not the boss's.`);
/** How work that cannot wait is let through. */
export const askText = (h: HeavyHold, ids: readonly string[], cli: string) => `${h.session === "terminal" ? "tell the boss, who started it in a terminal" : h.tower ? "ask the tower (call_tower)" : `ask ${h.name} by intercom (session ${h.session})`} for an exception, which is \`${cli} hold except ${h.id} --session ${ids[0] ?? "ID"}\`, with \`--with TEXT\` for commands that contain that text only`;
/** Why a held command does not start, said once by the process that waits. */
export const waitsText = (holds: readonly HeavyHold[], ids: readonly string[], cli: string, now: number) => `${holds.map((h) => `${holdText(h, now)}. ${whose(h, now)}`).join(" ")} This keeps its place and starts after that. If it cannot wait, ${holds.map((h) => askText(h, ids, cli)).join("; and ")}.`;
/** The refusal of a command that nobody can leave waiting. `monitor`: the session has MonitorCreate. */
export const refusalText = (what: string, holds: readonly HeavyHold[], ids: readonly string[], cli: string, now: number, monitor = true) => [
	`sb: not run, since ${what} is heavy work, and that is held now.`, ...holds.map((h) => `${holdText(h, now)}. ${whose(h, now)}`),
	`It cannot wait? ${holds.map((h) => askText(h, ids, cli)).join("; and ")}.`,
	monitor
		? `It can wait? Start it with MonitorCreate, alone or as \`${cli} turn run --line NAME --what TEXT --est 10-20m -- PROGRAM\`: it stands in line and starts by itself after the hold. Light commands run as ever.`
		: "It can wait? Start the same command again once the hold is over. Light commands run as ever.",
].join("\n");
/** Why a hold no longer stops somebody. */
export const overText = (h: HeavyHold | undefined, now: number) => (!h ? "The hold on heavy work is over" : `${h.boss ? "The boss's" : `${h.name}'s`} hold on heavy work ${h.ended ? `is over (${h.ended.why === "by" ? `ended by ${h.ended.by}` : h.ended.why === "disk" ? `${sizeText(h.disk ?? 0)} are free` : "the memory has eased"})` : now >= h.until ? "is over (its time came)" : "lets you through"}`);
