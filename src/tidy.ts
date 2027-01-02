import { homedir } from "node:os";
import { join } from "node:path";
import { loopOver } from "./armedloop.ts";
import { parseLinks } from "./pool/links.ts";
import { type Named, nameWorld, wordsNaming } from "./pool/waitnames.ts";
import type { Kit } from "./state.ts";
import { untilOf } from "./todo/deadline.ts";
import { snapshotOfBranch } from "./todo.ts";
import { askPhases } from "./todocontract.ts";

// Todos a main only has to settle: finished ones nobody closed, and waits in plain words that nothing clears. The idle nudge skips waiting todos and stays silent beside a monitor or a loop,
// so such a list grew unseen (boss 2026-12-27). Each todo is named once and a main is woken at most once a day, since a wake rereads the whole conversation.

const HOUR = 3600_000, OLD_MS = 12 * HOUR, QUIET_MS = 24 * HOUR;
type Row = { uid: string; name: string; wait?: string; until?: number; task: { subject?: unknown; metadata?: unknown } };

function openRows(snapshot: unknown): Row[] {
	const tasks = (snapshot as { tasks?: unknown } | undefined)?.tasks;
	return (Array.isArray(tasks) ? tasks : []).flatMap((t) => {
		if (!t || (t.status !== "pending" && t.status !== "in_progress") || typeof t.uid !== "string") return [];
		const on = t.metadata?.waitsOn;
		return [{ uid: t.uid, task: t, name: `#${t.id} "${String(t.subject).slice(0, 60)}"`, until: untilOf(t.metadata?.until), ...(typeof on === "string" && on.trim() && { wait: on.trim() }) }];
	});
}
/** What replaces the words of an old wait: its links, or whom to ask for one. */
const replacement = (named: readonly Named[]) => named.map((n) => n.offers.slice(0, 3).map((o) => (o.id === undefined ? o.link : `${o.link} (#${o.id} "${o.subject!.slice(0, 40)}")`)).join(" or ") || `ask main ${n.said} with call_peer for its todo:<uid>`).join(", ");
/** A wait in plain words: a link clears itself (the ledger knows `monitor:` and `loop:` too), and a date still ahead holds the wait. */
function unclear({ wait, until = 0 }: Row, now: number): boolean {
	if (!wait || until > now || /^(monitor|loop):\S+$/.test(wait)) return false;
	const links = parseLinks(wait);
	return links === undefined || links === "invalid";
}
/** A wait that still stands: a link, or a date ahead. Its todo has more to come than its checks say (a car not landed), and it is not for its main to close. */
const holds = (r: Row, now: number) => (r.until ?? 0) > now || (!!r.wait && !unclear(r, now));

export function tidy({ pi, cfg, s, me, guiDir }: Kit) {
	const named = new Set<string>(), since = new Map<string, number>();
	let next = 0, text: string | undefined, keys: string[] = [];
	return {
		/** Whether there is something to settle; asked again after an hour at the earliest, since the ledger reads git for it. */
		async found(): Promise<boolean> {
			text = undefined;
			const now = cfg.now();
			if (now < next) return false;
			next = now + HOUR;
			const rows = openRows(snapshotOfBranch(s.branch())), key = (r: Row) => `${r.uid} ${r.wait}`;
			const phases = await askPhases(pi.events, me(), rows.map((r) => r.uid)) ?? {};
			const done = rows.filter((r) => phases[r.uid]?.phase === "shown" && phases[r.uid]!.completable && !named.has(r.uid) && !holds(r, now));
			// Words that name work sb can follow have a better wait today, whatever their date says.
			const world = nameWorld(guiDir, me(), now), linked = (await Promise.all(rows.map(async (r) => ({ r, by: done.includes(r) || named.has(`link ${key(r)}`) ? [] : await wordsNaming(r.task, world).catch(() => []) })))).filter((x) => x.by.length);
			const old = rows.filter((r) => {
				if (!unclear(r, now) || done.includes(r) || linked.some((x) => x.r === r)) return false;
				if (!since.has(key(r))) since.set(key(r), now);
				return !named.has(key(r)) && (r.until !== undefined || now - since.get(key(r))! >= OLD_MS);
			});
			const over = rows.filter((r) => !done.includes(r) && !named.has(key(r)) && r.wait && loopOver(join(homedir(), ".pi", "loops"), me(), r.wait, now));
			if (!done.length && !old.length && !linked.length && !over.length) return false;
			keys = [...done.map((r) => r.uid), ...[...old, ...over].map(key), ...linked.flatMap(({ r }) => [key(r), `link ${key(r)}`])];
			text = ["sb: your todo list has entries to settle, once, while you wait.",
				done.length && `Every check passed, still open: ${done.map((r) => r.name).join(", ")}. Complete them.`,
				linked.length && `Waits in words that name work a link follows, so nobody wakes you when it ends: ${linked.slice(0, 10).map(({ r, by }) => `${r.name} → ${replacement(by)}`).join("; ")}${linked.length > 10 ? `; and ${linked.length - 10} more` : ""}. Set waitsOn to the link that fits; a wait that only mentions it ends with "only named: <why>".`,
				old.length && `Waits in plain words, unchanged for 12 hours or past their date: ${old.map((r) => r.name).join(", ")}. Look up whether each has happened: go on with it, correct the wait, or use a link that clears itself.`,
				over.length && `Waits on a loop that is over (expired or deleted), so nothing wakes them: ${over.map((r) => r.name).join(", ")}. Go on with each, or give it a new wait.`,
				"Tell the boss nothing about it. If nothing stays open, wrap up as usual."].filter(Boolean).join(" ");
			next = 0; // until it goes out, the next look may try again
			return true;
		},
		/** The message, as it goes out. */
		take(): string | undefined {
			const out = text;
			if (out) { keys.forEach((k) => named.add(k)); next = cfg.now() + QUIET_MS; text = undefined; }
			return out;
		},
	};
}
