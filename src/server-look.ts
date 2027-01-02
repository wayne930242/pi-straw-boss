import { existsSync, readFileSync } from "node:fs";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { join } from "node:path";
import {
	type Ctx, decide, describe, ensure, heldText, lockWaitFor, makeCtx, probe, restart, RESTART_EVERY_MS, passGate, ServerError, stop, trusted, unreachableText,
} from "./server/client.ts";
import { type Patience, patience } from "./server/hellopatience.ts";
import { type LogPick, tailLog } from "./server/log.ts";
import { setNote } from "./server/winprep.ts";
import { fileOf, slotOf } from "./server/record.ts";
import { newer } from "./semver.ts";
import { PACKAGE, packageRoot, serverCli } from "./server/version.ts";
import type { Kit } from "./state.ts";
import type { Here } from "./heremark.ts";
import { hereOnlyOpts } from "./intercept.ts";
import { gapText, packageGap, rootOfCli } from "./server/whole.ts";
import { type RunningTrain, runningTrains, trainsRefusal, upgradeWaits } from "./server/restartguard.ts";

// A pi session's part in the sb server (docs/specs/2026-10-26-sb-backend.md, Starting, Stopping, Seeing and restarting the server): at session start, and then every 2 s, it
// looks whether a live server runs for its Herdr and starts one when none does and the rules allow; it asks the live server to upgrade when this session's package is newer;
// and it carries `/boss server` and the `boss_server` tool. The server itself lives in src/server/ and runs as its own process.

export { RESTART_EVERY_MS };
const RETRY_FAILED_MS = 60_000;
/** An install takes a minute or two: a package still broken after this long is told. */
const GAP_TOLD_MS = 5 * 60_000;
const MAX_LOG_LINES = 200;
const STOP_WARNING = "Every workspace then loses its live tower, and mains are demoted 15 s later. The server stays down until /boss server or `cli.mjs up` starts it again.";

/** Replaces what the look reaches the machine with, for tests. */
export interface ServerLookDeps { ctx?: Partial<Ctx>; /** The hello windows and the load (hellopatience.ts). */ patience?: Patience; cli?: string; /** The trains that run on this computer (restartguard.ts); tests replace it. */ trains?: (stateDir: string) => RunningTrain[]; /** The package folder whose package.json holds the version of the package on disk. */ root?: string; /** Told each look as it starts, so a test can wait for the looks in flight before it removes the folder they work in. */ track?: (done: Promise<void>) => void }

export function createServerLook({ pi, cfg, s, guiDir, me, tell }: Kit, deps: ServerLookDeps) {
	const told = new Set<string>();
	// The screen this session started with: the look's first notice comes before session.ts has handed `s.ui` its own.
	let ui: ExtensionContext["ui"] | undefined;
	const tellOnce = (key: string, text: string, level: "info" | "warning" | "error" = "warning") => {
		if (told.has(key)) return;
		told.add(key);
		(ui ?? s.ui)?.notify(text, level);
	};
	// Only a session with a screen looks: a print run is short-lived, and a subagent never gets here (index.ts).
	// A tower run (runmode.ts) looks at nothing: it could start or upgrade a server that was stopped, and a run of a server that is gone has nothing to run for.
	let quiet: () => boolean = () => false;
	let timer: ReturnType<typeof setInterval> | undefined, looking = false, failedAt: number | undefined, gapAt: number | undefined, failedUpgrade: string | undefined, stopped = false, interactive = false;

	const slot = () => slotOf(cfg.stateDir ?? guiDir, cfg.env);
	const cli = () => deps.cli ?? serverCli();
	// pi refuses getSessionName while its extensions are still loading (a headless run's trust question asks the server then: trust/runtrust.ts).
	const sessionName = () => { try { return pi.getSessionName(); } catch { return undefined; } };
	const asker = () => `session "${(sessionName() || s.ownName || me() || "unnamed").replace(/["\n]/g, " ")}" (${me().slice(0, 8) || "no id"})`;
	/**
	 * The version of the package the server would start from: read from the package.json beside `cli()` each time, because a session keeps the code it loaded (`cfg.version`) while the
	 * package on disk may have been replaced since (a downgrade). Judging by the loaded version would upgrade, start the older package, and upgrade again at every look.
	 */
	const version = () => {
		if (deps.cli && !deps.root) return cfg.version;
		const root = deps.root ?? packageRoot();
		// The old root search also checked the name. Never run a replacement CLI from a different package.
		const found = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { name?: unknown; version?: unknown };
		if (found.name !== PACKAGE) throw new Error(`${PACKAGE}'s package.json was not found in ${root}`);
		return typeof found.version === "string" ? found.version : cfg.version;
	};
	const ctxFor = (): Ctx => makeCtx({ slot: slot(), version: version(), cli: cli(), by: asker(), env: cfg.env, now: cfg.now, ...deps.ctx });
	const trains = (ctx: Ctx) => (deps.trains ?? ((dir: string) => runningTrains(dir, { now: cfg.now })))(ctx.slot.stateDir);

	/** One look: start, upgrade, or leave the server as it is. Anything that cannot be done is told once. */
	const look = () => {
		const done = lookOnce();
		deps.track?.(done);
		return done;
	};
	async function lookOnce() {
		if (looking || stopped || !interactive || quiet()) return;
		looking = true;
		const warnings = s.warnings;
		let verdictWas: string | undefined, upgradePair: string | undefined;
		try {
			const ctx = ctxFor(), seen = await probe(ctx), verdict = decide(ctx, seen);
			// A look still in flight when the session shuts down does nothing more: it would make the folder again after the session closed.
			if (stopped) return;
			verdictWas = verdict.do;
			if (verdict.do !== "upgrade") gapAt = undefined; // another session upgraded: the next gap counts from its own start
			if (seen.runs && !seen.live && !seen.denied && seen.record) {
				// A legacy server that can be replaced is not held. Under the lock ensure checks whether it can leave.
				if (!seen.legacy) warnings?.server(seen.record.pid, heldText(ctx, seen), Boolean(seen.unread));
			} else if (seen.live) warnings?.recovered("server");
			else warnings?.recovered("server", seen.denied ? "the sb server now refuses this process's connection" : "the unresponsive sb server is no longer running");
			// A pair request over Wi-Fi access waits and the boss has neither this computer's overlay nor its tile open: each session says so once per request (the server's record names them).
			for (const waiting of seen.record?.lanNotice ?? []) tellOnce(`lan-pending:${waiting.id}`, `Straw Boss: Pair request waiting from ${waiting.peer}: run /boss gui lan`);
			if (verdict.do === "refuse") return tellOnce(verdict.why, `Straw Boss: ${verdict.text}`);
			if (verdict.do === "start") {
				if (failedAt !== undefined && cfg.now() - failedAt < RETRY_FAILED_MS) return;
				const done = await ensure(ctx); if (stopped) return;
				if (!("skipped" in done) && done.unreachable) warnings?.background(done.unreachable);
			}
			if (verdict.do === "upgrade") {
				// An upgrade that failed is asked for again when the record's version or the package's changes, not as time passes: a package whose dist is older than its
				// package.json (a stale build) would otherwise restart the server once a minute for nothing.
				const pair = `${seen.record!.version}|${ctx.version}`;
				// The gap is read at every look with an upgrade due, also one that returns below: one that closed meanwhile starts its 5 minutes anew.
				const root = rootOfCli(ctx.cli), gap = packageGap(root);
				gapAt = gap ? (gapAt ?? cfg.now()) : undefined;
				if (failedUpgrade === pair) return;
				if (upgradeWaits(ctx.log, ctx.slot.stateDir, trains(ctx), ctx.by)) return; // A3: a train live across a restart cannot land; the upgrade waits, logged once, and a later look asks again.
				if (gap) {
					if (cfg.now() - gapAt! >= GAP_TOLD_MS) tellOnce(`gap:${ctx.version}`, `Straw Boss: ${gapText(root, gap)}.`);
					return;
				}
				upgradePair = pair;
				const before = seen.record!.version, done = await restart(ctx, { reason: "upgrade", upgrade: true, lockWaitMs: 0 }); if (stopped) return;
				// An upgrade that starts a server no newer than the one it replaced would be asked for again at every look.
				if (!newer(done.record.version, before)) throw new Error(`the upgrade started pi-straw-boss ${done.record.version}, not newer than the ${before} it replaced (this session loaded ${cfg.version}; the package on disk is ${ctx.version})`);
			}
			failedAt = undefined;
			failedUpgrade = undefined;
		} catch (error) {
			// Another session holds the lock (it starts or restarts the server); the next look finds the result. A session that shut down meanwhile tells nothing.
			if (stopped || (error instanceof ServerError && (error.code === "busy" || error.code === "package"))) return;
			if (verdictWas === "upgrade") failedUpgrade = upgradePair;
			else failedAt = cfg.now();
			if (warnings?.background(error)) return;
			tellOnce(`failed:${(error as Error).message}`, `Straw Boss: the sb server ${verdictWas === undefined ? "was not looked at" : `could not ${verdictWas === "upgrade" ? "upgrade" : "start"}`}: ${(error as Error).message}`, "error");
		} finally {
			looking = false;
		}
	}

	pi.on("session_start", (_event, ctx) => {
		stopped = false;
		interactive = ctx.hasUI;
		ui = ctx.ui;
		setNote((text) => tellOnce(`note:${text}`, `Straw Boss: ${text}`));
		clearInterval(timer);
		void look();
		timer = setInterval(() => void look(), cfg.adoptMs).unref();
	});
	pi.on("session_shutdown", () => {
		stopped = true;
		setNote(undefined);
		clearInterval(timer);
	});

	/** Stopped on purpose, or the other way a request from an agent can be refused: the reason as an error. */
	const refuse = (error: unknown): never => {
		throw error instanceof ServerError ? new Error(error.message) : error;
	};

	/** One line for `/boss server`. */
	const summary = (st: Record<string, unknown>) => {
		const parts = [`state ${String(st.state)}`, ...(st.pid ? [`pid ${String(st.pid)}`] : []), ...(st.version ? [`pi-straw-boss ${String(st.version)}`] : []), ...(st.mode ? [String(st.mode)] : []), ...(typeof st.uptimeMs === "number" ? [`up ${Math.round(st.uptimeMs / 1000)} s`] : [])];
		const error = st.lastError as { code: string; text: string } | undefined, start = st.startError as { code: string; text: string } | undefined, restarting = st.restarting as { reason: string; by: string } | undefined;
		return `sb server: ${parts.join(", ")}${restarting ? `; restarting (${restarting.reason}, by ${restarting.by})` : ""}${start ? `; the last start failed: ${start.code}: ${start.text}` : ""}${error ? `; last error: ${error.code}: ${error.text}` : ""}${st.warning ? `; warning: ${String(st.warning)}` : ""}; log ${String(st.log)}`;
	};
	const api = {
		look,
		/** The context a request to the server is made in: this session's package, name, and environment (reach.ts asks for a tower with it). */
		ctx: ctxFor,
		/** `boss_server status`: works with the server down, from the files. */
		async status() {
			return describe(ctxFor());
		},
		/** `boss_server logs`: the last lines of the server's log, at most 200. */
		async logs(lines = MAX_LOG_LINES, pick?: LogPick) {
			// The log is a file of the folder: read only once the folder is judged (b1f-F004).
			const ctx = ctxFor();
			if (existsSync(ctx.slot.dir)) await passGate(ctx).catch((error: ServerError) => refuse(error));
			return tailLog(fileOf(slot(), "log"), Math.max(1, Math.min(MAX_LOG_LINES, Math.floor(lines))), undefined, pick);
		},
		/**
		 * `boss_server restart` (an agent: `boss` false) and `/boss server restart` (the boss). An agent's restart needs a reason of 1 to 200 characters on one line, is refused while
		 * the server is stopped on purpose, and is taken at most once a minute for the whole machine (the server records the last one). A server that is down is started.
		 */
		async restart(reason: string, { boss = false, downgrade = false } = {}) {
			const why = reason.trim();
			if (!why || why.length > 200 || /[\r\n]/.test(why)) throw new Error("A restart needs a reason: 1 to 200 characters on one line.");
			const ctx = ctxFor();
			// The once-a-minute limit is judged under server.lock (client.ts), so two asks at once cannot both pass it.
			const found = await trusted(ctx).catch((error: unknown) => refuse(error));
			if (!boss && found?.stopped) throw new Error("The sb server was stopped on purpose; an agent cannot restart it. The boss starts it again with /boss server.");
			const cut = boss ? undefined : trainsRefusal(trains(ctx), "ask the boss, whose /boss server restart goes ahead"); // A3: an agent's restart that would cut a running train; the boss's own goes ahead.
			if (cut) throw new Error(cut);
			try {
				const done = await restart(ctx, { reason: why, downgrade, boss, limit: !boss });
				return { server: done.server, pid: done.record.pid, version: done.record.version };
			} catch (error) {
				return refuse(error);
			}
		},
		/** `/boss server`: starts the server when it is down or stopped on purpose (the boss's own start). */
		async start() {
			const ctx = ctxFor();
			try {
				return await ensure(ctx, { boss: true, lockWaitMs: lockWaitFor(ctx) });
			} catch (error) {
				return refuse(error);
			}
		},
		/** `/boss server stop`, after the confirm. */
		async stop() {
			try {
				return await stop(ctxFor());
			} catch (error) {
				return refuse(error);
			}
		},
	};
	/**
	 * One request to the live server over its control socket, for the GUI commands (host.ts). `start` says what an absent server gets: the boss's own command starts it (and clears a stop
	 * on purpose), an automatic ask starts it only when the rules allow, and `never` leaves it down (`error: "no server"`). The server's own refusals come back as its reply. A server whose hello comes late is asked again (hellopatience.ts).
	 */
	async function ask(request: Record<string, unknown>, { start, timeoutMs = 30_000, deadline }: { start: "boss" | "auto" | "never"; timeoutMs?: number; deadline?: number }): Promise<{ ok: boolean; error?: string; [key: string]: unknown }> {
		const ctx = ctxFor(), patient = patience(ctx, request, { timeoutMs, ...(deadline === undefined ? {} : { deadline }), ...deps.patience });
		let seen = await patient.probe();
		if (!seen.live && !seen.denied && start !== "never") {
			try {
				const done = await ensure(ctx, { boss: start === "boss", lockWaitMs: lockWaitFor(ctx) });
				if ("skipped" in done) return { ok: false, error: done.skipped.do === "nothing" && done.skipped.why === "stopped" ? "stopped" : done.skipped.do === "refuse" ? done.skipped.text : "the sb server is not running" };
			} catch (error) {
				return { ok: false, error: (error as Error).message };
			}
			seen = await probe(ctx);
		}
		if (seen.denied && seen.record) return { ok: false, error: unreachableText(seen.record) };
		// Running and left alone (R13d): not "no server", and the words say what to do.
		if (!seen.live && seen.runs && seen.record) return { ok: false, error: heldText(ctx, seen), ...patient.retryHello };
		if (!seen.live || !seen.record) return { ok: false, error: "no server", ...patient.retryHello };
		return patient.send(seen.record);
	}
	return {
		...api,
		ask,
		/** From now on the periodic look is skipped while `when` holds (a tower run). */
		holdWhile: (when: () => boolean) => void (quiet = when),
		/** The `/boss server [stop|restart [--downgrade] [reason]]` command: the boss's own, so it asks to confirm what costs something and clears a stop on purpose. */
		async command(sub: "" | "stop" | "restart", rest: string, here: Here) {
			const ask = async (title: string, message: string) => (await here(async () => s.ui?.confirm(title, message, hereOnlyOpts()))) === true;
			if (sub === "stop") {
				if (!(await ask("Stop the sb server?", STOP_WARNING))) return tell("The sb server was not stopped.");
				const done = await api.stop();
				return tell(done.outcome === "stopped" ? "The sb server was stopped on purpose. /boss server starts it again." : "The sb server was not running.");
			}
			if (sub === "restart") {
				const downgrade = /(^|\s)--downgrade(?=\s|$)/.test(rest), reason = rest.replace(/(^|\s)--downgrade(?=\s|$)/g, " ").trim() || "restart from /boss server restart";
				const running = trains(ctxFor()), cutting = running.length ? ` A train runs (${running.map((t) => `${t.project} ${t.code}`).join(", ")}): it cannot land after the restart, and the car slips the server holds come back only as a private resend list their coordinators read (train_car state=restart), unconfirmed until they are resent.` : "";
				const message = (downgrade ? "This starts the server from this session's pi-straw-boss, which is OLDER than the server's. Its GUI keeps its address only if that older package keeps the GUI token too (a build with D27); an older one draws a new address at its start and unpairs every phone (reopen it with /boss gui)." : "The GUI keeps its address (open pages, the desk shell, and paired phones reconnect by themselves) unless a port is taken; runs and dialogs carry on.") + cutting;
				if (!(await ask(downgrade ? "Restart the sb server from an older package?" : "Restart the sb server?", message))) return tell("The sb server was not restarted.");
				const done = await api.restart(reason, { boss: true, downgrade });
				return tell(`The sb server ${done.server} (pid ${done.pid}, pi-straw-boss ${done.version}).`);
			}
			const before = await api.status();
			if (before.state === "live") return tell(summary(before));
			const done = await api.start();
			if ("skipped" in done) return tell(`${summary(await api.status())}; not started: ${done.skipped.do === "refuse" ? done.skipped.text : done.skipped.do === "nothing" ? done.skipped.why : done.skipped.do}`, "warning");
			return tell(`The sb server ${done.server} (pid ${done.record.pid}). ${summary(await api.status())}`);
		},
	};
}
export type ServerLook = ReturnType<typeof createServerLook>;
