import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { asBoss } from "./autoscope.ts";
import { drawSheet, type Mark, type Marks, type SheetMemory, sheetTitle, type Snapshot, wordsOf } from "./autosheet.ts";
import { clock } from "./autostate.ts";
import type { Held, Here } from "./heremark.ts";
import type { Ask } from "./host.ts";
import { every } from "./lanface.ts";
import { localeOf } from "./locale.ts";
import { ANSWERS_MAX } from "./server/autoanswer.ts";
import { secretShaped } from "./server/waitcard.ts";
import { readRound, type Round } from "./server/autoround.ts";
import { listen, say } from "./sheetwords.ts";
import type { Kit } from "./state.ts";
import { read } from "./waitcmd.ts";
import { where } from "./where.ts";
import { questionStatus } from "./waitquestion.ts";

// Both doors share one session's marks. The tool can open the sheet only in the collecting main; other mains and explicit W ids keep their ordinary wait-card flow.
interface Deps { ask?: Ask; here: Here; remote(): boolean; attended(): boolean }
interface Result { id: string; status: number; reason?: string; outcome?: string }
/** What became of a sheet: the ids whose answer the server took, and why it refused the others he sent. */
export interface Shown { message: string; sent: ReadonlySet<string>; failed: ReadonlyMap<string, string> }
const STATUS = "sb-auto-round";
// pi rebuilds the extension on /reload, but keeps the process. Never put unsubmitted words in a file or transcript.
const KEPT = Symbol.for("pi-straw-boss.auto-sheet");
interface Reload { dir: string; session: string; memory: SheetMemory }
const processState = globalThis as Record<symbol, Reload | undefined>;
export function createAutoCollect({ pi, cfg, s, guiDir, me, tell }: Kit, d: Deps) {
	const memory: SheetMemory = { marks: new Map(), drafts: new Map() }, { marks, drafts } = memory, timer = cfg.face?.every ?? every, lang = () => localeOf(cfg.env, guiDir);
	const identity = () => ({ session: me(), name: pi.getSessionName() || s.ownName || me().slice(0, 8), remote: Boolean(s.remoteOrigin || d.remote()), subagent: Boolean(cfg.env.PI_SUBAGENT_ID) });
	const stopped = () => s.autoOn() ? "Auto mode is on. /boss auto off" : identity().remote || identity().subagent || s.isTower || !d.attended() ? "Only the boss at a local, attended terminal can do this." : undefined;
	const ask = (request: Record<string, unknown>, start: "never" | "boss" = "never") => {
		if (!d.ask) throw new Error("The sb server is not available in this session.");
		return d.ask(request, { start });
	};
	const collecting = (r?: Round) => r?.state === "collecting" && r.collector.session === me();
	const get = async (start: "never" | "boss" = "never") => {
		const reply = await ask({ cmd: "auto-round" }, start);
		if (!reply.ok || !Array.isArray(reply.cards)) throw new Error(String(reply.error ?? "No round data from the sb server."));
		return { cards: reply.cards, round: reply.round as Round | undefined, asked: Number(reply.asked ?? 0), reported: Number(reply.reported ?? 0) };
	};
	const waits = () => read({ ask: req => ask(req), own: undefined }, undefined, { ask: true });
	const snapshot = async (): Promise<Snapshot> => ({ ...await get(), waits: await waits() });
	let stopStatus: (() => void) | undefined, checking = false, active: AbortController | undefined;
	// While this session is on screen `say` shows at once; after its shutdown the next session does (sheetwords.ts).
	let shutdown = false, deafen = () => {}, sending: { cards: number; done: Promise<void> } | undefined;
	const show = (text: string) => tell(text, "warning"); // pi overwrites an info notice with the next one
	const showWords = (line: string, text: string) => (shutdown ? say : show)(`${line}\n${text}`);
	const showDraft = (name: string, text: string) => showWords(lang() === "zh-TW" ? `${name}：你寫的內容沒有保留，請複製：` : `${name}: your words were not kept. Copy them here:`, text);
	const kept = () => {
		const zh = lang() === "zh-TW";
		return [memory.draft || drafts.size ? zh ? "草稿已保留，重開同一張卡可繼續。" : "Draft kept. Reopen the same card to continue." : "",
			zh ? `保留 ${marks.size} 張勾選，/boss auto ask 可繼續。` : `${marks.size} marks kept. Resume with /boss auto ask.`].filter(Boolean).join("\n");
	};
	const hide = () => s.ui?.setStatus(STATUS, undefined);
	const clear = () => { stopStatus?.(); stopStatus = undefined; hide(); };
	let following = false;
	const watching = () => !!stopStatus;
	async function status() {
		if (checking || !stopStatus || active) return;
		checking = true;
		try {
			if (s.autoOn()) return clear();
			if (stopped()) return hide();
			// A successor starts before the server records the rotation. Only the collector polls the socket.
			if (!following) {
				const local = readRound(guiDir);
				if (local?.state !== "collecting") return clear();
				if (!collecting(local)) return;
			}
			const current = await get();
			if (current.round?.state !== "collecting") return clear();
			following = collecting(current.round);
			if (!following || stopped()) return hide();
			const list = await waits();
			if (watching() && !active && !stopped()) s.ui?.setStatus(STATUS, sheetTitle({ ...current, waits: list }, lang() === "zh-TW", true));
		} catch { if (watching() && !active && !stopped()) s.ui?.setStatus(STATUS, "sb: ? · /boss auto ask"); } finally { checking = false; }
	}
	const watch = (owner = true) => { following = owner; stopStatus ??= timer(() => void status(), 2000); void status(); };
	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		shutdown = false; deafen = listen(show);
		const saved = processState[KEPT];
		if (saved?.dir === guiDir && saved.session === ctx.sessionManager.getSessionId()) {
			delete processState[KEPT];
			for (const [key, mark] of saved.memory.marks) marks.set(key, mark);
			memory.draft = saved.memory.draft;
			for (const [id, draft] of saved.memory.drafts ?? []) drafts.set(id, draft);
		}
		const local = readRound(guiDir);
		if (local?.state === "collecting") watch(collecting(local));
	});
	pi.on("session_shutdown", async (event, ctx) => {
		const zh = lang() === "zh-TW";
		shutdown = true; deafen();
		active?.abort(); clear();
		if (sending) {
			// The reply takes milliseconds. Past two seconds the result follows on its own, to the session then on screen.
			const { cards, done } = sending, late = Promise.withResolvers<void>(), stop = timer(late.resolve, 2000);
			await Promise.race([done, late.promise]); stop();
			if (sending) say(zh ? `${cards} 張正在送出，還不知道結果。用 /boss auto ask 核對。` : `Sending ${cards}, result not known yet. Check with /boss auto ask.`);
		}
		if (event.reason === "reload" && (marks.size || memory.draft || drafts.size)) {
			processState[KEPT] = { dir: guiDir, session: ctx.sessionManager.getSessionId(), memory: { marks: new Map(marks), draft: memory.draft, drafts: new Map(drafts) } };
			say(kept());
		} else {
			const words = new Map([...marks].map(([key, m]) => [key, { name: m.name, text: wordsOf(m) }])); // by key: two workspaces of one name may each have a W1
			for (const draft of [memory.draft, ...drafts.values()]) if (draft && words.get(draft.key)?.text !== draft.text) showDraft(draft.name, draft.text);
			for (const { name, text } of words.values()) if (text) showDraft(name, text);
			if (marks.size) say(zh ? `${marks.size} 張勾選未保留。` : `${marks.size} marks not kept.`);
		}
		marks.clear(); drafts.clear(); memory.draft = undefined;
	});

	async function alert(ctx: ExtensionContext, words: string) {
		if (!ctx.hasUI || ctx.mode !== "tui") return tell("/boss auto alert needs a terminal.", "warning");
		const no = stopped(); if (no) return tell(no, "warning");
		const reply = await ask({ cmd: "auto-alert", ...identity(), words }, "boss");
		if (!reply.ok || !reply.round) return tell(String(reply.error ?? "No round from the sb server."), "error");
		const r = reply.round as Round, latest = r.words.at(-1)!.text, names = (reply.telling as string[]).join(", "), cli = String(reply.cli);
		tell(lang() === "zh-TW" ? `今晚的問題由這裡收集。${names ? `正在通知：${names}` : "沒有新通知"}。隨時用 /boss auto ask 回答。` : `Collecting here. ${names ? `Notifying: ${names}` : "No new notices"}. Answer any time: /boss auto ask.`);
		watch();
		pi.sendMessage({ customType: "straw-auto", display: false, content: [
			`You collect tonight's plans and questions. This is not auto mode and grants nothing. The boss's words: 「${latest}」.`,
			`The server contacts the mains and wakes you once. Do not poll, wait for them, paraphrase or relay answers. When woken, call boss_wait_ask with no ids for the open cards.`,
			`${reply.amended ? `The previous target (${r.until ? clock(r.until) : "unset"}) was NOT changed by the alert. Check his latest words again. ` : ""}If he named a time, set it now with \`${cli} auto until HH:MM\`. Otherwise propose the latest plan time when known. Do not start auto mode yourself.`,
		].join("\n") }, { triggerTurn: true, deliverAs: "steer" });
	}

	/** `held`: the pane's mark, which knows whether a paired device typed into this sheet. */
	async function send(batch: Marks, signal: AbortSignal, zh: boolean, held?: Held) {
		const entries = [...batch], failures: string[] = [], left = new Set(batch.keys()), done = new Set<string>(), failed = new Map<string, string>();
		const needs = entries.flatMap(([id, m]) => "press" in m.answer || "wait" in m.answer ? [] : [{ id, digest: m.digest, answerId: m.answerId, ...m.answer }]);
		const accepted = (id: string) => {
			marks.delete(id); left.delete(id); done.add(id);
			// Only a receipt closes the card. Its unused words can no longer be resumed.
			for (const [key, draft] of drafts) if (draft.key === id) {
				showDraft(draft.name, draft.text); drafts.delete(key);
			}
		};
		/** A wait card's own words did not answer it: he has them to copy, whatever becomes of the mark. */
		const giveBack = (m: Mark) => { if ("wait" in m.answer) showWords(zh ? `${m.name}：沒有標為回覆，你寫的內容請複製：` : `${m.name}: not marked answered. Copy your words here:`, wordsOf(m)); };
		const refused = (id: string, why: string) => {
			const m = batch.get(id)!;
			failures.push(`${m.name}: ${why}`); left.delete(id); failed.set(id, why);
			giveBack(m);
		};
		const check = () => { const no = stopped(); if (signal.aborted || no) throw new Error(no ?? (zh ? "已中止，沒有送出" : "Stopped, not sent")); };
		let sent = 0;
		try {
			for (let i = 0; i < needs.length; i += ANSWERS_MAX) {
				check();
				const answers = needs.slice(i, i + ANSWERS_MAX), r = await ask({ cmd: "auto-answer", ...identity(), answers });
				const results = new Map(((r.results ?? []) as Result[]).map(x => [x.id, x]));
				for (const { id } of answers) {
					const result = results.get(id);
					if (r.ok && result?.status === 200) { accepted(id); sent++; }
					else refused(id, result?.reason ?? result?.outcome ?? r.error ?? "No receipt");
				}
			}
			for (const [key, m] of entries) {
				if ("wait" in m.answer && m.answer.wait) {
					check();
					// `/boss wait`'s reply (waitcmd.ts), bound to the card he saw; no `asker`, as for a press below.
					const { workspace, id, head } = m.answer.wait;
					// The server refuses this too, but one older than this sheet would queue it.
					if (secretShaped(wordsOf(m))) { refused(key, zh ? "內容看起來像密鑰，沒有送出。請拿掉後重寫。" : "Your words look like a secret or a key, so they were not sent. Write them again without it."); continue; }
					const r = await ask({ ...(head ? { cmd: "head-event" } : { cmd: "tower-event", workspace, present: true }), text: wordsOf(m), answers: id, sheetDigest: m.digest, session: me(), pane: where(cfg.env).sbPane, pid: process.pid });
					if (r.ok && r.answered === id) { accepted(key); sent++; }
					else if (r.unconfirmed === true) {
						// It may have arrived: sending the mark again could post his words twice.
						failures.push(`${m.name}: ${zh ? "沒有收到回條，不確定有沒有送到" : "No receipt, so it may or may not have arrived"} (${String(r.error)})`); left.delete(key); failed.set(key, String(r.error));
						showWords(zh ? `${m.name}：不確定有沒有送到，先用 /boss wait 核對。你寫的內容：` : `${m.name}: it may have arrived. Check with /boss wait first. Your words:`, wordsOf(m)); marks.delete(key);
					}
					else if (!r.ok) refused(key, String(r.error ?? "No receipt"));
					else {
						// The tower has the words already: sending the mark again would post them twice.
						refused(key, zh ? "話已交給塔台，但沒有標為回覆，卡片仍開著" : "The tower has your words, but the wait was not marked answered; the card stays open");
						marks.delete(key);
					}
					continue;
				}
				if (!("press" in m.answer)) continue;
				check();
				// The first step of a secret card says he is at the computer, so a sheet his phone typed into does not take it, as the page does not from a paired device (control.ts).
				if (m.answer.press.act === "secret" && await held?.typed()) {
					refused(key, zh ? "這張要在電腦前輸入機密，但手機操作過這份清單。請在電腦重新打開清單再送出。" : "This secret is entered at the computer, and a paired device typed into this sheet. Open the sheet again at the computer and send it there.");
					continue;
				}
				// No `asker`: even if the collector raised this wait, its owner needs the actual notice, not the sheet's counts.
				const r = await ask({ cmd: "tower-memory", via: "ask", workspace: m.answer.workspace, json: { ...m.answer.press, sheetDigest: m.digest } });
				if (r.ok && r.status === 200) { accepted(key); sent++; }
				else refused(key, (r.body as { reason?: string } | undefined)?.reason ?? r.error ?? "No receipt");
			}
		} catch (e) {
			// What went before still counts: name the rest in one line.
			const why = e instanceof Error ? e.message : String(e);
			if (left.size) failures.push(`${[...left].map(id => batch.get(id)!.name).join(", ")}: ${why}`);
			for (const id of left) { failed.set(id, why); giveBack(batch.get(id)!); }
		}
		return { text: [zh ? `已送出 ${sent} 張。` : `Sent ${sent}.`, ...failures].join("\n"), sent: done, failed };
	}

	/** Draws the sheet and sends what he marked. `only`: these need cards and nothing else, for a tool of any main (`needs`). */
	async function run(ctx: ExtensionContext, tool: boolean, signal?: AbortSignal, only?: ReadonlySet<string>): Promise<Shown | undefined> {
		const zh = lang() === "zh-TW", no = stopped();
		if (no) throw new Error(no);
		if (tool && !d.ask) return;
		const asked = cfg.now();
		const current = await get(tool ? "never" : "boss").catch(e => {
			if (!tool || only || collecting(readRound(guiDir))) throw new Error(`${String(e)} · ${marks.size} marks kept. /boss auto ask`);
			return undefined;
		});
		if (!current || (tool && !only && !collecting(current.round))) return;
		const view = (s: Snapshot): Snapshot => only ? { ...s, cards: s.cards.filter(c => only.has(c.id)), waits: { ...s.waits, rows: [] } } : s;
		if (!ctx.hasUI || ctx.mode !== "tui" || !ctx.ui.custom) throw new Error("/boss auto ask needs a local terminal.");
		if (active) throw new Error("The sheet is open already.");
		const ac = active = new AbortController(), abort = () => ac.abort();
		signal?.addEventListener("abort", abort, { once: true }); if (signal?.aborted) abort();
		let message: string, batch = false, sent: Shown["sent"] = new Set(), failed: Shown["failed"] = new Map();
		const over = Promise.withResolvers<void>();
		try {
			const first = view({ ...current, waits: await waits() });
			if (first.waits.auto || first.round?.state === "night" || stopped() || ac.signal.aborted) throw new Error(stopped() ?? "Sheet stopped");
			if (collecting(first.round)) watch();
			message = await asBoss(() => d.here(async (held) => {
				const out = await drawSheet({ typed: async () => await held?.typed() ?? false, showDraft, blocked: (active, label) => questionStatus(pi, active, label), tool: tool || cfg.now() - asked > 1000, ui: ctx.ui, lang: lang(), memory, first, signal: ac.signal, stopped, now: cfg.now, every: timer, refresh: async () => view(await snapshot()), only });
				if (out.batch) { batch = true; sending = { cards: out.batch.size, done: over.promise }; }
				const done = out.batch && await send(out.batch, ac.signal, zh, held), result = done ? done.text : out.reason;
				if (done) ({ sent, failed } = done);
				return [...out.changed, result, ...(!shutdown && (!out.batch || marks.size || drafts.size) ? [kept()] : [])].join("\n");
			}, "sheet")); // his paired phone's keys work it too: a key marks, and only the confirmation sends
		} catch (e) { message = `${String(e)}\n${kept()}`; } finally { signal?.removeEventListener("abort", abort); active = undefined; void status(); }
		if (!shutdown) tell(message); else if (batch) say(message);
		sending = undefined; over.resolve();
		return { message, sent, failed };
	}
	const open = async (ctx: ExtensionContext, tool = false, signal?: AbortSignal) => (await run(ctx, tool, signal))?.message;
	return {
		alert, open,
		/** The open need cards, for a tool of this session (waitask.ts), where the boss may answer them. */
		async cards() {
			const no = stopped(); if (no) throw new Error(no);
			return (await get()).cards.filter(c => c.state === "open" && c.kind === "need");
		},
		/** Ends an open need card with words he said somewhere else (`boss_wait_ask` with quote and where). Nothing is drawn, so neither auto mode nor a missing screen is in the way; the server judges whose card and whose words (server/needsettle.ts). */
		settle: (q: string, said: { quote: string; where: string }, command = false) => ask({ cmd: "auto-settle", ...identity(), q, ...said, ...(command ? { command } : {}) }),
		/** The sheet with these cards alone. */
		needs: async (ctx: ExtensionContext, ids: readonly string[], signal?: AbortSignal) => (await run(ctx, true, signal, new Set(ids)))!,
	};
}
export type AutoCollect = ReturnType<typeof createAutoCollect>;
