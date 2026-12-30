import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ClaimDeps } from "./claimlook.ts";
import { announced, type AskItem, CLAIMS, type Ended, type History, type judge, KEEP, KEEP_MAX, type Mark, type Track, type World } from "./claims.ts";
import { execFileExe } from "./exe.mjs";
import { current } from "./pool/fence.ts";
import { poolEnabled, poolKey, readItem, storeOf } from "./pool/store.ts";
import { strayWord } from "./pool/stray.ts";
import { untilInput } from "./pool/timeblock.ts";
import { moveWaitRefusal } from "./pool/waitguard.ts";
import { poolMark } from "./pool/waits.ts";
import type { Kit } from "./state.ts";
import { ridingLinks } from "./todo/handed.ts";
import { ledgerOfBranch } from "./todo/replay.ts";

// Claimed work goes back to the pool, or stays because its main says so (docs/specs/2026-12-24-claims.md, "The question" and "Giving back"). A main answers with `pool {action: "answer", keep, back}`; what has neither an answer nor a
// change a day after it was asked goes back by itself (R5); and a todo whose ticket ended at its source closes as settled by it (R7). Everything here goes through the ledger's own events, so that its guards judge each step, and each step
// is written down before it is taken, so that a crash between two of them is put right by the next look.

type Json = Record<string, unknown>;
type Task = { id: number; uid?: string; subject: string; status: string; blockedBy?: number[]; metadata?: Json; moved?: { to?: string }; handedOver?: { to?: string }; returned?: { link?: string }[] };
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const open = (t: Task) => t.status === "pending" || t.status === "in_progress";
const clock = (at: number) => `${new Date(at).toISOString().slice(0, 16)}Z`;
const reasonOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
const claimAgain = (id: string) => `pool {action: "claim", item: "${id}"}`;

/** The branch's head, for whoever takes the work over: `feat/x at 1234567890ab`. */
const headOf = (repo: string, ref: string) => new Promise<string>((done) => {
	execFileExe("git", ["-C", repo, "rev-parse", "--verify", "--quiet", `refs/heads/${ref}`], { encoding: "utf8", deadline: 5000, windowsHide: true }, (error: unknown, out: unknown) => done(!error && /^[0-9a-f]{40,64}\s*$/.test(String(out)) ? `; ${ref} at ${String(out).slice(0, 12)}` : ""));
});

interface Seams { history(now: number): History; /** The next look judges anew. */ again(): void; /** What may go back, on facts of this moment. */ judged(cwd: string): Promise<ReturnType<typeof judge>["go"]> }
interface Act { ctx: ExtensionContext; items: readonly AskItem[]; ended: readonly Ended[]; now: number; free(): boolean; refused: Map<string, number> }

export function claimBack(kit: Kit, d: Pick<ClaimDeps, "pool" | "ask" | "cars">, seams: Seams) {
	const { pi, cfg, s, me, guiDir } = kit;
	const unsettled = new Set<string>();
	const tasks = () => (ledgerOfBranch(s.branch())?.tasks ?? []) as unknown as Task[];
	const mark = (data: Mark) => pi.appendEntry(CLAIMS, data);
	/** Whether the ledger here moves todos for sb: it says so without writing anything. */
	const able = (): boolean => {
		if (!d.pool || !poolEnabled(guiDir)) return false;
		const probe: { v: 1; sessionId: string; out?: unknown } = { v: 1, sessionId: me() };
		try { pi.events.emit("todo:move-capable", probe); } catch { return false; }
		return probe.out === true;
	};
	/** One write asked of the ledger; undefined when none answers. */
	const ledger = async (event: string, fields: Json): Promise<{ ok: boolean; refusal?: string; released?: { id: number }[]; status?: string } | undefined> => {
		const req: Json = { v: 1, sessionId: me(), ...fields };
		pi.events.emit(event, req);
		return req.out === undefined ? undefined : await (req.out as Promise<{ ok: boolean }>);
	};
	/** Of a copy whose claim is over, who has the work: neither an answer nor a return is this main's to give for it. */
	const strayTask = (t: Task): string | undefined => {
		const m = poolMark(t), it = m && readItem(guiDir, m.key, m.item);
		return m && it && !current(guiDir, it, m, me()) ? strayWord(guiDir, t.uid ?? "", me(), cfg.now(), true, false) ?? `its pool item ${m.item} is not yours any more: delete this copy` : undefined;
	};
	/** Why a todo cannot go to the pool as it stands. */
	const stuckTask = (t: Task, now: number, cwd: string): string | undefined => {
		const key = poolKey(cwd).key, m = poolMark(t);
		if (t.metadata?.sb !== undefined) return "train work stays with its integrator";
		if (m && m.key !== key) return "it came from another project's pool: pool return";
		return moveWaitRefusal(guiDir, cwd, [t as unknown as Json], now)?.replace(/^sb: /, "");
	};
	/** What `judge` asks of the list and of the ticket records here, read once per judging. */
	const reader = (now: number, cwd: string): Pick<World, "stray" | "stuck" | "ticketEnd" | "settles"> => {
		if (!poolEnabled(guiDir)) return {};
		const list = new Map(tasks().filter((t) => t.uid).map((t) => [t.uid!, t]));
		let ends: ((token: string) => unknown) | undefined;
		return {
			stray: (t: Track) => { const task = list.get(t.key); return task && strayTask(task); },
			stuck: (t: Track) => { const task = list.get(t.key); return task && stuckTask(task, now, cwd); },
			// Not one its main opened again, nor one the ledger here did not close.
			settles: (t) => !unsettled.has(t.key) && !list.get(t.key)?.returned?.some((x) => x.link?.startsWith("ticket:")),
			ticketEnd: (ticket) => { try { ends ??= storeOf(poolKey(cwd).project).linkStates(); const id = ticket.toUpperCase(), state = ends(`ticket:${ticket}`) ?? ends(`ticket:${id}`); return state === "landed" ? "done" : state === "dropped" ? "dropped" : undefined; } catch { return undefined; } },
		};
	};
	/** Those the main has not been told of, and a ticket's closing that stopped halfway. */
	const owed = (h: History) => (h.gone.size > 0 && tasks().some((t) => t.uid && h.gone.has(t.uid) && t.moved?.to === "pool")) || tasks().some((t) => t.status === "completed" && ridingLinks(t).some((l) => l.startsWith("ticket:")));

	const why = async (t: Task | undefined, text: string) => { const b = t?.metadata?.boundBranch; return text + (isObject(b) && typeof b.repo === "string" && typeof b.ref === "string" ? await headOf(b.repo, b.ref) : ""); };
	/** R7: closed as handed over to its ticket, which has ended; its check is not marked as passed. */
	async function settle(id: string, uid: string, how: string): Promise<{ released: number[] } | undefined> {
		const link = `ticket:${id}`, at = new Date(cfg.now()).toISOString(), line = `${id} is ${how} at its source`;
		const handed = await ledger("todo:hand-over", { item: uid, to: link, receipt: line, line, at });
		if (!handed?.ok) return undefined;
		const settled = await ledger("todo:settle", { item: uid, link, line, at });
		return { released: (settled?.ok ? settled.released ?? [] : []).map((r) => r.id) };
	}

	/** Gives back what is due and closes what its ticket settled, then tells the main once. It answers whether it told it. */
	async function act({ ctx, items, ended, now, free, refused }: Act): Promise<boolean> {
		const cwd = ctx.cwd ?? cfg.cwd(), done = new Set<string>(), closed: string[] = [], released = new Set<number>();
		if (able()) for (const item of items) {
			if (!item.due || done.has(item.key)) continue;
			for (const uid of item.due) done.add(uid);
			const t = tasks().find((x) => x.uid === item.key), since = seams.history(now).tracks.get(item.key)?.since, text = await why(t, `given back by sb: no answer and no change for a day after it asked${since ? `, last change ${clock(since)}` : ""}`);
			// The last look comes right before the move: git took its time, and the main may have used it.
			if (!free()) break;
			const h = seams.history(cfg.now());
			if (!item.due.every((uid) => { const x = h.tracks.get(uid); return x && (x.closed !== undefined || announced(h, x, cfg.now())); })) continue;
			mark({ returning: item.due });
			const r = await d.pool!.giveBack(cwd, item.due, text).catch((e: unknown) => ({ refusal: reasonOf(e) }));
			if ("refusal" in r && !tasks().some((x) => x.uid && item.due!.includes(x.uid) && x.moved)) { mark({ stayed: item.due }); for (const uid of item.due) refused.set(uid, now); }
		}
		for (const e of ended) {
			if (!free()) break;
			const task = tasks().find((t) => t.uid === e.key);
			if (!task || !open(task) || task.returned?.some((x) => x.link === `ticket:${e.ticket}`)) { refused.set(e.key, now); continue; }
			const r = await settle(e.ticket, e.key, e.how).catch(() => undefined);
			if (!r) { refused.set(e.key, now); unsettled.add(e.key); continue; }
			closed.push(`#${e.id} (${e.ticket} is ${e.how} at its source)`);
			for (const id of r.released) if (id !== e.id) released.add(id);
		}
		// A closing that stopped between its two steps still holds what it blocks.
		for (const t of tasks()) if (t.status === "completed" && t.uid) for (const link of ridingLinks(t).filter((l) => l.startsWith("ticket:"))) await ledger("todo:settle", { item: t.uid, link, line: String((t.handedOver as Json | undefined)?.line ?? "ended at its source"), at: new Date(cfg.now()).toISOString() }).catch(() => undefined);

		const back: { id: number; uid: string; subject: string; item: string }[] = [], over: string[] = [];
		for (const uid of seams.history(cfg.now()).gone) {
			const t = tasks().find((x) => x.uid === uid && x.moved?.to === "pool");
			if (!t || back.some((b) => b.uid === uid)) continue;
			if ((t.moved as { status?: string }).status === "completed") { over.push(uid); continue; } // it only went along with what it had blocked
			const at = () => { const m = poolMark(t); return m ? m.item : d.pool?.itemOfTodo(cwd, uid)?.id; };
			if (!at() || poolMark(t)) await d.pool?.giveBack(cwd, [uid], "").catch(() => undefined); // it moved, and the post did not follow
			const item = at();
			if (item) back.push({ id: t.id, uid, subject: t.subject, item });
		}
		if (!back.length && !closed.length) return false;
		const text = [
			...(back.length ? [`Back in the pool, for nobody answered for it and nothing changed on it in a day: ${back.map((b) => `#${b.id} «${b.subject.slice(0, 80)}» as ${b.item}`).join(", ")}. Nothing is lost: text, evidence and branch went along. If you want it after all, claim it again before another main does: ${claimAgain(back[0]!.item)}${back.length > 1 ? ` (the others by their own item)` : ""}.`] : []),
			...(closed.length ? [`Closed as settled by its ticket, its check not run: ${closed.join(", ")}. If work is left on one, this opens it again: pool {action: "answer", keep: [{id: ${closed[0]!.match(/\d+/)![0]}, after: "…"}]}.`] : []),
			...(released.size ? [`Can go on now: ${[...released].map((id) => `#${id}`).join(", ")}.`] : []),
		].map((l) => `sb: ${l}`).join("\n");
		// Read at its next turn; only work that can go on wakes it.
		pi.sendMessage({ customType: CLAIMS, content: text, display: true, details: { returned: [...back.map((b) => b.uid), ...over] } }, { triggerTurn: released.size > 0 });
		return true;
	}

	/** `pool answer`: each id is judged by itself, so that one that cannot be done stops no other. */
	async function answer(p: Json, cwd: string): Promise<{ text: string; details: unknown }> {
		const now = cfg.now(), keep = (Array.isArray(p.keep) ? p.keep : []).filter(isObject), back = [...new Set((Array.isArray(p.back) ? p.back : []).map(Number))], both = new Set(keep.map((k) => Number(k.id)).filter((id) => back.includes(id)));
		if (!keep.length && !back.length) throw new Error("answer needs keep ([{id, after}]) or back ([id])");
		const kept: string[] = [], given: string[] = [], not: string[] = [], list = tasks(), of = (id: number) => list.filter((t) => t.id === id).at(-1);
		/** What to say of an id that is no open todo here; undefined for an open one. */
		const absent = (id: number): string | undefined => {
			const t = of(id);
			if (both.has(id)) return `#${id} is in keep and in back: name it in one`;
			if (!t) return `#${id} is not on your list`;
			if (t.moved) { const item = t.moved.to === "pool" ? poolMark(t)?.item ?? (t.uid && d.pool?.itemOfTodo(cwd, t.uid)?.id) : undefined; return item ? `#${id} is in the pool already, as ${item}; to take it again: ${claimAgain(item)}` : `#${id} has moved to another list`; }
			return open(t) ? undefined : `#${id} is ${t.status} already`;
		};
		const said: NonNullable<Mark["keep"]> = {}, names = new Map<string, number>();
		for (const k of keep) {
			const id = Number(k.id), t = of(id), lost = t && open(t) && !both.has(id) ? strayTask(t) : undefined, after = typeof k.after === "string" ? k.after.replace(/\s+/g, " ").trim() : "", link = t && !t.moved && t.status === "completed" ? t.handedOver?.to?.split(/\s+/).find((l) => l.startsWith("ticket:")) : undefined, no = link && !both.has(id) ? undefined : absent(id) ?? (lost && `#${id}: ${lost}`);
			if (no) { not.push(no); continue; }
			if (!/[\p{L}\p{N}]/u.test(after)) { not.push(`#${id}: say in after what it is queued behind`); continue; }
			let until = now + KEEP;
			try { until = untilInput(k.until, now) ?? until; } catch (e) { not.push(`#${id}: ${reasonOf(e)}`); continue; }
			if (until <= now) { not.push(`#${id}: its until has passed`); continue; }
			if (link) {
				const r = await ledger("todo:reopen", { item: t!.uid, link, reason: `its main has work left on it: ${after}`, at: new Date(now).toISOString() });
				if (!r?.ok || r.status === "completed") { not.push(`#${id} does not open again: ${r?.refusal ?? "the todo list here cannot do it"}`); continue; }
			}
			const key = t!.uid ?? `#${id}`;
			said[key] = { until: Math.min(until, now + KEEP_MAX), after }; names.set(key, id);
		}
		if (names.size) {
			mark({ keep: said });
			const keeps = seams.history(now).keeps;
			for (const [key, id] of names) { const k = keeps.get(key); kept.push(`#${id} until ${clock(k?.until ?? said[key]!.until)} (after ${k?.after ?? said[key]!.after})`); }
		}
		const wanted = new Set(back.filter((id) => { const no = Number.isSafeInteger(id) ? absent(id) : "back takes todo numbers"; if (no) not.push(no); return !no; })), seen = new Set<number>(), go = wanted.size ? await seams.judged(cwd) : undefined;
		for (const id of wanted) {
			if (seen.has(id)) continue;
			const t = of(id)!, text = await why(t, `given back by its main: ${(typeof p.why === "string" && p.why.replace(/\s+/g, " ").trim()) || "it will not do it now"}`.slice(0, 150)), { all, no } = go!(t.uid ?? `#${id}`, (x) => wanted.has(x.id)) ?? { all: [], no: "it is not on the list any more" };
			for (const x of [t, ...all]) seen.add(x.id);
			const live = all.filter((x) => x.closed === undefined), tag = live.filter((x) => wanted.has(x.id)).map((x) => `#${x.id}`).join(", ") || `#${id}`;
			if (no) { not.push(`${tag}: ${no}`); continue; }
			const r = d.pool ? await d.pool.giveBack(cwd, all.map((x) => x.key), text).catch((e: unknown) => ({ refusal: reasonOf(e) })) : { refusal: "the pool is off" };
			if ("refusal" in r) not.push(`${tag}: ${r.refusal.replace(/^sb: /, "")}`);
			else given.push(...live.map((x) => `#${x.id}${r.items[x.key] ? ` as ${r.items[x.key]!.id}` : " (it is posted at the end of this turn)"}`));
		}
		seams.again();
		return { text: [...(kept.length ? [`Kept, queued: ${kept.join(", ")}. sb asks again after that; starting it is the better answer.`] : []), ...(given.length ? [`Given back to the pool: ${given.join(", ")}. They are off your list.`] : []), ...(not.length ? [`Not done: ${not.join("; ")}.`] : [])].join("\n"), details: { kept: [...names.values()], back: given.length, not: not.length } };
	}
	return { able, reader, owed, act, answer };
}
