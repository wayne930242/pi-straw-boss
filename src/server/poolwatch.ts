import { releasesOnClose } from "../pool/dispatch.ts";
import { readFileSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { DeviceCap, MainCap, MainFacts } from "../capacity.ts";
import { closeoutOf } from "../closeout.ts";
import { heldHere } from "../hold.ts";
import { lineageHead, posterLineages } from "../pool/lineage.ts";
import { sweepMoves } from "../pool/post.ts";
import { type Away, claimable, closedText, droppedText, takenBackText, urgentProven, heldText, type HolderFacts, isJobClaim, isScript, type Item, leaseVerdict, nextDue, offerKey, offerRound, offerText, pickOffer, type PoolMain, unplaceableText, WAITS_EVERY_MS, waitsText, waitsWhy } from "../pool/rule.ts";
import { mayOfferReceived, type ReceivedCheck } from "../pool/target.ts";
import { claimFile, finishItem, lockWait, poolEnabled, poolKey, poolLinks, purgeItems, readItems, readPools, returnItem, returnUnheld, updateItem } from "../pool/store.ts";
import { migratePools } from "../pool/migrate.ts";
import { VERSION } from "./version.ts";
import { readRecords } from "../roles.ts";
import { idOfFile } from "../stragglerscan.ts";
import { readTopic, type Topic, taskTargets, topicCovers, topicsDir } from "../topic.ts";
import { poolSent } from './poolsent.ts';
import { createWaitWatch, type WaitDeps } from './waitwatch.ts';
import { revertDue, reverted } from "../link/pool.ts";
import { dispatchLook, type LookHost } from "./dispatch.ts";
import { endedElsewhere } from "../pool/bound.ts";

// The server's look at the pools (docs/specs/2026-12-02-todo-pool.md §4), once a minute with the capacity watch (capwatch.ts): the lease of each claim from its holder's state (no heartbeat), one offer of an item to
// each idle main whose topic covers the item's own targets, one main at a time, and a `pool_waits` notice to the project's tower for an item with no target (at once) or that no covering main took; an item that tower
// marked unplaceable goes to the head tower once. The first look also posts the moves to `pool` no session posted (§3).
type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const MIN = 60_000, HOUR = 60 * MIN;
const isDir = (p: string) => { try { return statSync(p).isDirectory(); } catch { return false; } };
export interface PoolWatchDeps extends WaitDeps {
	stateDir: string; now(): number; log(event: string, facts: Record<string, string | number | boolean>): void;
	/** One message from the server to a live session. */ tell(session: string, text: string): Promise<boolean>;
	/** A notice to the tower of `workspace` (the head tower when it has none). */ tellTower(workspace: string | undefined, text: string, key: string): Promise<boolean>;
	/** A notice to the head tower. */ tellHead(text: string, key: string): Promise<boolean>;
	/** The sessions alive now (the broker's list). */ live(): ReadonlySet<string>;
	/** A session's folder when it has no topic (the project it is in). */ cwdOf?(session: string): string | undefined;
	/** pi-todo-ledger's move folder, swept at the first look. */ ledgerMoves?: string;
	budget?(): number | undefined; checkReceived?: ReceivedCheck;
	/** Tower dispatch (docs/specs/2026-12-11-tower-dispatch.md §7): a noWake line to a requester (default `tell`), a tower identity's workspace, a session's name, the requester tower's expect, and the logbook. */
	note?(session: string, text: string): Promise<boolean>; offer?(session: string, text: string, item: string): Promise<boolean>; towerWorkspace?(identity: string): string | undefined; nameOf?(session: string): string | undefined; expect?(requesterTower: string, main: string): void; book?: LookHost["book"];
	/** Phase C (§7): the push of `auto` items nobody here took in 5 minutes to a teammate box with room (place.ts `autoLook`). */ auto?(): Promise<number>;
	/** The take-back `cancel` of a push to its device (B2); false when no link holder runs here. */ cancelPush?(away: Away, item: string): Promise<boolean>;
}

/** The newest copy of claim `n` of item `id` in a session file: the task of the latest `todo/v1` entry that carries it (read back from the end). */
export function latestCopy(file: string | undefined, id: string, n: number): Json | undefined {
	if (!file) return undefined;
	let text: string;
	try { text = readFileSync(file, "utf8"); } catch { return undefined; }
	const lines = text.split("\n");
	for (let i = lines.length - 1; i >= 0; i--) {
		if (!lines[i]!.includes("todo/v1") || !lines[i]!.includes(id)) continue;
		try {
			const e = JSON.parse(lines[i]!), tasks = e?.customType === "todo/v1" && Array.isArray(e.data?.tasks) ? (e.data.tasks as unknown[]) : [];
			const t = tasks.find((x) => isObject(x) && isObject(x.metadata) && isObject(x.metadata.pool) && x.metadata.pool.item === id && x.metadata.pool.claim === n);
			if (isObject(t)) return t;
		} catch { /* a torn line */ }
	}
	return undefined;
}
const pidAlive = (pid: number | undefined) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; } };

export function createPoolWatch(d: PoolWatchDeps) {
	lockWait.ms = 0; // the server's event loop never spins on a busy item: the look skips it until the next minute (review R2-F004)
	const journal = poolSent(d.stateDir), sent = journal.marks, waits = createWaitWatch(d, journal);
	let swept = false, migrated = false, purged = -Infinity;
	const busyLogged = new Set<string>();
	const topicOf = (session: string): Topic | undefined => readTopic(topicsDir(d.stateDir), session);
	/** The item's own targets: its task's `metadata.cwd` and anchor paths; a teammate's push names its project, so that is its target. */
	const ownTargets = (it: Item) => ((t) => (t.length || !it.from ? t : [it.project]))(taskTargets(it.task as Json, it.project));
	/** Whether a main covers `targets`: its topic covers each, or, with no topic, its folder is in each one's project. */
	const coversAll = (session: string, targets: readonly string[]) => {
		const t = topicOf(session);
		if (t) return targets.every((p) => topicCovers(t, p));
		const cwd = d.cwdOf?.(session), at = cwd ? poolKey(cwd).project : undefined;
		return at !== undefined && targets.every((p) => poolKey(p).project === at);
	};
	/** Whether a main is the item's claimant by place (the claim rule): it covers the item's targets, or its project when it has none. */
	const covers = (session: string, it: Item) => coversAll(session, ((x) => (x.length ? x : [it.project]))(ownTargets(it)));
	/** Whether code offers the item to a main: it covers the item's own targets; an item with none is offered to nobody (the project's tower decides). */
	const offers = (session: string, it: Item) => ((x) => x.length > 0 && coversAll(session, x))(ownTargets(it));
	/** The holder's state, read through its lineage head (§4, the lease table), and the journal it wrote. */
	const holderOf = (it: Item, now: number): { facts: HolderFacts; file?: string } => {
		const claim = it.claim!;
		if (isJobClaim(claim.by)) return { facts: { kind: "handed", claim } }; // a link job's: its runner and its job exec end it, whatever its pid looks like from here
		if (isScript(claim.by)) return { facts: { kind: "script", claim, pidAlive: pidAlive(claim.pid) } };
		const head = lineageHead(d.stateDir, claim.by), live = d.live();
		if (live.has(head)) return { facts: { kind: head === claim.by ? "live" : "handed", claim } };
		if (claim.opening !== undefined && now < claim.opening) return { facts: { kind: "handed", claim } }; // its main is still opening (review F007)
		const rec = readRecords(d.stateDir).find((r) => idOfFile(r.record.file) === head)?.record, out = closeoutOf(d.stateDir, head)?.record, file = rec?.file ?? out?.main.file;
		const completed = latestCopy(file, it.id, claim.n)?.status === "completed";
		if (out) return { facts: { kind: "closedout", claim, completed, closeout: { at: out.at, taken: Boolean(out.taken), expired: Boolean(out.expired) } }, ...(file ? { file } : {}) };
		if (rec) return { facts: { kind: "dead", claim, completed, deadSince: claim.deadSince ?? now }, ...(file ? { file } : {}) };
		return { facts: { kind: "closed", claim, completed } };
	};
	async function lease(key: string, it: Item, now: number): Promise<void> {
		const { facts, file } = holderOf(it, now), n = it.claim!.n, verdict = leaseVerdict(facts, now);
		if ((facts.kind === "live" || facts.kind === "handed") && it.claim!.deadSince !== undefined) updateItem(d.stateDir, key, it.id, n, (x) => (({ deadSince: _d, ...c }) => ({ ...x, claim: c }))(x.claim!)); // seen live again: a later death gets its own 30 minutes (review F006)
		if (facts.kind === "dead" && it.claim!.deadSince === undefined) updateItem(d.stateDir, key, it.id, n, (x) => ({ ...x, claim: { ...x.claim!, deadSince: now } }));
		if (verdict === "held") return;
		const copy = latestCopy(file, it.id, n);
		if (verdict === "done") {
			const sha = (Array.isArray(copy?.evidence) ? copy.evidence : []).filter((e: Json) => e?.result === "pass" && typeof e.sha === "string").map((e: Json) => e.sha as string).at(-1);
			finishItem(d.stateDir, key, it.id, { n, now, ...(sha ? { sha } : {}), evidence: copy?.evidence });
			return d.log("pool-done", { item: it.id, by: it.claim!.by.slice(0, 8) });
		}
		if (verdict === "remind") {
			const text = `sb: you claimed pool item ${it.id} «${it.task.subject}» ${Math.floor((now - it.claim!.at) / MIN)} min ago and have not imported it: call todo ${JSON.stringify({ action: "import", path: claimFile(d.stateDir, key, it.id, n), append: true })}, or give it back with pool ${JSON.stringify({ action: "return", item: it.id, why: "not now" })}. It goes back to the pool 30 min after the claim.`;
			if (await d.tell(it.claim!.by, text).catch(() => false)) updateItem(d.stateDir, key, it.id, n, (x) => ({ ...x, claim: { ...x.claim!, reminded: now } }));
			return;
		}
		const why = facts.kind === "live" ? "not imported in 30 min" : facts.kind === "script" ? "its script ended or its lease ran out" : facts.kind === "dead" ? "its holder died and was not revived in 30 min" : facts.kind === "closedout" ? "its holder was closed for good and nobody took its work" : "its holder closed";
		if (!returnItem(d.stateDir, key, it.id, { n, now, why: file && !copy && facts.kind !== "live" && facts.kind !== "script" ? `${why} (copy unreadable)` : why, ...(copy ? { copy } : {}), ...(it.kind === "standing" ? { due: nextDue(it, now, "returned") } : {}), ...(facts.kind === "live" ? { unlessImported: true as const } : {}), ...(facts.kind === "closed" && releasesOnClose(it) ? { release: true as const } : {}) })) return;
		d.log("pool-returned", { item: it.id, why });
	}
	/** Whether the holder's latest copy of its claim is completed (the lease's read): that holder closed the ticket itself (§13.3). */
	const copyDone = (it: Item) => ((head) => latestCopy(readRecords(d.stateDir).find((r) => idOfFile(r.record.file) === head)?.record.file ?? closeoutOf(d.stateDir, head)?.record.main.file, it.id, it.claim!.n)?.status === "completed")(lineageHead(d.stateDir, it.claim!.by));
	/**
	 * A record someone else ended while a session held it or a device had it (B2; docs/specs/2026-12-11-work-store.md §13.3): the notice once, marked first under the record's lock, then the sidecar claim and
	 * push go. A drop takes the push back with its cancel; a ticket closed `done` at the source keeps it as `awayEnded` with no cancel (Q3), and a holder whose copy is completed is not told.
	 */
	async function ended(key: string, it: Item, now: number): Promise<void> {
		const fresh = it.dropTold === undefined, done = it.state === "done";
		if (fresh && !updateItem(d.stateDir, key, it.id, undefined, (x) => (x.state === it.state && endedElsewhere(x) && x.dropTold === undefined ? { ...x, dropTold: now } : undefined))) return;
		if (fresh && it.claim && !isScript(it.claim.by)) { const head = lineageHead(d.stateDir, it.claim.by); if (d.live().has(head) && !(done && copyDone(it))) await d.tell(head, (done ? closedText : droppedText)(it, it.project)).catch(() => false); }
		const poster = it.posted.by.startsWith("session:") ? it.posted.by.slice(8) : undefined, byPoster = poster !== undefined && it.history.at(-1)?.by === poster; // a poster's own drop needs no notice to it (RV-F001)
		if (fresh && it.away && poster && !byPoster) await d.tell(lineageHead(d.stateDir, poster), (done ? closedText : takenBackText)(it, it.project)).catch(() => false);
		const cancelled = done || !it.away || (await d.cancelPush?.(it.away, it.id).catch(() => false)) === true;
		updateItem(d.stateDir, key, it.id, undefined, (x) => (x.state !== it.state ? undefined : (({ claim: _c, away, dropTold, ...rest }) => ({ ...rest, ...(away && !cancelled ? { away, dropTold } : {}) }))(x)), done && it.away ? { awayEnded: it.away } : undefined);
	}
	const mainOf = (f: MainFacts, caps: ReadonlyMap<string, MainCap>, dev: DeviceCap | undefined, now: number, held: boolean): PoolMain => {
		const c = caps.get(f.session), budget = d.budget?.();
		return {
			session: f.session, name: f.name, kind: f.duty ?? "coordinator", tabMain: f.role === "main", paused: Boolean(c?.pause), held, paneStatus: f.paneStatus, brokerIdle: f.state === "idle",
			doing: c?.doing.length ?? 0, ready: (c?.ready ?? []).filter((j) => j.until === undefined || j.until <= now).length, runs: f.workers.length + (f.background ? 1 : 0) + (f.commanding ? 1 : 0),
			covers: (it) => covers(f.session, it), offers: (it) => offers(f.session, it), fits: (it) => !(dev?.unattended && budget !== undefined) || dev.points + (it.task.points ?? 1) <= budget, idleSince: f.worked ?? f.fileMtime,
		};
	};
	return {
		kick: waits.kick,
		async tick(facts: readonly MainFacts[], caps: readonly MainCap[], dev?: DeviceCap, items: readonly Item[] = []): Promise<void> {
			await waits.update(caps, items).catch((error: Error) => d.log('wait-error', { text: error.message.slice(0, 200) }));
			const now = d.now();
			if (!poolEnabled(d.stateDir)) return; // pool.enabled: false: no lease, offer, notice or sweep (§8)
			if (!swept && d.ledgerMoves) {
				swept = true;
				// Only a main's moves: one with a topic or a main's role record; a subagent's, or a stranger's, stays (review R2-F007).
				const mainIds = new Set(readRecords(d.stateDir).filter((r) => r.record.role === "main").map((r) => idOfFile(r.record.file)));
				const n = sweepMoves(d.stateDir, d.ledgerMoves, now, (from) => ((t) => (t || mainIds.has(from) ? (t?.repos.find((r) => isAbsolute(r)) ?? d.cwdOf?.(from)) : undefined))(topicOf(from)));
				if (n) d.log("pool-swept", { items: n });
			}
			// The pools move into the work store once (docs/specs/2026-12-11-work-store.md §8); a pool busy now is moved at a later look.
			if (!migrated) try { const done = migratePools(d.stateDir, VERSION, { now }); migrated = readPools(d.stateDir).every((p) => !isDir(join(d.stateDir, "pool", p.key, "items"))); for (const m of done) if (!m.busy) d.log("pool-migrated", { key: m.key, moved: m.moved, skipped: m.skipped, failed: m.failed.length }); else if (!busyLogged.has(m.key)) (busyLogged.add(m.key), d.log("pool-migrate-busy", { key: m.key, text: m.busy })); } catch (error) { d.log("pool-error", { text: (error as Error).message.slice(0, 200) }); }
			if (now - purged >= HOUR) (purged = now, purgeItems(d.stateDir, now)); // the store's sweep, once an hour (§5)
			// A held box offers only its holder's items (§4, Phase C); the others wait for the hold to end.
			const capsBy = new Map(caps.map((c) => [c.session, c])), hold = heldHere(d.stateDir, now), mains = facts.filter((f) => f.role === "main").map((f) => mainOf(f, capsBy, dev, now, false)), red = dev?.unattended === false && dev.pressure === "red"; // an attended device at full load (docs/specs/2026-12-05-load-gate.md §2.1)
			// Dispatched items (M9): their offers, timeouts and returns are the tower's, decided here from the item files and the holder facts, never by the generic offer below.
			await dispatchLook({ stateDir: d.stateDir, now: d.now, live: d.live, note: d.note ?? d.tell, tell: d.tell, tellTower: d.tellTower, log: d.log, ...(d.offer ? { offer: d.offer } : {}), ...(d.towerWorkspace ? { towerWorkspace: d.towerWorkspace } : {}), ...(d.nameOf ? { nameOf: d.nameOf } : {}), ...(d.expect ? { expect: d.expect } : {}), ...(d.book ? { book: d.book } : {}) }).catch((error: Error) => d.log("pool-error", { text: error.message.slice(0, 200) }));
			const offered = new Set<string>(), rounds = new Set<string>();
			for (const { key } of readPools(d.stateDir)) {
				for (const it of readItems(d.stateDir, key)) if (it.state === "claimed" && it.claim) await lease(key, it, now).catch((error: Error) => d.log("pool-error", { item: it.id, text: error.message.slice(0, 200) }));
				for (const it of readItems(d.stateDir, key)) if (revertDue(it, now)) try { updateItem(d.stateDir, key, it.id, undefined, (x) => (revertDue(x, now) ? reverted(x, now) : undefined)); } catch { /* busy: the next look */ } // a push its device did not ack in 10 min (Phase C)
				// The record and its sidecar agree (§6, Order), each repair under the record's lock with no wait: a busy record, a claim in flight among them, is left for the next look.
				for (const it of readItems(d.stateDir, key)) try {
					if (it.state === "open" && it.claim) updateItem(d.stateDir, key, it.id, undefined, (x) => (x.state === "open" && x.claim ? (({ claim: _c, ...rest }) => rest)(x) : undefined)); // a crash between the sidecar and the record
					if (it.state === "claimed" && !it.claim && !it.foreign && it.holder?.kind === "session" && returnUnheld(d.stateDir, key, it.id, now, "its claim record is missing")) d.log("pool-returned", { item: it.id, why: "its claim record is missing" });
				} catch (error) { d.log("pool-error", { item: it.id, text: (error as Error).message.slice(0, 200) }); }
				// An item someone else ended: its holder is told once, then it keeps no claim (review F015); a dropped push is taken back from its device and the poster told (B2), a closed one only told (§13.3).
				for (const it of readItems(d.stateDir, key)) if (endedElsewhere(it)) await ended(key, it, now).catch((error: Error) => d.log("pool-error", { item: it.id, text: error.message.slice(0, 200) }));
				// A standing item held after three returns in a row: its poster and the project's tower are told once (§6).
				for (const it of readItems(d.stateDir, key)) if (it.held && it.held.told === undefined) {
					const near = facts.find((f) => f.role === "main" && covers(f.session, it)), poster = it.posted.by.startsWith("session:") ? it.posted.by.slice(8) : undefined, text = heldText(it, it.project);
					const toPoster = poster ? await d.tell(poster, text).catch(() => false) : false, told = (await d.tellTower(near?.workspace ?? facts.find((f) => f.session === poster)?.workspace, text, `pool_held:${it.id}:${it.held.at}`).catch(() => false)) || toPoster;
					if (told) try { updateItem(d.stateDir, key, it.id, undefined, (x) => (x.held ? { ...x, held: { ...x.held, told: now } } : undefined)); } catch (error) { d.log("pool-error", { item: it.id, text: (error as Error).message.slice(0, 200) }); }
				}
				const items = readItems(d.stateDir, key), links = poolLinks(d.stateDir, key), open = items.filter((it) => !it.source && claimable(it, items, now, it.for?.session, links) && !it.from?.worker && mayOfferReceived(updateItem, d.stateDir, key, it, now, d.checkReceived) && (!hold || it.from?.device === hold.device)); // a worker item is the box's to open (poolbox.ts); a ticket record is taken only at a main's claim, never offered or raised (docs/specs/2026-12-11-work-store.md §13.5, Q2)
				for (const it of items) if (it.state === "open") rounds.add(`${it.id}#${offerRound(it)}:`);
				const offeredNow = new Set<string>();
				for (const { item, main } of pickOffer(open, mains.filter((x) => !offered.has(x.session)), now, sent, links, items, red, posterLineages(d.stateDir, open))) if (await d.tell(main.session, offerText(item, item.project, now)).catch(() => false)) (sent[offerKey(item, main.session)] = now, offered.add(main.session), offeredNow.add(item.id)); // one offer per main per look, over every pool; at an attended device's red only urgent items (docs/specs/2026-12-05-load-gate.md §2.1)
				// No target, or no covering main took it: one notice to the project's tower, once per 2 hours. An item held back for an attended device's red is neither (review RV-F002).
				for (const it of open) {
					if (red && !urgentProven(it)) continue;
					const why = waitsWhy(it, now, sent, { offered: offeredNow.has(it.id), targeted: ownTargets(it).length > 0 }), mark = `waits:${it.id}`;
					if (!why || now - (sent[mark] ?? -Infinity) < WAITS_EVERY_MS) continue;
					const near = facts.find((f) => f.role === "main" && covers(f.session, it));
					if (await d.tellTower(near?.workspace, waitsText(it, it.project, now, why), `pool_waits:${it.id}`).catch(() => false)) sent[mark] = now;
				}
				// A tower of the project could not place it: the head tower is told once.
				for (const it of items) if (it.unplaceable && it.unplaceable.told === undefined && it.unplaceable.round === offerRound(it) && it.state === "open") {
					if (!(await d.tellHead(unplaceableText(it, it.project), `pool_unplaceable:${it.id}:${it.unplaceable.at}`).catch(() => false))) continue;
					try { updateItem(d.stateDir, key, it.id, undefined, (x) => (x.unplaceable && x.unplaceable.told === undefined ? { ...x, unplaceable: { ...x.unplaceable, told: now } } : undefined)); } catch (error) { d.log("pool-error", { item: it.id, text: (error as Error).message.slice(0, 200) }); }
				}
			}
			await d.auto?.().catch((error: Error) => d.log("pool-error", { text: error.message.slice(0, 200) }));
			// An offer is kept while its item is open in that round, so a main is never offered it twice; a `waits:` mark for 4 hours.
			for (const [k, at] of Object.entries(sent)) if (!k.startsWith('wake:') && !(k.startsWith('waits:') ? now - at < 2 * WAITS_EVERY_MS : rounds.has(k.slice(0, k.indexOf(':') + 1)))) delete sent[k];
			try { await journal.save(); } catch (error) { d.log("pool-error", { text: (error as Error).message.slice(0, 200) }); }
		},
	};
}
