import { randomUUID } from "node:crypto";
import { existsSync, renameSync, writeFileSync } from "node:fs";
import { Type } from "typebox";
import { checkText, clean } from "./board.ts";
import { advanceFork, createFork, crossings, dropFork, type Fork, FORK_IDS, forkRepos, forksDir, handoffPath, type LiveFacts, liveRefusal, readFork, readForks, runningChildren, stepAt, uncovered, handFork } from "./fork.ts";
import { panes } from "./herdr.ts";
import { modelLine } from "./host/main-launch.ts";
import { checkMainModel } from "./host/main-model.ts";
import { subagents } from "./netdata.ts";
import { activateNamed, roleTool } from './deferred.ts';
import { FORK_MESSAGE, forkMark, importRefusal, ledgerList } from "./forkimport.ts";
import { forkHandoff, forkTaken, forkTakenReminder, forkWaiting } from "./forktext.ts";
import { forkDelivery } from "./forkdelivery.ts";
import { originalMove } from "./forkproof.ts";
import { owedOf } from "./owed.ts";
import type { Reach } from "./reach.ts";
import type { Kit } from "./state.ts";
import { ticketHandoff } from "./teamwork.ts";
import { GUARD_EVENT, type LedgerChange, READY_EVENT } from "./todoledger.ts";
import { checkTopic, readTopic, topicsDir } from "./topic.ts";

// boss_fork (docs/specs/2026-11-30-boss-fork.md; the boss, 2026-11-30: 「fork ，可以把自己的一部分工作從現在的 topic 拉出，交給一個獨立的 main agent 處理 … 伴隨移動自己部分 todos 過去（已經派工的 todo 必須等結束）」), the source's side:
// the tool (reserve, move, ask the tower; the same call picks up a fork that stopped) and the ledger guard `sb-fork` that refuses a move of a todo whose child still runs, whoever moves it. The new main's side is forkimport.ts.

export const BOSS_FORK_DESCRIPTION = "Main: split idle todos (ids, topic, why). Or check by fork ID alone; retry only as shown after recovery. Exact provider/id.";
const parameters = () => Type.Object({
	fork: Type.Optional(Type.String()), retry: Type.Optional(Type.Integer()),
	ids: Type.Optional(Type.Array(Type.Number())),
	topic: Type.Optional(Type.Object({ name: Type.String(), scope: Type.String(), repos: Type.Optional(Type.Array(Type.String())) })),
	why: Type.Optional(Type.String()),
	model: Type.Optional(Type.String()), thinking: Type.Optional(Type.String()),
	replies: Type.Optional(Type.Array(Type.String())),
});

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const short = (id: string) => id.slice(0, 8);
const failed = (o: { isError: boolean; result?: { content?: { text?: string }[]; details?: unknown; isError?: boolean } }) => o.isError || o.result?.isError === true || (isObject(o.result?.details) && typeof o.result.details.error === "string");
const textOf = (o: { result?: { content?: { text?: string }[] } }) => (o.result?.content ?? []).map((c) => c.text ?? "").join(" ").trim();
type Nested = { executeTool(name: string, args: unknown): Promise<{ isError: boolean; result: { content: { text?: string }[]; details?: unknown; isError?: boolean } }> };

/** What sb sees of the children that may still run, read at each move (fork.ts `LiveFacts`): the registry, Herdr's panes, and this session's children that survive a restart of it. */
export async function liveFacts({ cfg, s }: Pick<Kit, "cfg" | "s">): Promise<LiveFacts> {
	const all = await panes(cfg.run).catch(() => undefined), mine = all?.find((p) => p.pane_id === s.at?.paneId);
	return { runs: runningChildren(), panes: all ?? "unknown", children: all ? subagents(mine, all, cfg.now()) : [] };
}
/** The ledger guard `sb-fork` (`moves: true`): a move whose batch holds a todo whose child still runs, or may, is refused, whoever calls `todo move`. Registered in every session that runs sb outside a subagent. */
export function registerForkGuard(kit: Kit): void {
	const { pi } = kit;
	const check = async (change: LedgerChange) => {
		if (!isObject(change?.params)) return undefined;
		if (change.op === "create" && change.params.action === "import" && change.params.append === true) return importRefusal(kit, change); // a fork's todos land with the tower's topic
		return change.op === "move" && Array.isArray(change.params.ids) && Array.isArray(change.before) ? liveRefusal(change.before, change.params.ids as number[], "move it", await liveFacts(kit)) : undefined;
	};
	const register = () => pi.events?.emit?.(GUARD_EVENT, { v: 1, id: "sb-fork", imports: true, moves: true, check });
	register();
	pi.events?.on(READY_EVENT, (data) => { if (isObject(data) && data.v === 1) register(); });
}

export interface ForkDeps { holds(): boolean; duty(): string | undefined; remote(): boolean; callTower: Reach["callTower"]; read: Reach["read"]; post: Reach["post"]; refresh(): void }

export function createForks(kit: Kit, d: ForkDeps) {
	const { pi, cfg, s, me, role, guiDir } = kit, dir = forksDir(guiDir), delivery = forkDelivery(kit, d);
	const reply = ({ text, details }: { text: string; details: Fork }) => {
		const saved = readTopic(topicsDir(guiDir), details.id)?.pick, model = details.model;
		const line = saved ? modelLine(saved, true, model) : model ? modelLine({ by: "given", model }) : "model: pending tower pick";
		return { content: [{ type: "text" as const, text: `${text}\n${line}` }], details };
	};
	let syncTool: (() => void) | undefined;
	const busy = new Set<string>(); // the forks this process is reserving or moving now: a second call meanwhile never takes one for a stale reservation
	const nameOf = () => pi.getSessionName() || s.ownName || me().slice(0, 8);
	const refuseCaller = () => {
		if (d.remote()) throw new Error("A teammate's turn cannot split this main's work");
		if (s.isTower || role() === "tower") throw new Error("A tower does not fork: it opens mains, and holds no todos to fork");
		if (s.isTrain || role() === "train") throw new Error("A train does not fork: its steps are its own, and its list never moves");
		if (role() !== "main") throw new Error("Only a tab's main forks; a chatter promotes first (boss_promote)");
		if (d.duty() === "integrator") throw new Error("An integrator does not fork: its remit is its project's merge train, and it holds no topic");
		if (s.openedBy?.startsWith("link:")) throw new Error(`A main opened for a teammate's device (${s.openedBy.slice(0, 40)}) does not fork: its work would run outside the device's revoke and signed stop`);
	};
	/** The move through the ledger's own tool, so it runs the validation and guards a model's call runs; its move file's path, or the refusal. */
	const move = async (ctx: Nested, ids: number[], to: string, drop: boolean) => {
		const out = await ctx.executeTool("todo", { action: "move", ids, to, ...(drop ? { dropBlockers: true } : {}) });
		const path = isObject(out.result?.details) && typeof out.result.details.movePath === "string" ? out.result.details.movePath : undefined;
		return failed(out) || !path ? { refusal: textOf(out) || "the todo tool gave no move file" } : { path };
	};
	/** The fork's handoff file, from the tasks its move file holds: written aside and renamed into place, so it is whole or the one before (fork-review-F007). */
	const writeHandoff = (f: Fork) => {
		const tasks = originalMove(f);
		const file = handoffPath(dir, f.id), temp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
		writeFileSync(temp, forkHandoff(f, tasks, f.topic), { mode: 0o600 });
		renameSync(temp, file);
		return ticketHandoff(pi, tasks);
	};

	// The tombstones must match this main, the whole batch and the recorded move (fork-review-F005).
	// A plain `todo move` has no fork record and is never taken over.
	const proofOf = (f: Fork | undefined, to: string, ids: number[], tombs: Json[]): string | undefined => {
		const list = ids.map((n) => `#${n}`).join(", "), moveIds = [...new Set(tombs.map((t) => String((t.moved as Json).moveId)))];
		if (!f) return `sb: ${list} moved to session ${short(to)} with a todo move that no fork of this main recorded: sb takes over no plain move; nothing changed`;
		if (f.source.id !== me()) return `sb: fork ${short(f.id)} belongs to main ${clean(f.source.name, 40)} (session ${f.source.id}), which picks it up; nothing changed`;
		if (f.ids.join() !== [...ids].sort((a, b) => a - b).join()) return `sb: fork ${short(f.id)} moved ${f.ids.map((n) => `#${n}`).join(", ")}: give all of them to pick it up; nothing changed`;
		if (moveIds.length > 1 || (f.moveId && moveIds[0] !== f.moveId)) return `sb: ${list} moved to session ${short(to)} with move ${moveIds[0]!.slice(0, 8)}, and fork ${short(f.id)} recorded move ${f.moveId!.slice(0, 8)}; nothing changed`;
		return undefined;
	};
	/** Makes fork `f` whole on this main's side: the mark of the replies it handed away, its move file (the ledger rebuilds it from the tombstones, with no second move) and `moved` step, and its handoff file. */
	async function restore(ctx: Nested, f: Fork, ids: number[], tombs: Json[]) {
		const to = f.id, moveId = (tombs[0]?.moved as Json | undefined)?.moveId;
		forkMark(kit, f, "fork", () => ({ owed: f.replies.map((r) => r.id) })); // a stop after the move and before this mark left them owed here (fork-review-F003)
		const lost = !f.movePath || !existsSync(f.movePath);
		if (lost && !tombs.length) throw new Error(`Fork ${short(to)}: its move file is gone, and this list holds none of its tombstones to rebuild it from (they stayed with session ${f.origin ?? f.source.id}); nothing changed`);
		if (lost) {
			if (typeof ctx?.executeTool !== "function") throw new Error(`Fork ${short(to)}: its move file is gone, and this pi cannot run the todo tool from a tool to rebuild it`);
			const out = await move(ctx, ids, to, false);
			if ("refusal" in out) throw new Error(`Fork ${short(to)}: its move file could not be rebuilt (${clean(out.refusal, 300)}); nothing changed`);
			f = advanceFork(dir, to, "moved", { movePath: out.path, ...(typeof moveId === "string" ? { moveId } : {}) }) ?? f;
		}
		return { fork: f, lost, reminder: writeHandoff(f) }; // again from the move file, whatever an earlier stop left
	}
	async function resume(ctx: Nested, given: Fork, ids: number[], tombs: Json[], { model, thinking }: Pick<Fork, "model" | "thinking">) {
		if (thinking !== undefined && given.thinking !== thinking) throw new Error(`Retry fork ${short(given.id)} with its original thinking: ${given.thinking ?? "omit thinking"}`);
		if (model !== undefined && given.model !== model) throw new Error(`Retry fork ${short(given.id)} with its original model: ${given.model ?? "omit model"}`);
		if (given.step === "imported") return delivery.inspect(given.id);
		const { lost, reminder } = await restore(ctx, given, ids, tombs);
		const result = await delivery.inspect(given.id, "pickup", lost);
		return { ...result, text: result.text + reminder };
	}

	pi.on("before_agent_start", () => {
		syncTool?.();
		// A successor's forks it took over at its handover, and the source's own forks that wait for their main (2026-12-04), until the tower opened each one's main.
		const open = d.holds() && me() ? readForks(dir, cfg.now()).filter((f) => f.source.id === me() && stepAt(f.step) >= stepAt("moved") && stepAt(f.step) < stepAt("opened")) : [];
		const taken = open.filter((f) => f.origin !== undefined), own = open.filter((f) => f.origin === undefined);
		const text = [...(taken.length ? [forkTakenReminder(taken, cfg.now())] : []), ...(own.length ? [forkWaiting(own, cfg.now())] : [])].join("\n");
		if (text) activateNamed(pi, text);
		return text ? { message: { customType: FORK_MESSAGE, content: text, display: false } } : undefined;
	});
	return {
		/** This main's forks that are still open, each made whole from its tombstones (a pickup's `restore`) for a successor to take; a fork that cannot be made whole stays, with the line that says why. */
		async ready(ctx?: unknown): Promise<{ forks: Fork[]; kept: string[] }> {
			const list = ledgerList(s.branch())?.tasks ?? [], forks: Fork[] = [], kept: string[] = [];
			for (const f of readForks(dir, cfg.now())) {
				if (f.source.id !== me() || f.step === "imported" || busy.has(f.id)) continue;
				const tombs = list.filter((t) => isObject(t.moved) && t.moved.to === f.id), named = `fork ${short(f.id)} (${f.ids.map((n) => `#${n}`).join(", ")})`;
				if (f.step === "reserved" && !tombs.length) continue; // its move never committed: nothing of it to hand on (fork-review-F009)
				try {
					// A committed batch is made whole from this main's tombstones first, which the successor's list does not hold (fork-review-F009).
					if (tombs.length && tombs.map((t) => t.id as number).sort((a, b) => a - b).join() !== f.ids.join()) throw new Error(`its tombstones here are ${tombs.map((t) => `#${String(t.id)}`).join(", ")}, not the fork's`);
					const refusal = tombs.length ? proofOf(f, f.id, f.ids, tombs) : undefined;
					if (refusal) throw new Error(refusal);
					forks.push((await restore(ctx as Nested, f, f.ids, tombs)).fork);
				} catch (error) {
					kept.push(`${named} stayed with you: ${clean((error as Error).message, 200)}.`);
				}
			}
			return { forks, kept };
		},
		/** Names `to` as the source of each fork `ready` made whole, each checked again under its lock (fork.ts `handFork`); `went` holds only the records rewritten (no pi call: a rotation's `setup` runs it after the old session's teardown). */
		pass(forks: readonly Fork[], to: string): { went: Fork[]; kept: string[] } {
			const went: Fork[] = [], kept: string[] = [];
			for (const fork of forks) {
				let out: Fork | string;
				try { out = handFork(dir, fork.id, fork.source.id, to); } catch (error) { out = clean((error as Error).message, 200); }
				if (typeof out === "string") kept.push(`fork ${short(fork.id)} was not handed on: ${out}.`);
				else went.push(out);
			}
			return { went, kept };
		},
		/** Hands this main's forks that are still open to its successor (boss_handover; the boss, 2026-11-30: 「讓接班的 main 接管」): each record names the successor as its source, and keeps where the todos moved from. */
		async inherit(to: string, ctx?: unknown): Promise<string> {
			const made = await this.ready(ctx), { went, kept } = this.pass(made.forks, to);
			// The successor hears of them from this main at once; its own sb reminds it at each turn until each one's main is opened.
			const sent = went.length ? await d.post(to, forkTaken({ name: nameOf(), id: me() }, went), "handoff", "main", false).then((r) => r.status === "sent", () => false) : false;
			const names = went.map((f) => `fork ${short(f.id)} (${f.ids.map((n) => `#${n}`).join(", ")})`).join(", ");
			return [...(went.length ? [`${names} went to your successor, ${sent ? "which sb told how to pick them up" : "which sb could not tell now; its sb reminds it at each turn"}.`] : []), ...made.kept, ...kept].join(" ");
		},
		addTool() {
			syncTool ??= roleTool(pi, d.holds, {
				name: "boss_fork", label: "boss_fork", description: BOSS_FORK_DESCRIPTION, parameters: parameters(), defaultActive: false,
				execute: async (_id, params, _signal, _update, ctx) => {
					refuseCaller();
					if (!d.holds()) throw new Error("Only a topic-holding main can fork");
					if (params.fork !== undefined || params.retry !== undefined) {
						if (typeof params.fork !== "string" || Object.keys(params).some(k => k !== "fork" && k !== "retry") || (params.retry !== undefined && (!Number.isSafeInteger(params.retry) || params.retry < 0))) throw new Error("Use fork alone to check, or combine it only with the retry number shown");
						return reply(await delivery.inspect(params.fork, params.retry));
					}
					if (!params.topic || !params.ids || params.why === undefined) throw new Error("Give ids, topic and why to split work, or just fork to check a previous request");
					checkMainModel(ctx, params);
					const nested = ctx as unknown as Nested & { cwd?: string };
					if (typeof nested?.executeTool !== "function") throw new Error("This pi cannot run a tool from a tool (ctx.executeTool), which boss_fork needs to move the todos");
					const cwd = nested.cwd ?? cfg.cwd(), now = cfg.now(), entries = s.branch(), list = ledgerList(entries), ids = [...new Set(params.ids)];
					if (!ids.length || ids.length > FORK_IDS || ids.length !== params.ids.length || ids.some((n) => !Number.isSafeInteger(n) || n < 1)) throw new Error(`ids is a list of 1 to ${FORK_IDS} distinct todo ids`);
					// A fork this main took over from the main it succeeded: its list holds none of the todos (a handover exports no deleted task), so the record is the proof.
					const taken = readForks(dir, now).filter((f) => f.source.id === me() && f.origin !== undefined && f.ids.join() === [...ids].sort((a, b) => a - b).join() && stepAt(f.step) >= stepAt("moved"));
					if (taken.length > 1 || (taken.some(f => !f.imported) && list?.tasks.some(t => ids.includes(t.id as number)))) throw new Error(`Ambiguous todo ids after handover. Check by fork id: ${taken.map(f => f.id).join(", ")}`);
					if (taken[0] && !list?.tasks.some(t => ids.includes(t.id as number))) return reply(await resume(nested, taken[0], ids, [], params));
					if (!list) throw new Error("boss_fork moves todos with pi-todo-ledger (0.12.0 or later), and this session's list is not one (rpiv-todo, or no list yet)");
					const batch = ids.map((id) => list.tasks.find((t) => t.id === id)), missing = ids.filter((_, i) => !batch[i]);
					if (missing.length) throw new Error(`${missing.map((n) => `#${n}`).join(", ")} ${missing.length === 1 ? "is" : "are"} not in your list`);
					const tombs = (batch as Json[]).filter((t) => isObject(t.moved)), targets = new Set(tombs.map((t) => String((t.moved as Json).to)));
					if (tombs.length && (targets.size > 1 || tombs.length !== batch.length)) throw new Error(`${tombs.map((t) => `#${String(t.id)}`).join(", ")} moved already: fork the others with a call of their own; nothing changed`);
					if (tombs.length) {
						const to = [...targets][0]!, f = readFork(dir, to), refusal = proofOf(f, to, ids, tombs);
						if (refusal) throw new Error(refusal);
						return reply(await resume(nested, f!, ids, tombs, params));
					}
					const gone = batch.filter((t) => t!.status === "deleted");
					if (gone.length) throw new Error(`${gone.map((t) => `#${String(t!.id)}`).join(", ")} ${gone.length === 1 ? "is" : "are"} deleted`);
					const live = liveRefusal(list.tasks, ids, "fork again", await liveFacts(kit));
					if (live) throw new Error(live);
					const cut = crossings(list.tasks, new Set(ids));
					if (cut.open.length) throw new Error(`sb: ${cut.open.map(([a, b]) => `#${a} waits on #${b}`).join(", ")}, and one end stays: include ${[...new Set(cut.open.flat().filter((n) => !ids.includes(n)))].map((n) => `#${n}`).join(", ")} in ids, or finish it first; nothing moved`);
					const owed = owedOf(entries, me(), now), replies = (params.replies ?? []).map((id) => {
						const o = owed.find((x) => x.id === id);
						if (!o) throw new Error(`${clean(id, 80)} is no reply this main owes now${owed.length ? ` (it owes ${owed.map((x) => x.id).join(", ")})` : ""}`);
						return { id: o.id, from: o.from, at: o.at, text: o.text, tower: o.tower };
					});
					const moved = batch as Json[], topic = checkTopic({ ...params.topic, repos: params.topic.repos ?? forkRepos(moved, cwd) }), miss = uncovered(topic, moved, cwd); // a given topic and a derived one alike (fork-review-F004)
					if (miss) throw new Error(`sb: the proposed topic does not cover ${miss}: give repos that cover it, or leave repos out; nothing moved`);
					const why = checkText("why", params.why, 200);
					// A reserved fork of this main whose move committed nothing is stale: gone before the next one.
					for (const old of readForks(dir, now)) if (old.source.id === me() && old.step === "reserved" && !busy.has(old.id) && !list.tasks.some((t) => isObject(t.moved) && t.moved.to === old.id)) dropFork(dir, old.id);
					const id = randomUUID();
					busy.add(id);
					try {
						let f = createFork(dir, { v: 1, id, source: { id: me(), name: nameOf(), workspace: s.at?.workspaceId ?? "", cwd }, ids: [...ids].sort((a, b) => a - b), tasks: moved.map((t) => ({ id: t.id as number, ...(typeof t.uid === "string" ? { uid: t.uid } : {}), subject: String(t.subject) })).sort((a, b) => a.id - b.id), topic, ...(params.model !== undefined ? { model: params.model, thinking: params.thinking } : {}), why, replies, step: "reserved", at: now, asks: 0 });
						let out = await move(nested, ids, id, cut.settled > 0);
						// A move that committed but answered no file is the ledger's to rebuild: the same ids and destination again.
						const committed = () => ledgerList(s.branch())?.tasks.some((t) => ids.includes(t.id as number) && isObject(t.moved) && t.moved.to === id);
						if ("refusal" in out && committed()) out = await move(nested, ids, id, false);
						if ("refusal" in out) {
							if (!committed()) dropFork(dir, id);
							throw new Error(`The move was refused: ${clean(out.refusal, 600)}${committed() ? `. It committed: call boss_fork again with the same ids to pick up fork ${short(id)}` : "; nothing moved"}`);
						}
						const moveId = ledgerList(s.branch())?.tasks.find((t) => t.id === ids[0] && isObject(t.moved))?.moved as Json | undefined;
						forkMark(kit, f, "fork", () => ({ owed: replies.map((r) => r.id) })); // the replies that moved leave this main's owed list, with the move
						f = advanceFork(dir, id, "moved", { movePath: out.path, ...(typeof moveId?.moveId === "string" ? { moveId: moveId.moveId } : {}) }) ?? f;
						const reminder = writeHandoff(f);
						d.refresh();
						const asked = await delivery.initial(f);
						const list2 = f.tasks.map((t) => `#${t.id}`).join(", ");
						return reply({ text: `Moved ${list2} to fork ${short(id)} (session id ${id}, move file ${out.path}); ${asked.text}. They are off your list and board now: do not work on them.${replies.length ? ` The replies ${replies.map((r) => r.id).join(", ")} went with them.` : ""}${reminder}`, details: asked.fork });
					} finally {
						busy.delete(id);
					}
				},
			});
		},
	};
}
