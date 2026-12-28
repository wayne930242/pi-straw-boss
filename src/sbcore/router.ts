import { basename, isAbsolute } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { HerdrError, type HerdrApi, type HerdrCall, type HerdrRun, type HerdrTab, type Pane } from "../herdrmodel.ts";
import type { HerdrEvents } from "../server-watch.ts";
import type { CoreClient } from "./client.ts";
import { inCore, missing, newId, paneId, resolvePane } from "./ids.ts";
import type { Session } from "./protocol.ts";
import { asPane, asTabs, tokenLabels, visible } from "./rows.ts";

interface Base { run: HerdrRun; call: HerdrCall; events: HerdrEvents; api: HerdrApi }
interface Options {
	self?: string; // full core session id
	newMains?: boolean; pi?: string; shell?: string; herdrSocket?: string;
	sessionId?(file: string): string | undefined;
}
interface Reservation { id: string; cwd: string; labels: Record<string, string>; vars: Record<string, string>; opening?: Promise<void> }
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

/** Wrap Herdr at the two request boundaries, never the processes using them.
 * The caller chooses this router and whether a new main belongs in core. */
export function routeCore(base: Base, core: CoreClient, options: Options = {}): Base {
	const pending = new Map<string, Reservation>();
	let last: Session[] | undefined;
	async function fresh() {
		const list = await core.list();
		if (list.adopting) throw new HerdrError("adopting", "sbcore is reconnecting to its holders");
		return last = list.sessions;
	}
	async function merge<T extends Partial<Rows>>(rows: T, workspace?: unknown) {
		// A stale snapshot is for display only. No get, input or close uses it.
		const known = await fresh().catch(e => { if (!last) throw e; return last; });
		const live = known.filter(s => visible(s) && (!workspace || workspace === s.labels.group));
		return { ...rows, ...(rows.panes && { panes: rows.panes.concat(live.map(asPane)) }),
			...(rows.tabs && { tabs: rows.tabs.concat(asTabs(live)) }) };
	}
	function reserve(args: string[], group: string, tab?: string) {
		const id = newId(), pane = paneId(id), cwd = flag(args, "--cwd"), title = flag(args, "--label");
		if (!cwd || !group) throw unsupported("missing cwd or workspace");
		const vars = { ...pairs(args, "--env"), SBCORE_HOME: core.home, ...(options.herdrSocket && { HERDR_SOCKET_PATH: options.herdrSocket }) };
		pending.set(pane, { id, cwd, vars, labels: { group, ...(title && { title }), ...(tab && { tab }) } });
		return tab ? { pane: { pane_id: pane } } : { tab: { tab_id: pane }, root_pane: { pane_id: pane } };
	}
	async function launch(pane: string, r: Reservation, args?: string[]) {
		const pi = options.pi ?? "pi", target = args && flag(args, "--session");
		const session = target && (isAbsolute(target) ? options.sessionId?.(target) : target);
		if (target && !session) throw unsupported("missing resume session id");
		const argv = args ? [pi, ...args] : [options.shell ?? "/bin/sh", "-l"];
		const resume = session ? { argv: [pi, "--session", session], cwd: r.cwd } : undefined;
		if (r.opening) throw new HerdrError("busy", "already opening this session");
		const { id, cwd, labels, vars } = r;
		r.opening = core.request({ op: "open", id, cwd, labels, vars, key: `sb:${id}`, argv, on_loss: args ? "restore" : "tell", resume }).then(result => {
			if (result.id !== id) throw new HerdrError("bad_frame", "sbcore open: unexpected session id");
		}).finally(() => pending.delete(pane));
		await r.opening;
	}
	async function close(pane: string, tab: boolean) {
		const r = pending.get(pane);
		if (r?.opening) await r.opening;
		else if (pending.delete(pane)) return;
		const rows = await fresh(), root = resolvePane(rows, pane);
		const targets = (tab ? rows.filter(s => asPane(s).tab_id === pane) : [root]).filter(visible);
		if (tab) {
			for (const [key, child] of pending) if (child.labels.tab === pane) {
				if (child.opening) await close(key, false);
				else pending.delete(key);
			}
		}
		if (!targets.length) return;
		for (const s of targets) await core.request({ op: "end", id: s.id });
		// end acknowledges withdrawal, not process exit. A parked session's
		// resume command still conflicts until the holder reports that exit.
		for (let i = 0; ; i++) {
			if (!(await fresh()).some(s => targets.some(t => t.id === s.id) && s.state !== "ended")) break;
			if (i === 100) throw new HerdrError("timeout", "waiting for sbcore to end the program");
			await pause(50);
		}
	}
	async function dispatch(method: string, pane: string, p: Record<string, unknown>, ms?: number): Promise<unknown> {
		if (method === "agent.focus" || method === "tab.focus" || method === "tab.move") throw unsupported(method);
		if (method === "pane.close" || method === "tab.close") { await close(pane, method === "tab.close"); return {}; }
		const r = pending.get(pane);
		const change = (s?: Session): Record<string, string | null> => method === "pane.report_metadata" ? tokenLabels(p.tokens as Record<string, string | null>, s) : { title: String(p.title) };
		const metadata = method === "pane.report_metadata" || method === "pane.rename" || method === "tab.rename";
		if (r?.opening && metadata) await r.opening;
		else if (r && metadata) {
			for (const [k, v] of Object.entries(change())) if (v === null) delete r.labels[k]; else r.labels[k] = v;
			return {};
		}
		if (method === "agent.start") {
			if (!r) throw missing(pane);
			if (!Array.isArray(p.args)) throw unsupported(method);
			await launch(pane, r, p.args); return {};
		}
		if (r && method === "pane.run") await launch(pane, r);
		const s = resolvePane(await fresh(), pane), id = s.id;
		if (!visible(s)) throw missing(pane);
		const row = asPane(s);
		if (method === "pane.current" || method === "pane.get") return { pane: row };
		if (method === "pane.split") return reserve(p.args as string[], row.workspace_id!, row.tab_id);
		if (method === "pane.layout") {
			const [width, height] = s.size ?? [120, 40];
			return { layout: { panes: [{ pane_id: row.pane_id, rect: { x: 0, y: 0, width, height } }] } };
		}
		if (method === "pane.process_info") {
			const argv0 = s.argv[0]!;
			return { process_info: { pane_id: row.pane_id, foreground_processes: s.state === "running" ? [{ pid: s.pid, name: basename(argv0), argv0, argv: s.argv }] : [] } };
		}
		if (metadata) return core.request({ op: "label", id, set: change(s) }, ms);
		if (s.state !== "running") throw new HerdrError("detached", `sbcore: session ${s.state}`);
		try {
			if (method === "pane.read") return { read: { text: (await core.request({ op: "read", id }, ms)).text!.join("\n") } };
			if (method === "agent.prompt" || method === "pane.run") {
				if (typeof p.text !== "string") throw unsupported(method);
				if (method === "agent.prompt" && (!row.agent || s.status === "blocked")) throw new HerdrError("agent_blocked", "agent_blocked");
				if (method === "pane.run" && (!r || row.agent)) throw unsupported("pane.run outside a new worker shell");
				return await core.request({ op: "input", id, text: p.text, enter: true }, ms);
			}
			if (method === "pane.send_input" || method === "pane.send_keys" || method === "pane.send_text") {
				if (typeof p.text !== "string" && !(Array.isArray(p.keys) && p.keys.length)) throw unsupported(method);
				if (typeof p.text === "string") await core.request({ op: "input", id, bytes: Buffer.from(p.text).toString("base64") }, ms);
				if (Array.isArray(p.keys) && p.keys.length) {
					if (typeof p.text === "string") {
						const now = resolvePane(await fresh(), pane);
						if (!visible(now) || now.state !== "running" || asPane(now).terminal_id !== row.terminal_id) throw missing(pane);
					}
					await core.request({ op: "input", id, keys: p.keys }, ms);
				}
				return {};
			}
			throw unsupported(method);
		} catch (e) {
			if (e instanceof HerdrError && e.code === "detached" && !visible(resolvePane(await fresh(), pane))) throw missing(pane);
			throw e;
		}
	}
	const target = (method: string, p: Record<string, unknown>) => p.pane_id ?? p.tab_id ?? p.target ?? (method === "pane.current" ? p.caller_pane_id ?? (options.self && paneId(options.self)) : undefined);
	const call: HerdrCall = async (method, p, ms) => {
		const id = target(method, p);
		if (inCore(id)) return dispatch(method, id, p, ms);
		const reply = await base.call(method, p, ms);
		if (method === "session.snapshot") {
			const r = reply as { snapshot: Rows };
			return { ...r, snapshot: await merge(r.snapshot) };
		}
		return method === "pane.list" || method === "tab.list" ? merge(reply as Rows, p.workspace_id) : reply;
	};
	const api: HerdrApi = async (method, p) => { if (inCore(target(method, p))) await call(method, p); else await base.api(method, p); };
	const run: HerdrRun = async (args, ms) => {
		const [group, cmd, arg, ...rest] = args, ws = flag(args, "--workspace");
		if (cmd === "list" && (group === "pane" || group === "tab")) {
			const reply = JSON.parse(await base.run(args, ms));
			return out(await merge(reply.result, ws));
		}
		if (group === "tab" && cmd === "create" && options.newMains && pairs(args, "--env").STRAW_BOSS_ROLE === "main") return out(reserve(args, ws!));
		const method = `${group}.${cmd?.replaceAll("-", "_")}`;
		const id = method === "pane.current" ? options.self && paneId(options.self) : method === "agent.start" || method === "pane.process_info" ? flag(args, "--pane") : arg;
		if ((group !== "pane" && group !== "tab" && group !== "agent") || !inCore(id)) return base.run(args, ms);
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
	return { run, call, api, events };
}
