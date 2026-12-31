import { homedir } from "node:os";
import { join } from "node:path";
import { panes } from "./herdr.ts";
import type { Ask } from "./host.ts";
import { subagents } from "./netdata.ts";
import { loopWaits } from './parkloops.ts';
import { armedLoop } from "./armedloop.ts";
import type { Kit } from "./state.ts";

// What still runs for this session, the one probe the idle nudge, the standing main's wake (docs/specs/2026-11-26-standing-prompt.md), boss_wrap, and the close of an old main that handed over (rotclose.ts) ask:
// a dialog or monitor, a loop, a boss_watch watch, a subagent, and a pane Herdr shows blocked. Each answer is the list of reasons; none means nothing runs.

export interface ProbeDeps {
	/** What a stop would lose that an abort does not end (bridge.ts): an open dialog, a running monitor. */
	blockers(transferring?: boolean): string | undefined;
	ask?: Ask;
	/** pi-loop-monitor's folder (`~/.pi/loops`). */
	loopsDir?: string;
}

export function createProbe({ cfg, s, me }: Pick<Kit, "cfg" | "s" | "me">, d: ProbeDeps) {
	/** The async reads, done first: the sb server's watch list and Herdr's panes (rotate review round 2, F002). */
	const gather = async () => {
		const watches = await d.ask?.({ cmd: "watch-list", session: me() }, { start: "never" }).catch(() => undefined);
		const all = await panes(cfg.run).catch(() => undefined);
		return { watches, all };
	};
	/** The verdict on gathered facts, with the sync blockers (a dialog or monitor, a loop) read now, after every await. `pane`: a pane Herdr shows blocked counts; `sure`: a watch list that does not answer counts too (T4 review F002), and so does a pane list that fails or lacks this pane. */
	const verdict = ({ watches, all }: Awaited<ReturnType<typeof gather>>, pane: boolean, sure: boolean, transferring = false, verified?: ReadonlySet<string>, loops = !transferring): string[] => {
		const out: string[] = [];
		const b = d.blockers(transferring);
		if (b) out.push(b);
		if (loops && armedLoop(d.loopsDir ?? join(homedir(), ".pi", "loops"), me(), cfg.now())) out.push("a loop is active");
		if (watches?.ok && Array.isArray(watches.watches) && watches.watches.length) out.push(`${watches.watches.length} boss_watch watch${watches.watches.length > 1 ? "es run" : " runs"} (boss_watch stop ends one)`);
		else if (sure && !(watches?.ok && Array.isArray(watches.watches))) out.push("the watch list does not answer");
		const mine = all?.find((p) => p.pane_id === s.at?.paneId);
		if (sure && !mine) out.push("Herdr's pane list did not answer or lacks this pane"); // its subagents are unknown (RV6-F001)
		const kids = all ? subagents(mine, all, cfg.now(), Infinity).filter((r) => !r.ended && !(r.id && verified?.has(r.id))).length : 0;
		if (kids) out.push(`${kids} subagent${kids > 1 ? "s are" : " is"} running`);
		if (pane && mine?.agent_status === "blocked") out.push("this pane waits on a dialog");
		return out;
	};
	const why = async (pane: boolean, sure: boolean) => verdict(await gather(), pane, sure);
	return {
		/** The idle nudge: a read that fails counts as nothing there. */
		nudge: async (parking = false) => {
			const facts = await gather();
			return verdict(facts, true, false, false, undefined, !parking || !!loopWaits(d.loopsDir, me(), cfg.now()).stays);
		},
		/** The standing main's wake and the old main's close: a read that fails counts as running. */
		strict: async (transferred = false) => verdict(await gather(), true, true, transferred),
		/** A model switch can leave named background work on the old main. Its close still uses strict. */
		async switching(transfers: boolean) {
			const facts = await gather(), w = facts.watches;
			const keys = w?.ok && Array.isArray(w.watches) ? w.watches.map(x => String(x.key ?? x.id)) : [];
			if (keys.length) facts.watches = { ...w!, watches: [] };
			const busy = verdict(facts, true, true, true);
			const monitor = !transfers && !!d.blockers(false) && !d.blockers(true);
			const loop = !transfers && armedLoop(d.loopsDir ?? join(homedir(), '.pi', 'loops'), me(), cfg.now());
			return { busy, keys, monitor, loop };
		},
		/** boss_wrap's checks: its own dialog is the pane's, so a blocked pane does not count. */
		wrap: () => why(false, false),
		/** strict in two halves, for a caller that must act with no await after its verdict (boss_rotate): `gather` awaits, `verdict` does not. */
		gather,
		verdict: (facts: Awaited<ReturnType<typeof gather>>, transferring = false, verified?: ReadonlySet<string>) => verdict(facts, true, true, transferring, verified),
		/** The same for a main that pauses: its loops are judged apart, since a time loop outlives the pause (parkloops.ts). */
		parking: (facts: Awaited<ReturnType<typeof gather>>) => verdict(facts, true, true, false, undefined, false),
	};
}
export type Probe = ReturnType<typeof createProbe>;
