import { parseLinks } from "./pool/links.ts";
import type { Kit } from "./state.ts";
import { untilOf } from "./todo/deadline.ts";
import { snapshotOfBranch } from "./todo.ts";
import { askPhases } from "./todocontract.ts";

// Todos a main only has to settle: finished ones nobody closed, and waits in plain words that nothing clears. The idle nudge skips waiting todos and stays silent beside a monitor or a loop,
// so such a list grew unseen (boss 2026-12-27). Each todo is named once and a main is woken at most once a day, since a wake rereads the whole conversation.

const HOUR = 3600_000, OLD_MS = 12 * HOUR, QUIET_MS = 24 * HOUR;
type Row = { uid: string; name: string; wait?: string; until?: number };

function openRows(snapshot: unknown): Row[] {
	const tasks = (snapshot as { tasks?: unknown } | undefined)?.tasks;
	return (Array.isArray(tasks) ? tasks : []).flatMap((t) => {
		if (!t || (t.status !== "pending" && t.status !== "in_progress") || typeof t.uid !== "string") return [];
		const on = t.metadata?.waitsOn;
		return [{ uid: t.uid, name: `#${t.id} "${String(t.subject).slice(0, 60)}"`, until: untilOf(t.metadata?.until), ...(typeof on === "string" && on.trim() && { wait: on.trim() }) }];
	});
}
/** A wait in plain words: a link clears itself (the ledger knows `monitor:` and `loop:` too), and a date still ahead holds the wait. */
function unclear({ wait, until = 0 }: Row, now: number): boolean {
	if (!wait || until > now || /^(monitor|loop):\S+$/.test(wait)) return false;
	const links = parseLinks(wait);
	return links === undefined || links === "invalid";
}

export function tidy({ pi, cfg, s, me }: Kit) {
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
			const done = rows.filter((r) => phases[r.uid]?.phase === "shown" && phases[r.uid]!.completable && !named.has(r.uid));
			const old = rows.filter((r) => {
				if (!unclear(r, now) || done.includes(r)) return false;
				if (!since.has(key(r))) since.set(key(r), now);
				return !named.has(key(r)) && (r.until !== undefined || now - since.get(key(r))! >= OLD_MS);
			});
			if (!done.length && !old.length) return false;
			keys = [...done.map((r) => r.uid), ...old.map(key)];
			text = ["sb: your todo list has entries to settle, once, while you wait.",
				done.length && `Every check passed, still open: ${done.map((r) => r.name).join(", ")}. Complete them.`,
				old.length && `Waits in plain words, unchanged for 12 hours or past their date: ${old.map((r) => r.name).join(", ")}. Look up whether each has happened: go on with it, correct the wait, or use a link that clears itself.`,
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
