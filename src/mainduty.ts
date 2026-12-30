import { releaseSeat } from "./release.ts";
import { createBoxSeat } from './boxseat.ts';
import { createCommandSeat } from "./commandseat.ts";
import { leadSeat } from "./lead.ts";
import { isCoordinatorDuty, isMainKind, type MainKind } from "./duty.ts";
import { ENTRY, type Kit } from "./state.ts";
import { todosOfBranch } from "./todo.ts";
import { integrationOff } from "./trainswitch.ts";

// A main's kind (docs/specs/2026-11-09-agent-kinds.md §2): one function, `now()`, feeds the prompt, the label, the gate, and the yard. The kind is declared (`boss_duty`) or migrated from the signs of an
// integrator, at most once per session: while `s.duty` is unset only.

/** The two-word name `integrator.md` prescribes: `integ <project>`. */
export const INTEG_NAME = /^integ \S+$/;

export interface MainDuty {
	/** What this main runs as: its declared kind, `coordinator` when none; `integrator` and `releaser` only while the guard and the loaded prompts both have integration on. */
	now(): MainKind;
	/** Whether integration is on for both reads (the train guard's and the prompts'). */
	integrationOn(): boolean;
	/** The preconditions of a change, without the change: what boss_duty asks before it asks the boss. Returns the reason on one line. */
	check(duty: string, reason: string, lead?: boolean): string;
	/** The same preconditions for boss_duty and /boss releaser. `lead`: take (true) or give up (false) the project's lead seat; left out, a standing main keeps what it has. The boss's confirm is the caller's (lead.ts). */
	change(duty: string, reason: string, lead?: boolean): { from: MainKind | undefined; already?: true };
	/** Whether the boss's yes to this session's seat still stands: it held the seat, or a main that handed over passed it on. */
	leadGranted(): boolean;
	/** A handover's commit: the lead's seat goes to the successor. Throws, with the seat still held here, when the pass cannot be written. */
	passLead(to: string): void;
	/** Called once the seat passed on: the old lead's tokens are written again. No kind changed, so `onWrite` stays silent. */
	onPass(cb: () => void): void;
	/** Take or release a project seat when this session becomes or ceases to be main. */
	mainChanged(): void;
	/** Writes a kind entry (all four fields), sets `s.duty`, and returns what it was. */
	write(duty: MainKind, why: string, source?: "boss_duty", lead?: boolean): { from: MainKind | undefined };
	/** The migration (§2): only while `s.duty` is unset and integration is on. Returns the sign that matched, if one did. */
	migrate(name: string | undefined): "name" | "train todos" | undefined;
	/** Called after every write of a kind (a switch or a migration): the rebrief, the publish, and the digest line hang here. */
	onWrite(cb: (change: { from: MainKind | undefined; to: MainKind; why: string; source: "boss_duty" | undefined; lead: boolean }) => void): void;
	/** How the train guard's load-time read is told: `() => Boolean(guard)`. Before it is set the switch is read live. Both reads must have integration on (AK3-F003). */
	trainOn(read: () => boolean): void;
	/** Called by the briefing's owner: how the loaded prompts say integration is off. */
	promptsOff(read: () => boolean | undefined): void;
}

export function createMainDuty(kit: Kit): MainDuty {
	const { pi, s, cfg, guiDir } = kit;
	const listeners: Parameters<MainDuty["onWrite"]>[0][] = [], passed: (() => void)[] = [];
	let off: () => boolean | undefined = () => undefined, guarded: (() => boolean) | undefined;
	const integrationOn = () => (guarded ? guarded() : !integrationOff(cfg.env, guiDir)) && off() !== true;
	const boxes = s.boxes = createBoxSeat(kit, () => passed.forEach(cb => cb()));
	const command = s.command = createCommandSeat(kit, () => passed.forEach(cb => cb()));
	const seat = releaseSeat(kit), leading = leadSeat(kit), trains = () => (todosOfBranch(s.branch()) ?? []).filter((t) => t.sb?.kind === "train");
	const available = (duty: string) => (duty !== "integrator" && duty !== "releaser") || integrationOn();
	const claim = () => (s.saved.lead && s.saved.lead.at === s.saved.dutyAt ? s.saved.lead : undefined); // a kind entry an older sb wrote since has no seat, so it ends the claim
	const giveUp = () => { leading.leave(); s.lead = undefined; };
	const forget = () => { if (s.saved.lead) pi.appendEntry(ENTRY, { lead: (s.saved.lead = null) }); };
	/** The seat is this main's by its own entries now. A record that cannot be written costs the order of the boss's yeses, not the seat. */
	const settle = (at: number) => { try { leading.settle(at); } catch (error) { kit.tell(`Cannot record the lead seat: ${(error as Error).message}`, "warning"); } };
	/** Takes back the seat this session's entries claim: after a restore, a reload, a rotation or a revive, with no new question to the boss. */
	const resume = (duty: MainDuty) => {
		if (duty.now() !== "standing") return giveUp();
		if (s.lead) return;
		if (leading.passed()) return void inherit(duty);
		const mine = claim();
		if (!mine) return;
		try {
			if (leading.project() !== mine.project) return; // the boss's yes was for another project
			if (leading.since(mine.at)) {
				const owner = leading.owner();
				kit.tell(`Cannot restore the lead seat: another main took the lead seat of project ${mine.project} meanwhile${owner ? ` (session ${owner})` : ""}. You stay a standing main without it.`, "warning");
				return forget();
			}
			s.lead = leading.take();
			settle(mine.at);
		} catch (error) {
			kit.tell(`Cannot restore the lead seat: ${(error as Error).message} You stay a standing main without it.`, "warning");
			if (leading.owner()) forget(); // another main leads now: this one asks the boss again
		}
	};
	/** A successor sits down as soon as its predecessor let go. */
	const inherit = (duty: MainDuty) => {
		if (!s.isMain || s.lead || duty.now() !== "standing" || !leading.passed()) return;
		try { duty.write("standing", "lead seat passed on by handover", undefined, true); } catch { /* its next turn looks again */ }
	};
	let successor = false;
	pi.on("session_shutdown", () => void (s.lead = undefined));
	const duty: MainDuty = {
		integrationOn,
		onWrite: (cb) => void listeners.push(cb),
		onPass: (cb) => void passed.push(cb),
		promptsOff: (read) => void (off = read),
		trainOn: (read) => void (guarded = read),
		now: () => s.duty && available(s.duty) ? s.duty : "coordinator",
		mainChanged() {
			command.resume(); boxes.resume();
			if (!s.isMain) return (seat.leave(), giveUp());
			resume(this);
			if (this.now() !== "releaser") return seat.leave();
			try { seat.take(); } catch (error) {
				kit.tell(`Cannot restore release duty: ${(error as Error).message}. Staying coordinator.`, "warning");
				this.write("coordinator", "release seat unavailable on promotion");
			}
		},
		leadGranted: () => { try { const mine = claim(); return leading.passed() || (mine?.project === leading.project() && !leading.since(mine.at)); } catch { return false; } },
		passLead(to) {
			if (!s.lead) return;
			leading.pass(to);
			s.lead = undefined;
			try { forget(); } catch { /* the pass is newer than this claim, which ends it all the same */ }
			for (const cb of passed) cb();
		},
		check(duty, reason, lead) {
			const why = reason.replace(/\s+/g, " ").trim(), role = kit.role();
			if (role === "member") throw new Error("Only a tab's main agent has a kind; call boss_promote first if your work grows");
			if (role === "train") throw new Error("A train's kind is fixed: train");
			if (role !== "main") throw new Error("Only a tab's main agent has a kind");
			if (s.remoteOrigin) throw new Error("A teammate's turn cannot change this main's kind");
			if (s.duty === "worker" || duty === "worker") throw new Error("A worker's kind is fixed: a worker is opened for a teammate's device and ends with its final report");
			if (!isCoordinatorDuty(duty) || !available(duty)) throw new Error(`Integration is off on this computer: no ${duty}`);
			if (!why || why.length > 200) throw new Error("reason is required: one line of 1 to 200 characters");
			if (command.held() && duty !== "standing" && duty !== "coordinator") throw new Error("Hand over or give up the command center first");
			if (lead && duty !== "standing") throw new Error("The lead seat goes with duty standing");
			const open = s.duty === "integrator" && duty !== "integrator" && trains().filter(t => t.status !== "completed").length;
			if (open) throw new Error(`${open} of your trains are forming or departing: depart or return them first`);
			return why;
		},
		change(duty, reason, lead) {
			const why = this.check(duty, reason, lead);
			if (!isCoordinatorDuty(duty)) throw new Error(`No kind ${duty}`); // check() refused it already
			if (s.duty === duty && (lead === undefined || (lead ? s.lead : !s.lead && !s.saved.lead && !leading.passed()))) return { from: duty, already: true };
			return this.write(duty, why, "boss_duty", lead);
		},
		write(duty, why, source, lead) {
			const from = isMainKind(s.duty) ? s.duty : undefined, at = cfg.now();
			if (duty === "releaser" && s.isMain) seat.take();
			const project = lead ? leading.take() : undefined, held = project ? { project, at } : null;
			try { pi.appendEntry(ENTRY, { duty, dutyFrom: from ?? null, dutyWhy: why, dutyAt: at, ...(held || s.saved.lead ? { lead: held } : {}) }); }
			catch (error) { if (from !== "releaser") seat.leave(); if (!s.lead) leading.leave(); throw error; }
			if (duty !== 'standing') boxes.pass();
			if (duty !== "releaser") seat.leave();
			if (project) settle(at);
			else {
				if (lead === false || duty !== "standing") try { leading.renounce(); } catch { /* the pass stands until another main leads */ }
				leading.leave();
			}
			[s.duty, s.lead, s.saved.dutyAt, s.saved.lead] = [duty, project, at, held];
			for (const cb of listeners) cb({ from, to: duty, why, source, lead: Boolean(project) });
			return { from };
		},
		migrate(name) {
			if (s.duty !== undefined || command.held() || !integrationOn() || kit.role() !== "main") return undefined;
			const sign = name !== undefined && INTEG_NAME.test(name) ? "name" : trains().length ? "train todos" : undefined;
			if (sign) this.write("integrator", `migrated: ${sign}`);
			return sign;
		},
	};
	// The successor's turn may start before its predecessor's handover is done, so it looks again as it works; a main nobody handed over to never looks.
	for (const event of ["before_agent_start", "tool_result", "agent_settled"] as const) pi.on(event as "agent_settled", () => void ((successor ||= Boolean(s.saved.handoverFrom)) && inherit(duty)));
	return duty;
}
