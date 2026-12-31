import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeJson } from "../capacity.ts";
import { newer } from "../semver.ts";
import { idle, reloadGate, starterGate, targetGate, type WaitReason } from "./reloadgate.ts";
import { soon } from "./soon.ts";

// The reload pass (docs/specs/2026-12-09-command-center.md §5): after an install the running pi sessions keep the old code until each one reloads; the pass reloads them, one look at a time, in the
// sb server. It lives in `<state dir>/reload/<pass id>.json`, so the CLI that asked may exit and the pass goes on, and a restarted server takes up a pass that has not ended.
// Each look reads the net afresh (`look`), asks the gate (reloadgate.ts) for each target, and acts: an in-process request through the session's bridge (its own sb queues `/boss-reload` and
// calls `ctx.reload()`), or `/reload` typed with the Herdr CLI. A reload counts only once the session's bridge comes back from a start whose reason is `reload`. Oldest bundle first; the
// session that started the pass last, told the result first. Nothing here spawns but the two Herdr calls of a typed reload, and nothing runs on a request path: a look runs on the pass's own timer.

/** How often the pass looks while it runs. */
export const LOOK_MS = 5_000;
/** How long a start waits for the reading that names its targets. Whoever asks gives up after 30 s (`/boss reload`) or 60 s (the CLI) and takes it for not started: a pass that began after that would reload sessions behind his back. */
export const START_MS = 20_000;
/** The deadline when none is asked for. */
export const DEADLINE_MS = 30 * 60_000;
/** Looks after a typed `/reload` with no reload seen before it is `failed: no reload seen`. */
export const TYPED_LOOKS = 24;
/** Ended passes kept on disk. */
const KEEP = 20;

/** One session as a look sees it. `bridge`: the session's bridge as the hub has it now (its id changes with every start of its sb). */
export interface Seen {
	session: string; name: string; role: string; duty?: string; acceptance?: boolean; pane?: string; remote: boolean;
	/** The net's mark. */ status: string; /** A place in a queue, or a fired wake not taken yet. */ awaits?: true;
	focused: boolean; subagents: number; monitors: number | undefined; /** An active loop (pi-loop-monitor's file). */ loops: boolean;
	bridge?: { id: string; reload: boolean; version?: string; start?: string; reloaded?: { pass: string; from: string } };
}
/** Who may start a pass. Only older pass files can name the server as starter. */
export type Starter = { kind: "boss"; session?: string } | { kind: "command"; session: string };
export type TargetState = "waiting" | "requested" | "typed" | "reloaded" | "skipped" | "failed";
export interface Target { session: string; unarmed?: true; pendingVersion?: string; retried?: true; name: string; pane?: string; state: TargetState; why?: string; from?: string; to?: string; how?: "process" | "typed"; bridge?: string; asked?: number; looks?: number; idleSince?: number; /** Since when each look found it working. */ workingSince?: number; /** When, asked while its mark was not idle, it said busy or nothing. */ busyAt?: number; unanswered?: number; said?: string }
interface Selection { sessions?: string[]; except?: string[]; settingsSessions?: string[] }
interface Exclusion { session: string; name: string; why: string }
export interface Pass { id: string; zh?: true; selection?: Selection; excluded?: Exclusion[]; starter: Starter | { kind: "server" }; why?: string; started: number; deadline: number; armed: boolean; stale: boolean; targets: Target[]; unmatched?: string[]; ended?: number; outcome?: "done" | "cancelled" }
export interface StartAsk extends Selection { starter: Starter; stale?: boolean; armed?: boolean; deadlineMs?: number; why?: string }

export interface PassDeps {
	dir: string;
	versionChanged?: boolean;
	now(): number;
	log(event: string, facts: Record<string, string | number | boolean>): void;
	/** A fresh reading of the sessions of this computer. */
	look(deadline?: number): Promise<Seen[]>;
	zh?(): boolean;
	/** Asks the session's sb to reload itself; undefined when it did not answer. `note` is told to it first; `noteOnly` only tells it. */
	request(session: string, ask: { pass: string; armed: boolean; deadline?: number; note?: string; noteOnly?: true }): Promise<{ accepted: boolean; reason?: string } | undefined>;
	/** What the session's sb reads in its editor, asked only before typing. */
	editor(session: string): Promise<"empty" | "text" | "unknown">;
	/** Types `/reload` and Enter into the pane (two Herdr calls, with their timeouts). */
	type(pane: string): Promise<void>;
	/** The extension load error the pane shows, asked only for a reload that was not seen. */
	loadError?(pane: string): Promise<string | undefined>;
	red(): boolean;
	trainsRun(): boolean;
	/** A maintenance hold lives (C4 is not built: none). */
	hold(): boolean;
	/** What of the package on disk is missing (whole.ts): nobody is asked to load it until it is whole. */
	gap?(): string | undefined;
	/** The pi-straw-boss version on disk, which `--stale` compares a session's loaded one with. */
	version(): string;
	/** Who may start a pass, judged on the look the start makes (reloadgate.ts `starterGate` by default). */
	may?(starter: Starter, seen: Seen[]): string | undefined;
	/** Runs `fn` every `ms` until the returned stop; the pass's own timer. */
	every?(ms: number, fn: () => void): () => void;
	/** The main that holds the work of a session by one handover after another, by the old one's id or a prefix of it; undefined when it handed nothing over. */
	successor?(id: string): string | undefined;
}

const terminal = (s: TargetState) => s === "reloaded" || s === "skipped" || s === "failed";
const inFlight = (s: TargetState) => s === "requested" || s === "typed";
const starterOf = (p: Pass) => ("session" in p.starter ? p.starter.session : undefined);

const current = (loaded: string | undefined, disk: string) => !!loaded && (loaded === disk || newer(loaded, disk));
const ordered = (names?: string[]) => names && [...new Set(names)].sort();
// Keep the selectors, not resolved ids: another session can come online between identical calls.
const selection = (a: Selection): Selection => ({ sessions: ordered(a.sessions), except: ordered(a.except), settingsSessions: ordered(a.settingsSessions) });
function sameOptions(p: Pass, a: StartAsk) {
	return p.selection && JSON.stringify(selection(p.selection)) === JSON.stringify(selection(a)) && p.armed === !!a.armed && p.stale === !!a.stale && p.why === a.why && p.deadline - p.started === (a.deadlineMs ?? DEADLINE_MS);
}
function exclusions(p: Pass) {
	if (!p.excluded?.length) return [];
	const labels: Record<string, string> = { train: "列車", integrator: "整合者", acceptance: "驗收中" };
	return [`${p.zh ? "已排除" : "excluded"} (${p.excluded.map(t => `${t.name}: ${p.zh ? labels[t.why] ?? t.why : t.why}`).join("; ")})`];
}

/** One line of where the pass stands: `reload r3 · 6/11 done · 3 waiting (api: subagents, web: busy) · deadline 14:40`. */
export function progressLine(p: Pass, at: (ms: number) => string = clock): string {
	const done = p.targets.filter((t) => terminal(t.state)).length, waiting = p.targets.filter((t) => t.state === "waiting"), going = p.targets.filter((t) => inFlight(t.state)).length;
	if (p.ended) return endLine(p);
	return [`reload ${p.id}`, `${done}/${p.targets.length} done`, ...(going ? [`${going} reloading`] : []), ...(waiting.length ? [`${waiting.length} waiting (${waiting.map((t) => `${t.name}: ${t.why ?? "next"}`).join(", ")})`] : []), `deadline ${at(p.deadline)}`, ...exclusions(p)].join(" · ");
}
/** The notice at the end: `reload r3 ended · 9 reloaded · 1 typed (old sb 0.150.2) · 2 skipped (api: subagents; web: monitor) · 0 failed`. */
export function endLine(p: Pass): string {
	const of = (s: TargetState) => p.targets.filter((t) => t.state === s), typed = of("reloaded").filter((t) => t.how === "typed"), skipped = of("skipped"), failed = of("failed");
	const list = (ts: Target[]) => (ts.length ? ` (${ts.map((t) => `${t.name}: ${t.why}`).join("; ")})` : "");
	return [`reload ${p.id} ${p.outcome === "cancelled" ? "cancelled" : "ended"}`, `${of("reloaded").length - typed.length} reloaded`, `${typed.length} typed${typed.length ? ` (${typed.map((t) => `${t.name}: sb ${t.from ?? "?"} → ${t.to ?? "?"}`).join("; ")})` : ""}`, `${skipped.length} skipped${list(skipped)}`, `${failed.length} failed${list(failed)}`, ...exclusions(p)].join(" · ");
}
const clock = (ms: number) => new Date(ms).toTimeString().slice(0, 5);

/** The passes of one server: one runs at a time, and only a start with the same options can join it. */
export function createReloadPasses(d: PassDeps) {
	let active: Pass | undefined, stop: (() => void) | undefined, looking: Promise<void> | undefined;
	const save = (p: Pass) => {
		try { writeJson(d.dir, `${p.id}.json`, p); } catch (error) { d.log("reload-save-failed", { pass: p.id, error: String((error as Error).message).slice(0, 200) }); }
	};
	const files = () => { try { return readdirSync(d.dir).filter((f) => /^r\d+\.json$/.test(f)).sort((a, b) => Number(a.slice(1, -5)) - Number(b.slice(1, -5))); } catch { return []; } };
	const read = (id: string): Pass | undefined => { try { return JSON.parse(readFileSync(join(d.dir, `${id}.json`), "utf8")) as Pass; } catch { return undefined; } };
	const arm = () => {
		if (stop || !active) return;
		stop = (d.every ?? ((ms, fn) => ((t) => () => clearInterval(t))(setInterval(fn, ms).unref())))(LOOK_MS, () => void step());
	};
	const disarm = () => { stop?.(); stop = undefined; };
	// A pass that had not ended when the server stopped goes on.
	const left = files().map((f) => read(f.slice(0, -5))).filter((p): p is Pass => Boolean(p && !p.ended)).at(-1);
	if (left) {
		active = left;
		// An automatic pass from an older build stays readable, but cannot issue another reload.
		if (left.starter.kind === "server") cancel(left.id);
		else {
			if (d.versionChanged) {
				const disk = d.version();
				for (const t of left.targets) if (!terminal(t.state)) {
					t.pendingVersion = disk;
					delete t.retried;
				}
				save(left);
			}
			arm();
		}
	}

	/** The targets of an ask among the sessions a look found, and the names it gave that match none. */
	function pick(ask: StartAsk, seen: Seen[], previous: Target[] = []) {
		const disk = d.version(), unmatched: string[] = [];
		const taken = new Set<string>(), finished = new Set<string>();
		for (const t of previous) (terminal(t.state) ? finished : taken).add(t.session);
		const candidates = seen.filter(s => targetGate(s, true).in), excluded: Exclusion[] = [];
		function resolve(names: string[], follow = false) {
			const named = new Set<string>();
			for (const want of names) {
				// An exact id or name first, else an id prefix of 4 characters or more; one that names more than one session refuses the whole start.
				const exact = candidates.filter((s) => s.session === want || s.name === want);
				let hit = exact.length ? exact : candidates.filter((s) => want.length >= 4 && s.session.startsWith(want));
				// An exclusion guards the work, not the id: one that was handed over guards the main that has it now.
				const heir = follow && !hit.length && want.length >= 4 ? d.successor?.(want) : undefined;
				if (heir) hit = candidates.filter((s) => s.session === heir);
				if (hit.length > 1) throw new Error(`${want} names more than one session (${hit.map((s) => s.session).join(", ")}); nothing was done`);
				if (!hit.length) unmatched.push(want);
				hit.forEach((s) => named.add(s.session));
			}
			return named;
		}
		const ids = ask.settingsSessions ? new Set(ask.settingsSessions) : ask.sessions?.length ? resolve(ask.sessions) : undefined;
		const except = resolve(ask.except ?? [], true);
		let pool = candidates.filter(s => {
			if (ids && !ids.has(s.session)) return false;
			const gate = targetGate(s, !!ask.sessions?.length);
			const why = except.has(s.session) ? "--except" : gate.in ? undefined : gate.why;
			if (why) excluded.push({ session: s.session, name: s.name, why });
			return !why;
		});
		// A first request may be for settings alone. Only repeats and --stale require a version change.
		pool = pool.filter(s => !(ask.stale || (!ask.settingsSessions && finished.has(s.session))) || !current(s.bridge?.version, disk));
		return { excluded, targets: pool.filter((s) => !taken.has(s.session)).map((s): Target => ({ session: s.session, name: s.name, ...(s.pane ? { pane: s.pane } : {}), state: "waiting", ...(s.bridge?.version ? { from: s.bridge.version } : {}) })), unmatched };
	}

	async function start(ask: StartAsk): Promise<{ pass: Pass; added: number; joined: boolean }> {
		const seen = await soon(d.look(), START_MS);
		if (!seen) throw new Error(d.zh?.() ? `sb server 在 ${START_MS / 1000} 秒內讀不完有哪些工作階段，所以沒有開始重載；請稍後再試` : `The sb server could not read which sessions run within ${START_MS / 1000} s, so no reload was started; try again in a moment`);
		const now = d.now(), no = (d.may ?? starterGate)(ask.starter, seen);
		if (no) throw new Error(no);
		if (active) {
			const settings = ask.settingsSessions;
			if (!settings && !sameOptions(active, ask)) {
				const id = active.id;
				throw new Error(d.zh?.() ? `重載 ${id} 正在執行，選項不同，無法加入。查看：reload status ${id}；取消：reload cancel ${id}` : `Reload ${id} is running with different options. Check: reload status ${id}; cancel: reload cancel ${id}`);
			}
			// Switch now adds exact pending sessions. Keep both the pass's original exclusions and its selectors for later joins.
			const blocked = new Set(active.excluded?.map(e => e.session));
			const join = settings ? { ...ask, settingsSessions: settings.filter(id => !blocked.has(id)), except: active.selection?.except } : ask;
			const { targets, unmatched, excluded } = pick(join, seen, active.targets);
			// Whoever started this pass with --include-armed did not name these sessions: their monitors and loops still hold them back.
			if (settings) for (const t of targets) t.unarmed = true;
			active.targets.push(...targets);
			if (!settings) {
				active.unmatched = unmatched;
				active.excluded = excluded;
			}
			targets.forEach((t) => d.log("reload-target", { pass: active!.id, session: t.session.slice(0, 8), name: t.name }));
			save(active);
			return { pass: active, added: targets.length, joined: true };
		}
		const { targets, unmatched, excluded } = pick(ask, seen);
		const last = files().at(-1), id = `r${last ? Number(last.slice(1, -5)) + 1 : 1}`;
		const pass: Pass = { id, ...(d.zh?.() ? { zh: true } : {}), selection: selection(ask), ...(excluded.length ? { excluded } : {}), starter: ask.starter, ...(ask.why ? { why: ask.why } : {}), started: now, deadline: now + (ask.deadlineMs ?? DEADLINE_MS), armed: ask.armed === true, stale: ask.stale === true, targets, ...(unmatched.length ? { unmatched } : {}) };
		d.log("reload-start", { pass: id, by: ask.starter.kind, targets: targets.length, armed: pass.armed, stale: pass.stale });
		for (const f of files().slice(0, -KEEP)) try { rmSync(join(d.dir, f), { force: true }); } catch { /* an old pass's file stays */ }
		active = pass;
		save(pass);
		arm();
		void step();
		return { pass, added: targets.length, joined: false };
	}

	/** One look of the running pass; at most one runs at a time. */
	function step(): Promise<void> {
		if (looking) return looking;
		looking = lookOnce().catch((error: unknown) => d.log("reload-look-failed", { error: String((error as Error)?.message ?? error).slice(0, 200) })).finally(() => (looking = undefined));
		return looking;
	}
	async function lookOnce() {
		const p = active;
		if (!p) return disarm();
		const seen = await d.look(p.deadline), now = d.now(), by = new Map(seen.map((s) => [s.session, s])), past = now >= p.deadline, red = d.red(), trains = d.trainsRun(), hold = d.hold(), gap = d.gap?.();
		// A cancel may land during any await of a look: from then on the look acts on nothing and writes nothing (the cancel wrote the pass).
		const cut = (t?: Target) => Boolean(p.ended) || (t !== undefined && t.state !== "waiting");
		if (cut()) return;
		/** A session that took the ask, or got the keys, before a cancel landed will reload: the cancelled pass's record says so (it was written as skipped). */
		const late = (t: Target, state: "requested" | "typed", s: Seen) => {
			if (t.state !== "skipped" || t.why !== "cancelled") return;
			Object.assign(t, { state, why: `${state === "requested" ? "accepted" : "typed"} before the cancel, will reload`, asked: now, looks: 0, bridge: s.bridge?.id, ...(s.bridge?.version ? { from: s.bridge.version } : {}) });
			d.log(state === "requested" ? "reload-request" : "reload-typed", { pass: p.id, session: t.session.slice(0, 8), name: t.name, late: true });
			save(p);
		};
		const end = (t: Target, state: "skipped" | "failed", why: string) => {
			Object.assign(t, { state, why });
			d.log("reload-skip", { pass: p.id, session: t.session.slice(0, 8), state, why });
		};
		// What reloaded since the last look, and what is gone.
		for (const t of p.targets.filter((x) => !terminal(x.state))) {
			const s = by.get(t.session);
			if (!s) { end(t, inFlight(t.state) ? "failed" : "skipped", "gone"); continue; }
			const disk = t.pendingVersion;
			if (t.state === "waiting" && p.selection) {
				const gate = targetGate(s, !!p.selection.sessions?.length);
				if (!gate.in) { end(t, "skipped", gate.why); continue; }
			}
			if (t.state === "waiting" && disk && s.bridge?.version && current(s.bridge.version, disk)) {
				const to = s.bridge.version;
				Object.assign(t, { state: "reloaded", to, why: `already on ${to}` });
				d.log("reload-done", { pass: p.id, session: t.session.slice(0, 8), how: "already", to });
				continue;
			}
			if (inFlight(t.state) && s.bridge && s.bridge.id !== t.bridge && s.bridge.start === "reload") {
				// A request sent before the install may have loaded the old version. Retry once, through the same guards.
				if (disk && !current(s.bridge.version, disk)) {
					if (t.retried) end(t, "failed", `loaded ${s.bridge.version ?? "unknown"} instead of ${disk}`);
					else Object.assign(t, { state: "waiting", retried: true, unarmed: true, from: s.bridge.version, unanswered: 0 });
					continue;
				}
				const from = s.bridge.reloaded?.pass === p.id ? s.bridge.reloaded.from : t.from;
				Object.assign(t, { state: "reloaded", how: t.state === "typed" ? "typed" : "process", ...(from ? { from } : {}), ...(s.bridge.version ? { to: s.bridge.version } : {}) });
				d.log("reload-done", { pass: p.id, session: t.session.slice(0, 8), how: t.how!, from: t.from ?? "?", to: t.to ?? "?" });
				continue;
			}
			if (inFlight(t.state)) {
				t.looks = (t.looks ?? 0) + 1;
				if ((t.state === "typed" && t.looks > TYPED_LOOKS) || (t.state === "requested" && past && t.looks > TYPED_LOOKS)) {
					const shown = s.pane ? await d.loadError?.(s.pane).catch(() => undefined) : undefined;
					if (cut()) return;
					end(t, "failed", `no reload seen${shown ? `; its pane shows: ${shown}` : ""}`);
				}
			}
			if (t.state === "waiting") {
				t.idleSince = idle(s.status) ? (t.idleSince ?? now) : undefined;
				t.workingSince = s.status === "working" ? (t.workingSince ?? now) : undefined;
			}
		}
		// Oldest bundle first (an sb that does not say its version is older than any that does); the starter last.
		const starter = starterOf(p), order = p.targets.filter((t) => t.state === "waiting").sort((a, b) => (a.session === starter ? 1 : 0) - (b.session === starter ? 1 : 0) || versionOrder(a.from, b.from));
		let flying = p.targets.filter((t) => inFlight(t.state)).length;
		for (const t of order) {
			const s = by.get(t.session)!, others = p.targets.some((x) => x.session !== t.session && !terminal(x.state));
			if (past && t.said) { end(t, "skipped", t.said); continue; }
			const facts = {
				status: s.status, idleMs: t.idleSince === undefined ? 0 : now - t.idleSince, workingMs: t.workingSince === undefined ? 0 : now - t.workingSince, askedMs: t.busyAt === undefined ? undefined : now - t.busyAt, awaits: s.awaits === true, focused: s.focused, bridge: s.bridge ? (s.bridge.reload ? "reload" as const : "older" as const) : "none" as const, subagents: s.subagents, monitors: s.monitors, loops: s.loops, armed: p.armed && !t.unarmed,
				editor: "empty" as "empty" | "text" | "unknown", train: s.role === "train" || s.duty === "integrator", trainsRun: trains, hold, red, inFlight: flying, starterLast: t.session === starter && others, unanswered: t.unanswered ?? 0, pastDeadline: past,
			};
			let verdict = reloadGate(facts);
			// The editor is read only for a target the gate would type into, or hold for its focus alone: a busy pane's is never asked.
			if (verdict.do === "type" || (verdict.do !== "request" && verdict.why === "focused")) verdict = reloadGate({ ...facts, editor: await d.editor(t.session) });
			if (cut(t)) return;
			if (gap && (verdict.do === "request" || verdict.do === "type")) verdict = { do: past ? "skip" : "wait", why: "package" };
			if (verdict.do === "skip") { end(t, "skipped", verdict.why); continue; }
			if (verdict.do === "wait") { t.why = verdict.why satisfies WaitReason; continue; }
			if (verdict.do === "request") {
				const note = t.session === starter ? endLine({ ...p, targets: p.targets.filter((x) => x !== t), ended: now, outcome: "done" }) : undefined;
				const r = await d.request(t.session, { pass: p.id, armed: facts.armed, deadline: p.deadline, ...(note ? { note: note.slice(0, 2000) } : {}) });
				if (cut(t)) return void (r?.accepted && late(t, "requested", s));
				// Asked against its mark, it agreed with it or kept silent: it stays busy. The silence of a session at work is no reason to type once it rests.
				if (!idle(s.status) && (!r || (!r.accepted && r.reason === "busy"))) {
					if (past) end(t, "skipped", "busy");
					else [t.busyAt, t.why] = [now, "busy"];
					continue;
				}
				if (!r) { t.unanswered = (t.unanswered ?? 0) + 1; t.why = "no answer"; continue; }
				if (!r.accepted) { t.why = t.said = (r.reason ?? "refused").slice(0, 120); continue; }
				Object.assign(t, { state: "requested", asked: now, looks: 0, bridge: s.bridge?.id, ...(s.bridge?.version ? { from: s.bridge.version } : {}) });
				delete t.why; delete t.said;
				d.log("reload-request", { pass: p.id, session: t.session.slice(0, 8), name: t.name });
			} else {
				if (!t.pane) { end(t, "skipped", "no pane"); continue; }
				let failed: unknown;
				try { await d.type(t.pane); } catch (error) { failed = error ?? "failed"; }
				if (cut(t)) return void (failed === undefined && late(t, "typed", s));
				if (failed !== undefined) { end(t, "failed", `typing failed: ${String((failed as Error).message ?? failed).slice(0, 160)}`); continue; }
				Object.assign(t, { state: "typed", asked: now, looks: 0, bridge: s.bridge?.id, from: s.bridge?.version ?? t.from ?? "older" });
				delete t.why;
				d.log("reload-typed", { pass: p.id, session: t.session.slice(0, 8), name: t.name, pane: t.pane });
			}
			flying++;
		}
		if (cut()) return;
		if (p.targets.every((t) => terminal(t.state))) finish(p, "done");
		else save(p);
	}

	function finish(p: Pass, outcome: "done" | "cancelled") {
		Object.assign(p, { ended: d.now(), outcome });
		save(p);
		const reloaded = p.targets.filter((t) => t.state === "reloaded").length, skipped = p.targets.filter((t) => t.state === "skipped").length, failed = p.targets.filter((t) => t.state === "failed").length;
		d.log("reload-end", { pass: p.id, outcome, reloaded, skipped, failed });
		// The starter hears the result: told first when it reloads itself, else now, in its own sb (a notice, no turn).
		const starter = starterOf(p);
		if (starter && !p.targets.some((t) => t.session === starter && t.state === "reloaded")) void d.request(starter, { pass: p.id, armed: false, note: endLine(p).slice(0, 2000), noteOnly: true }).catch(() => undefined);
		if (active === p) (active = undefined, disarm());
	}

	function cancel(id: string): Pass | undefined {
		if (!active || active.id !== id) return undefined;
		const p = active;
		for (const t of p.targets) if (t.state === "waiting") Object.assign(t, { state: "skipped", why: "cancelled" });
		finish(p, "cancelled");
		return p;
	}

	return {
		start, cancel, step, look: d.look,
		/** The running pass, or the one named, or the last. */
		status(id?: string): Pass | undefined {
			if (id) return active?.id === id ? active : read(id);
			return active ?? ((f) => (f ? read(f.slice(0, -5)) : undefined))(files().at(-1));
		},
		stop: disarm,
	};
}
export type ReloadPasses = ReturnType<typeof createReloadPasses>;

/** Older first: no version (an sb older than the pass's own reports) before any, then by semver. */
function versionOrder(a: string | undefined, b: string | undefined) {
	if (!a || !b) return (a ? 1 : 0) - (b ? 1 : 0);
	return newer(a, b) ? 1 : newer(b, a) ? -1 : 0;
}
