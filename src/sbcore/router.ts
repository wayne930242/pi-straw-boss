import { basename, isAbsolute } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { HerdrError, type HerdrApi, type HerdrCall, type HerdrRun, type HerdrTab, type Pane } from "../herdrmodel.ts";
import type { HerdrEvents } from "../server-watch.ts";
import { listGate, partial, type CoreClient, type Listing } from "./client.ts";
import { claims, identity, sameSession } from "./facts.ts";
import { inCore, missing, newId, paneId, resolvePane } from "./ids.ts";
import type { Session } from "./protocol.ts";
import { keepViews, showCore, viewOf } from "./view.ts";
import { asPane, asTabs, marker, tokenLabels, visible } from "./rows.ts";

interface Base { run: HerdrRun; call: HerdrCall; events: HerdrEvents; api: HerdrApi }
interface Options {
	self?: string; // full core session id
	newMains?: boolean; bin?: string; splits?: boolean; pi?: string; herdrSocket?: string;
	sessionId?(file: string): string | undefined;
	clock?: { elapsed(): number; sleep(ms: number): Promise<void> };
}
interface Reservation {
	id: string; cwd: string; resumeId?: string; labels: Record<string, string>; vars: Record<string, string>;
	opening?: Promise<void>; // absent until launch; retained on open_unknown to prevent a second launch
	absentAfter?: number; // only a complete list begun after this can rule out a late commit
}
interface Rows { panes: Pane[]; tabs: HerdrTab[] }
const out = (result: unknown) => JSON.stringify({ result });
const flag = (args: string[], key: string) => args.includes(key) ? args[args.indexOf(key) + 1] : undefined;
function pairs(args: string[], name: string): Record<string, string> {
	const entries: [string, string][] = [];
	for (let i = 0; i < args.length; i++) {
		if (args[i] !== name) continue;
		const v = args[++i], at = v?.indexOf("=") ?? -1;
		if (v && at > 0) entries.push([v.slice(0, at), v.slice(at + 1)]);
	}
	return Object.fromEntries(entries);
}
const unsupported = (method: string) => new HerdrError("unsupported", `${method} is not available in core`);
const interrupted = (e: unknown) => e instanceof HerdrError && ["timeout", "closed", "socket_error", "bad_frame"].includes(e.code);

/** Wrap Herdr at the two request boundaries, never the processes using them.
 * The caller chooses this router and whether a new main belongs in core. */
export function routeCore(base: Base, core: CoreClient, options: Options = {}) {
	const pending = new Map<string, Reservation>();
	const clock = options.clock ?? { elapsed: () => performance.now(), sleep: (ms: number) => pause(ms) };
	const now = clock.elapsed;
	const find = (list: Listing, pane: string) => resolvePane(list.sessions, pane, partial(list));
	let last: Session[] | undefined, coreRead: "ok" | "partial" | "stale" | "never" = "never";
	const { optional, responsive } = listGate(core.home);
	async function fresh(ms?: number) {
		const began = now(), list = await core.list(ms);
		for (const [key, r] of pending) if (r.absentAfter !== undefined) {
			// Present: an ordinary session from now on. Absent: only a late, complete list can tell.
			if (list.sessions.some(s => s.id === r.id) || (!partial(list) && began >= r.absentAfter)) pending.delete(key);
		}
		responsive(); last = list.sessions;
		return list;
	}
	async function merge<T extends Partial<Rows>>(rows: T, workspace?: unknown, ms = 1000) {
		// Stale rows are display only. Include the verdict on this reading as well as the router's latest.
		const list = await optional(() => fresh(Math.min(ms, 1000)), now);
		coreRead = list ? (partial(list) ? "partial" : "ok") : last ? "stale" : "never";
		const known = list ? list.sessions : last?.map(s => ({ ...s, status: null })) ?? [];
		// A withdrawn command hides its pane, but its process can still own the file until exit.
		const present = known.filter(s => s.state !== "ended" && (!workspace || workspace === s.labels.group)), live = present.filter(visible);
		return { ...rows, coreRead, coreRows: present.map(identity), ...(rows.panes && { panes: rows.panes.filter(p => !viewOf(p, list && !partial(list) ? present : [])).concat(live.map(asPane)) }),
			...(rows.tabs && { tabs: rows.tabs.concat(asTabs(live)) }) };
	}
	function reserve(args: string[], group: string, tab?: string) {
		const id = newId(), pane = paneId(id), cwd = flag(args, "--cwd"), title = flag(args, "--label");
		if (!cwd || !group) throw unsupported("missing cwd or workspace");
		const vars = { ...pairs(args, "--env"), SBCORE_HOME: core.home, ...(options.herdrSocket && { HERDR_SOCKET_PATH: options.herdrSocket }) };
		pending.set(pane, { id, cwd, vars, resumeId: flag(args, "--sb-resume-id"), labels: { group, ...(title && { title }), ...(tab && { tab }) } });
		return tab ? { pane: { pane_id: pane } } : { tab: { tab_id: pane }, root_pane: { pane_id: pane } };
	}
	// Core can refuse exec after saving the resume command. If withdrawal is
	// uncertain, don't retry open: it could undo the cleanup on a replacement core.
	async function refused(id: string, e: HerdrError, deadline: number) {
		if (e.code === "not_sent" || (e.code === "core_error" && e.message.endsWith("invalid or existing id"))) return e;
		let list: Listing | undefined;
		while (!list) try { list = await fresh(Math.min(1000, deadline - now())); } catch (why) {
			if (!interrupted(why) || now() >= deadline) throw why;
			await clock.sleep(Math.min(250, deadline - now()));
		}
		// Saved before the launch, and a failed launch is answered only with the holder's lock taken:
		// a silent holder is another session's.
		if (!list.sessions.some(s => s.id === id)) {
			// A core keeps its database while it runs, so one without it is not the one that saved the row,
			// unless the refusal itself says that nothing could be saved.
			return list.database === false && !e.message.endsWith("database not writable") ? undefined : e;
		}
		await core.request({ op: "end", id }, Math.min(5000, deadline - now()));
		return new HerdrError("open_withdrawn", `${e.message}; withdrawn`);
	}
	async function launch(pane: string, r: Reservation, program: { args: string[] } | { argv: string[]; file?: string }) {
		const target = "args" in program && flag(program.args, "--session");
		const session = target && (isAbsolute(target) ? r.resumeId ?? options.sessionId?.(target) : target);
		if (target && !session) throw unsupported("missing resume session id");
		const argv = "args" in program ? [options.pi ?? "pi", ...program.args] : program.argv;
		const resume = session ? { argv: ["pi", "--session", session], cwd: r.cwd } : undefined;
		if (r.opening) throw new HerdrError("busy", "already opening this session");
		const { id, cwd, vars } = r, labels = "file" in program && program.file ? { ...r.labels, file: program.file } : r.labels;
		const request = { op: "open", id, cwd, labels, vars, key: `sb:${id}`, argv, on_loss: "args" in program ? "restore" : "tell", resume } as const;
		r.opening = (async () => {
			const deadline = now() + 15_000;
			let uncertain = false, reason = "";
			for (let left = 15_000; left > 0; left = deadline - now()) {
				try {
					const result = await core.request(request, Math.min(left, 12_000));
					if (result.id !== id) throw new HerdrError("bad_frame", "sbcore open: unexpected session id");
					pending.delete(pane); return;
				} catch (e) {
					// A refusal from a replacement core cannot settle a previously lost reply.
					if (!uncertain && e instanceof HerdrError && (e.code === "not_sent" || (e.code === "core_error" && !e.message.includes("still starting")))) {
						const failure = await refused(id, e, deadline).catch(() => undefined);
						if (!failure) { reason = ` (${e.message})`; break; }
						pending.delete(pane); throw failure;
					}
					uncertain = true;
					if (now() < deadline) await clock.sleep(Math.min(250, deadline - now()));
				}
			}
			// Core bounds each request at 15 s. Count from the last lost answer, not the first send.
			r.absentAfter = now() + 15_000;
			throw new HerdrError("open_unknown", `sbcore open ${pane}: outcome unknown${reason}; do not dispatch again`);
		})();
		await r.opening;
		// Never retry open because its separate viewer failed. /boss core show can retry the view.
		if (options.bin && request.on_loss === "restore" && !labels.tab) {
			const list = await fresh().catch(() => undefined);
			const row = list && !partial(list) && list.sessions.find(s => s.id === id);
			if (row) await showCore(base.run, options.bin, core, row).catch(() => {});
		}
	}
	async function close(pane: string, tab: boolean) {
		const uncertain: string[] = [];
		const mine = () => [...pending].filter(([key, r]) => !uncertain.includes(key) && (key === pane || (tab && r.labels.tab === pane)));
		async function settle() {
			for (const [key, r] of mine()) {
				if (!r.opening) { pending.delete(key); continue; }
				await r.opening.catch(() => {});
				if (pending.has(key)) uncertain.push(key);
			}
		}
		// Settle *before* listing: opening a split removes its reservation.
		if (pending.has(pane) && !pending.get(pane)!.opening) { pending.delete(pane); return; }
		await settle();
		// end acknowledges withdrawal, not process exit. The holder may take 5 s to kill it.
		let deadline = now() + 10_000, missing = uncertain;
		while (now() < deadline) {
			try {
				const list = await fresh(Math.min(1000, deadline - now()));
				missing = uncertain.filter(key => pending.has(key) && !list.sessions.some(s => paneId(s.id) === key));
				const root = list.sessions.some(s => paneId(s.id) === pane) ? find(list, pane) : undefined;
				const targets = (tab ? list.sessions.filter(s => asPane(s).tab_id === pane) : root ? [root] : []).filter(s => s.state !== "ended");
				if (!targets.length && !missing.length) {
					// A split may have begun to open while its tab was ending.
					if (mine().length) { await settle(); deadline = now() + 10_000; continue; }
					if (!root && !uncertain.includes(pane)) find(list, pane);
					for (const key of uncertain) pending.delete(key);
					if (options.bin && root?.on_loss === "restore" && !partial(list)) await keepViews(base.run, list.sessions, root.id).catch(() => {});
					return;
				}
				// A missing split or one broken link must not spare its siblings.
				const ends = await Promise.allSettled(targets.filter(s => !s.ending).map(s =>
					core.request({ op: "end", id: s.id }, Math.min(1000, deadline - now()))));
				for (const end of ends) if (end.status === "rejected") {
					// A replacement may not have adopted the holder yet. Only a list can settle absence.
					const e: unknown = end.reason;
					if (!(e instanceof HerdrError && ["detached", "pane_not_found"].includes(e.code))) throw e;
				}
			} catch (e) {
				if (!interrupted(e) && !(e instanceof HerdrError && e.code === "adopting")) throw e;
			}
			if (now() < deadline) await clock.sleep(Math.min(50, deadline - now()));
		}
		throw new HerdrError("timeout", `waiting for sbcore to end ${[pane, ...missing].join(", ")}`);
	}
	async function dispatch(method: string, pane: string, p: Record<string, unknown>, ms?: number): Promise<unknown> {
		if (method === "agent.focus" || method === "tab.focus" || method === "tab.move") throw unsupported(method);
		if (method === "pane.close" || method === "tab.close") { await close(pane, method === "tab.close"); return {}; }
		const r = pending.get(pane);
		const tokens = method === "pane.report_metadata" ? (p.tokens ?? {}) as Record<string, string | null> : undefined;
		const change = (s?: Session): Record<string, string | null> => tokens ? tokenLabels(tokens, s) : { title: String(p.title) };
		if (tokens && marker in tokens) throw unsupported("writing a worker's live marker");
		const metadata = method === "pane.report_metadata" || method === "pane.rename" || method === "tab.rename";
		if (r?.opening) { if (metadata && r.absentAfter === undefined) await r.opening; }
		else if (r && metadata) {
			for (const [k, v] of Object.entries(change())) if (v === null) delete r.labels[k]; else r.labels[k] = v;
			return {};
		}
		if (method === "agent.start") {
			if (!r) throw missing(pane);
			if (!Array.isArray(p.args)) throw unsupported(method);
			await launch(pane, r, { args: p.args }); return {};
		}
		if (method === "pane.run") {
			if (!r) throw unsupported("pane.run outside a reservation");
			// The worker provider has both paths before launch. Never quote or reparse the script as a shell command.
			const { script, file, worker } = p;
			if (p.text !== undefined || typeof script !== "string" || !isAbsolute(script)) throw unsupported(method);
			if (worker === "codex" || worker === "agy") r.labels.worker = worker;
			else if (typeof file !== "string" || !isAbsolute(file)) throw unsupported(method);
			await launch(pane, r, { argv: ["/bin/bash", script], ...(typeof file === "string" && { file }) });
			return {};
		}
		if (method === "pane.restore") {
			let id: string;
			try {
				const list = await fresh(), s = find(list, pane);
				if (!visible(s)) throw missing(pane);
				if (s.state === "running") throw new Error(`sbcore: ${pane} is already running`);
				if (partial(list) || s.state !== "stuck" || !s.resume) throw unsupported("restore without a complete list and a stuck session with a resume command");
				const args = p.args as string[] | undefined, session = args?.[3], file = args?.[4], mine = identity(s);
				// Rotation can update the resume command before the display label catches up.
				if (!session || !file || (mine.session !== session && mine.session !== file)
					|| list.sessions.some(other => other !== s && other.state !== "ended" && sameSession(identity(other), file, session) && (other.on_loss !== "tell" || claims(identity(other))))) throw unsupported("restore with a different or duplicate session");
				id = s.id;
			} catch (error) { throw new HerdrError("not_sent", (error as Error).message); }
			return core.request({ op: "restore", id });
		}
		const list = await fresh(), open = pending.get(pane);
		if (open?.opening && !list.sessions.some(s => s.id === open.id)) throw new HerdrError("open_unknown", `sbcore open ${pane}: not settled yet`);
		const s = find(list, pane), id = s.id;
		if (!visible(s)) throw missing(pane);
		const row = asPane(s);
		if (method === "pane.current" || method === "pane.get") return { pane: row };
		if (method === "pane.split" && (options.splits === false || partial(list) || s.state !== "running")) throw unsupported(method);
		if (method === "pane.split") return reserve(p.args as string[], row.workspace_id!, row.tab_id);
		if (method === "pane.layout") {
			const [width, height] = s.size ?? [120, 40];
			return { layout: { panes: [{ pane_id: row.pane_id, rect: { x: 0, y: 0, width, height } }] } };
		}
		if (method === "pane.process_info") {
			const argv0 = s.argv[0]!;
			return { process_info: { pane_id: row.pane_id, foreground_processes: s.state === "running" ? [{ pid: s.pid, name: basename(argv0), argv0, argv: s.argv }] : [] } };
		}
		if (tokens && !s.pid) throw new HerdrError("detached", "sbcore: no launch pid");
		if (metadata) return core.request({ op: "label", id, set: change(s) }, ms);
		if (s.state !== "running") throw new HerdrError("detached", `sbcore: session ${s.state}`);
		try {
			if (method === "pane.read") return { read: { text: (await core.request({ op: "read", id }, ms)).text!.join("\n") } };
			if (method === "agent.prompt") {
				if (typeof p.text !== "string") throw unsupported(method);
				if (row.agent !== "pi") throw new HerdrError("agent_not_found", "agent_not_found");
				if (s.status === "blocked") throw new HerdrError("agent_blocked", "agent_blocked");
				return await core.request({ op: "input", id, text: p.text, enter: true }, ms);
			}
			if (method === "pane.send_input" || method === "pane.send_keys" || method === "pane.send_text") {
				const keys = Array.isArray(p.keys) ? p.keys : [];
				if (typeof p.text !== "string" && !keys.length) throw unsupported(method);
				if (typeof p.text === "string") {
					const enter = keys.length === 1 && keys[0] === "enter" && method === "pane.send_input";
					const data = method === "pane.send_text" ? { bytes: Buffer.from(p.text).toString("base64") } : { text: p.text, enter };
					await core.request({ op: "input", id, ...data }, ms);
					if (enter || !keys.length) return {};
					const next = await fresh().then(list => find(list, pane)).catch(() => undefined);
					const current = next && asPane(next);
					if (!next || !visible(next) || next.state !== "running" || current?.terminal_id !== row.terminal_id || current?.agent !== row.agent
						|| current?.agent_session?.value !== row.agent_session?.value) throw new HerdrError("partial_input", "sbcore: text sent, keys not sent");
				}
				try { await core.request({ op: "input", id, keys }, ms); }
				catch (e) {
					if (typeof p.text !== "string") throw e;
					const outcome = interrupted(e) ? "key delivery unknown" : "keys not sent";
					throw new HerdrError("partial_input", `sbcore: text sent, ${outcome}`);
				}
				return {};
			}
			throw unsupported(method);
		} catch (e) {
			if (e instanceof HerdrError && e.code === "detached" && !visible(find(await fresh(), pane))) throw missing(pane);
			throw e;
		}
	}
	const target = (method: string, p: Record<string, unknown>) => p.pane_id ?? p.tab_id ?? p.target ?? (method === "pane.current" ? p.caller_pane_id ?? (options.self && paneId(options.self)) : undefined);
	async function guardView(method: string, id: unknown) {
		if (!options.bin || !id || !/^(?:agent\.(prompt|start)|pane\.(run|send_text|send_input|send_keys))$/.test(method)) return;
		const { result } = JSON.parse(await base.run(["pane", "list"])) as { result: { panes: Pane[] } };
		if (result.panes.some(p => p.pane_id === id && p.tokens?.sb_view)) throw unsupported("typing into a viewer");
	}
	const call: HerdrCall = async (method, p, ms) => {
		const id = target(method, p);
		if (inCore(id)) return dispatch(method, id, p, ms);
		await guardView(method, id);
		const reply = await base.call(method, p, ms);
		if (method === "session.snapshot") {
			const r = reply as { snapshot: Rows };
			return { ...r, snapshot: await merge(r.snapshot, undefined, ms) };
		}
		return method === "pane.list" || method === "tab.list" ? merge(reply as Rows, p.workspace_id, ms) : reply;
	};
	const api: HerdrApi = async (method, p) => {
		const id = target(method, p);
		if (inCore(id)) await call(method, p);
		else { await guardView(method, id); await base.api(method, p); }
	};
	const run: HerdrRun = async (args, ms) => {
		const [group, cmd, arg, ...rest] = args, ws = flag(args, "--workspace");
		if (cmd === "list" && (group === "pane" || group === "tab")) {
			const reply = JSON.parse(await base.run(args, ms));
			return out(await merge(reply.result, ws, ms));
		}
		if (group === "tab" && cmd === "create" && (flag(args, "--sb-resume-id") || options.newMains) && pairs(args, "--env").STRAW_BOSS_ROLE === "main") return out(reserve(args, ws!));
		const method = `${group}.${cmd?.replaceAll("-", "_")}`;
		const id = method === "pane.current" ? options.self && paneId(options.self) : method === "agent.start" || method === "pane.process_info" ? flag(args, "--pane") : arg;
		if ((group !== "pane" && group !== "tab" && group !== "agent") || !inCore(id)) {
			await guardView(method, id); return base.run(args, ms);
		}
		const tokens: Record<string, string | null> = pairs(rest, "--token");
		rest.forEach((v, i) => { if (v === "--clear-token") tokens[rest[i + 1]!] = null; });
		const reply = await dispatch(method, id, { args: method === "agent.start" ? args.slice(args.indexOf("--") + 1) : args,
			title: rest.join(" "), text: cmd === "send-keys" ? undefined : rest[0], keys: cmd === "send-keys" ? rest : undefined, tokens }, ms);
		return method === "pane.read" ? (reply as { read: { text: string } }).read.text : out(reply);
	};
	const events: HerdrEvents = (types, on) => {
		const stop = base.events(types, on);
		if (!types.some(t => t.startsWith("pane."))) return stop;
		const previous = new Map<string, Pane>();
		const unwatch = core.watch(update => {
			responsive();
			if (Array.isArray(update)) {
				previous.clear();
				for (const s of update.filter(visible)) previous.set(s.id, asPane(s));
				on(null); return;
			}
			const before = previous.get(update.id), pane = asPane(update);
			const emit = (type: string) => {
				if (types.includes(type)) on({ event: type.replace(".", "_"), data: { pane, pane_id: pane.pane_id, workspace_id: pane.workspace_id, agent: pane.agent } });
			};
			if (!visible(update)) { if (previous.delete(update.id)) emit("pane.closed"); return; }
			previous.set(update.id, pane);
			emit(before ? "pane.updated" : "pane.created");
			if (pane.agent && (!before?.agent || before.terminal_id !== pane.terminal_id)) emit("pane.agent_detected");
		});
		return () => { stop(); unwatch(); };
	};
	return { run: Object.assign(run, { core, herdr: base.run }), call, api, events, merge, get coreRead() { return coreRead; } };
}
