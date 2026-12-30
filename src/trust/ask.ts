import { where } from "../where.ts";
import { randomUUID } from "node:crypto";
import { lstatSync, watch as fsWatch } from "node:fs";
import { join } from "node:path";
import * as pi_ from "@earendil-works/pi-coding-agent"; // a namespace: the trust exports are missing in older pi, and a missing named import would fail the load
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { herdrSocket } from "../endpoint.ts";
import { answersLive, readRecord, type GuiRecord, type StartRead } from "../handover.ts";
import { alive } from "../remote.ts";
import { beganOf, startedLater, startOf } from "../startof.ts";
import { callServer } from "../server-call.ts";
import type { Kit } from "../state.ts";
import { answerFile, answerOf, ensureDir, MAX_FILE, readJson, remove, requestFile, resultFile, sweep, trustDir, writeAtomic } from "./files.ts";
import { canonical, digestOf, foundIn } from "./found.ts";
import { askOpened } from "./intent.ts";
import type { TrustChoice, TrustRequest, TrustResult } from "./types.ts";

// pi's own question "Trust project folder?" is drawn only in the pane's terminal, before this extension has joined any net. The `project_trust` handler asks the running GUI
// as well, through files in <state>/trust/ (docs/specs/2026-10-26-project-trust.md), and the first answer wins: a key in the terminal hands over to pi's prompt (which cannot be
// dismissed once drawn, so it is not drawn while the GUI asks), and an answer from the GUI is returned to pi as the decision. Whatever cannot be asked leaves pi's order untouched:
// the handler answers `undecided` and pi goes on as without it (a saved decision, `defaultProjectTrust`, then its own prompt).

export type Decision = { trusted: "yes" | "no" | "undecided"; remember?: boolean };
const UNDECIDED: Decision = { trusted: "undecided" };
const GONE_MS = 15_000, UP_EVERY_MS = 2000, POLL_MS = 500;
const STARTED = Symbol.for("pi-straw-boss.started");
const MAP: Record<TrustChoice, { decision: Decision; said: string }> = {
	trust: { decision: { trusted: "yes", remember: true }, said: "trusted, remembered" },
	once: { decision: { trusted: "yes" }, said: "trusted for this session" },
	no: { decision: { trusted: "no" }, said: "not trusted for this session" },
};
/** A path or name as it is printed to a terminal: control characters would be escape sequences. */
const plain = (text: string) => text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, "?");

export interface Stdin { isTTY?: boolean; isRaw?: boolean; setRawMode?(on: boolean): void; resume(): void; pause(): void; on(event: "data", cb: () => void): void; off(event: "data", cb: () => void): void }
export interface Proc { on(event: string, cb: () => void): void; off(event: string, cb: () => void): void; listenerCount(event: string): number; kill(pid: number, signal: string): void; pid: number }
export interface AskDeps {
	env: NodeJS.ProcessEnv;
	/** <state>/trust */
	dir: string;
	stdin: Stdin;
	proc: Proc;
	write(text: string): void;
	/** The saved decision for the folder or a parent (null when none); throws for a broken trust.json. */
	saved(cwd: string): boolean | null;
	defaultTrust(cwd: string): string;
	/** Whether a GUI that reads trust requests runs for this Herdr and answers (condition 5). */
	up(): Promise<boolean>;
	first(): boolean;
	now(): number;
	sleep(ms: number): Promise<void>;
	watch(dir: string, wake: () => void): () => void;
	startOf(pid: number): string | undefined;
	uuid(): string;
	/** Auto mode (auto.ts): read from the files, synchronously, because pi asks before any session has started. */
	auto?: { on(): { on: boolean; foreign: boolean }; note(gist: string): void };
	/** Whether the sb server says it started this pane's pi for the page's open/base that is still joining (intent.ts): under auto mode such a question is asked as usual, since a person opened the project. */
	opened?(cwd: string): Promise<boolean>;
}

/** pi asks only in its interactive mode: not under `-p`/`--print`, `--mode json|rpc`, or an explicit `-a`/`--approve`/`-na`/`--no-approve` (pi's own parser: `--mode text` alone stays interactive, and every word after `--` is the message). */
function interactive(argv: readonly string[]): boolean {
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i]!;
		if (a === "--") return true;
		if (a === "-p" || a === "--print" || a === "-a" || a === "--approve" || a === "-na" || a === "--no-approve") return false;
		if (a === "--mode" && (argv[i + 1] === "json" || argv[i + 1] === "rpc")) return false;
	}
	return true;
}

/** What can be known without a question: a terminal that can be read raw, no saved decision (a broken trust.json counts as none to relay), and `defaultProjectTrust` "ask". The handler and the early read share it. */
function asks(d: Pick<AskDeps, "stdin" | "saved" | "defaultTrust">, cwd: string, argv: readonly string[] = process.argv): boolean {
	if (!interactive(argv)) return false;
	if (!d.stdin.isTTY || typeof d.stdin.setRawMode !== "function") return false;
	try {
		if (d.saved(cwd) !== null) return false; // a saved decision: pi decides it
	} catch {
		return false; // a broken trust.json: pi reports it itself
	}
	return d.defaultTrust(cwd) === "ask";
}

/** The handler, as a function of the folder and pi's context. */
export function createAsk(d: AskDeps) {
	const relays = async (cwd: string, ctx: { mode: string; hasUI: boolean }) => {
		if (ctx.mode !== "tui" || !ctx.hasUI || !d.first()) return false; // a replacement runtime (/new, /resume into another folder) is pi's own prompt (D10)
		return asks(d, cwd) && d.up();
	};
	const opened = async (cwd: string) => { try { return (await d.opened?.(cwd)) === true; } catch { return false; } }; // what cannot be asked says no: the answer stays D3's
	return async function decide(cwd: string, ctx: { mode: string; hasUI: boolean }): Promise<Decision> {
		try {
			// Under auto mode the boss is away: pi's question would wait for hours, so it is answered "not trusted for this session" at once and listed (D3). A file that is not the server's own write asks as usual and is noted (AM2-F009).
			// Except in a pane the sb server says it started for the page's open/base (its own memory, asked over the control socket, intent.ts): a person asked for that project, so it is asked as usual (desk #51).
			if (d.auto && asks(d, cwd)) {
				const state = d.auto.on();
				if (state.foreign) d.auto.note("auto.json is not the server's own write: asked as usual");
				if (state.on && !(await opened(cwd))) return (d.auto.note(`not trusted for this session: ${plain(cwd)}`), { trusted: "no" });
			}
			if (!(await relays(cwd, ctx)) || !ensureDir(d.dir)) return UNDECIDED;
			return await ask(cwd);
		} catch {
			return UNDECIDED; // whatever fails here, pi asks as it would have
		}
	};

	async function ask(from: string): Promise<Decision> {
		sweep(d.dir, d.now());
		const cwd = canonical(from), id = d.uuid();
		const role = d.env.PI_SUBAGENT_ID ? "subagent" : ["member", "main", "tower"].find((r) => r === d.env.STRAW_BOSS_ROLE) ?? "none";
		const head = { version: 1, id, pid: d.proc.pid, ...beganOf(d.proc.pid, d), herdr: herdrSocket(d.env), pane: where(d.env).paneId!, role, cwd, at: d.now() } as const;
		// What is found is capped against the whole request, so the file stays within what a reader accepts.
		const read = (): TrustRequest => { const found = foundIn(cwd, undefined, { from, max: MAX_FILE - Buffer.byteLength(JSON.stringify({ ...head, found: [], digest: "0".repeat(64) })) - 64 }); return { ...head, found, digest: digestOf(cwd, found) }; };
		let request = read();
		const gone = () => remove(d.dir, requestFile(id), answerFile(id));
		const result = (by: TrustResult["by"], answerId?: string) => writeAtomic(d.dir, resultFile(id), { version: 1, id, by, ...(answerId && { answerId }), at: d.now() });
		const missing = () => { try { return !lstatSync(join(d.dir, requestFile(id))).isFile(); } catch { return true; } };
		writeAtomic(d.dir, requestFile(id), request);
		const { stdin } = d, wasRaw = stdin.isRaw ?? false;
		let keyed = false, wake = () => {};
		const onKey = () => ((keyed = true), wake());
		const signal = (name: string) => () => {
			gone();
			d.proc.off(name, onSignal[name]!);
			if (!d.proc.listenerCount(name)) d.proc.kill(d.proc.pid, name); // nothing else handles it: end as it would have
		};
		const onSignal: Record<string, () => void> = { SIGINT: signal("SIGINT"), SIGTERM: signal("SIGTERM") }, onExit = gone;
		d.proc.on("exit", onExit);
		for (const [name, cb] of Object.entries(onSignal)) d.proc.on(name, cb);
		const unwatch = d.watch(d.dir, () => wake());
		d.write(`Trust project folder? ${plain(cwd)}\nThe question is in the Straw Boss window.\nPress any key to answer here instead.\n`);
		stdin.setRawMode!(true);
		stdin.resume();
		stdin.on("data", onKey);
		const leave = () => {
			stdin.off("data", onKey);
			stdin.setRawMode!(wasRaw);
			stdin.pause();
			unwatch();
			d.proc.off("exit", onExit);
			for (const [name, cb] of Object.entries(onSignal)) d.proc.off(name, cb);
		};
		let lastUp = d.now(), nextUp = lastUp + UP_EVERY_MS;
		try {
			for (;;) {
				await Promise.race([d.sleep(POLL_MS), new Promise<void>((r) => (wake = r))]);
				const file = keyed ? undefined : readJson(join(d.dir, answerFile(id))), answer = file && answerOf(file.value, request); // a key that came first wins, whatever is on disk
				if (keyed) return (leave(), result("terminal"), gone(), UNDECIDED);
				if (answer) {
					const now = read(); // the folder may have changed since the question was shown: an answer is for what was shown
					if (now.digest !== request.digest) {
						request = now;
						remove(d.dir, answerFile(id));
						result("changed", answer.answerId);
						writeAtomic(d.dir, requestFile(id), request);
						continue;
					}
					leave();
					d.write(`Answered in the Straw Boss window: ${MAP[answer.choice].said}.\n`);
					result("remote", answer.answerId);
					gone();
					return MAP[answer.choice].decision;
				}
				if (missing()) { // swept or removed by a signal path that did not end this pi: nobody can answer it any more
					leave();
					d.write("The question was withdrawn; answer here.\n");
					result("gone");
					return UNDECIDED;
				}
				if (d.now() >= nextUp) {
					nextUp = d.now() + UP_EVERY_MS;
					if (await d.up()) lastUp = d.now();
				}
				if (!keyed && d.now() - lastUp >= GONE_MS) {
					leave();
					d.write("The Straw Boss window is not running; answer here.\n");
					result("gone");
					gone();
					return UNDECIDED;
				}
			}
		} catch (error) {
			leave();
			gone();
			throw error;
		}
	}
}

/** The recorded server is one that reads trust requests for this Herdr: the first thing `up` asks, before anything is read from the machine. */
const reads = (record: GuiRecord | undefined, env: NodeJS.ProcessEnv): record is GuiRecord => Boolean(record && !record.stopped && record.trust === 1 && record.herdr === herdrSocket(env));

/**
 * Starts the read of the recorded server's start time when a trust question could reach it: the record is of a live server that reads trust requests, and has a start time to compare.
 * On Windows the read is 3.5 to 5 s, and started here it is under way (and cached) by the time pi asks its question. Nothing is started for a stale gui.json (a dead pid) or a stopped server:
 * that would be a PowerShell at pi's busiest moment for a question that is never relayed (RC3-F002).
 */
export function warmServerStart(guiDir: string, env: NodeJS.ProcessEnv, read: StartRead = {}, willAsk: () => boolean = () => true) {
	const record = readRecord(guiDir);
	try {
		if (!reads(record, env) || !record.started || !alive(record.pid) || !willAsk()) return; // the cheap checks first; whatever throws here must not break the load
	} catch {
		return;
	}
	void (read.later ?? startedLater)(record.pid, { hold: false }).catch(() => undefined);
}

/** Whether a GUI can be asked now: the recorded server reads trust requests, runs as recorded, and answers its page. */
export const guiUp = (guiDir: string, env: NodeJS.ProcessEnv, read: StartRead = {}) => async (): Promise<boolean> => {
	const record = readRecord(guiDir);
	return Boolean(reads(record, env) && (await answersLive(record, read)));
};

/** Registers the handler (before the subagent return, so every pi in Herdr has it) and marks the process's first session start. `io` is the terminal and process it answers on (tests). */
/** pi's own reads: the saved decision for a folder or a parent (null when none; throws for a broken trust.json or a pi without the store), and `defaultProjectTrust`. */
export function trustReaders(): Pick<AskDeps, "saved" | "defaultTrust"> {
	const api = pi_ as unknown as Record<string, any>;
	return {
		saved: (cwd) => {
			if (typeof api.ProjectTrustStore !== "function") throw new Error("pi has no ProjectTrustStore");
			return new api.ProjectTrustStore(api.getAgentDir()).get(cwd);
		},
		defaultTrust: (cwd) => {
			if (typeof api.SettingsManager?.create !== "function") return "unsupported";
			const settings = api.SettingsManager.create(cwd, api.getAgentDir(), { projectTrusted: false });
			return typeof settings.getDefaultProjectTrust === "function" ? settings.getDefaultProjectTrust() : "unsupported";
		},
	};
}
export function registerTrust(pi: ExtensionAPI, { cfg, guiDir }: Pick<Kit, "cfg" | "guiDir">, io: Pick<AskDeps, "stdin" | "proc" | "write"> & Partial<Pick<AskDeps, "saved" | "defaultTrust"> & { resources(cwd: string): boolean }> = { stdin: process.stdin, proc: process, write: (text) => void process.stderr.write(text) }, auto?: AskDeps["auto"]) {
	const { env, startRead } = cfg;
	// Older pi lacks these (hasTrustRequiringProjectResources < 0.79.2, getDefaultProjectTrust < 0.79.1, ProjectTrustStore < 0.79.0): then whatever needs a missing one is skipped (no early read below 0.79.2; nothing relayed below 0.79.1) and pi asks in the terminal.
	const api = pi_ as unknown as Record<string, any>, readers = trustReaders();
	const saved = io.saved ?? readers.saved, defaultTrust = io.defaultTrust ?? readers.defaultTrust;
	const resources = io.resources ?? ((cwd: string) => typeof api.hasTrustRequiringProjectResources === "function" && api.hasTrustRequiringProjectResources(cwd));
	// The early read only where pi will ask in this folder: resources that need trust, no saved decision, "ask", and a terminal (not `pi -p` or a subagent).
	warmServerStart(guiDir, env, startRead, () => resources(process.cwd()) && asks({ stdin: io.stdin, saved, defaultTrust }, process.cwd())); // process.cwd(): pi gives no session cwd at load. The server's start time is read now, so it is under way at pi's trust question (RC3-F001)
	// SAFETY: the process-wide flag is a boolean under a registered symbol that only this module sets.
	const state = globalThis as unknown as Record<symbol, boolean>;
	const decide = createAsk({
		env, dir: trustDir(guiDir), stdin: io.stdin, proc: io.proc, write: io.write,
		saved, defaultTrust,
		up: guiUp(guiDir, env, startRead),
		first: () => !state[STARTED], now: cfg.now, sleep: cfg.sleep, startOf, uuid: randomUUID, ...(auto ? { auto } : {}),
		opened: askOpened(callServer(env, guiDir), env),
		watch: (dir, wake) => {
			try {
				const w = fsWatch(dir, wake);
				w.on("error", () => {});
				return () => w.close();
			} catch {
				return () => {}; // the stat every 500 ms still sees an answer
			}
		},
	});
	pi.on("project_trust", (event, ctx) => decide(event.cwd, ctx));
	pi.on("session_start", () => void (state[STARTED] = true));
}
