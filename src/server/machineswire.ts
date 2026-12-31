import type { LocalNet } from "../factory.ts";
import type { HerdrRun } from "../herdr.ts";
import type { LinkService } from "../link/service.ts";
import { type PolicyDeps, readPolicy } from "../link/policy.ts";
import type { MonitorSeen } from "./worklook.ts";
import { createRemote, type Machine, type Remote } from "./remote.ts";
import type { Slot } from "./record.ts";
import { createWorkList } from "./worklist.ts";
import { createWorkLook } from "./worklook.ts";

// Both ends of 「遠端機器」 (docs/specs/2026-12-31-remote-machines.md) wired into the primary server, kept out of main.ts: on an unattended machine the record of its work, its look and its list; on an attended computer what it knows of its machines.
// Each end asks the policy itself, so on the other kind of computer it does nothing.

export interface MachinesWire {
	slot: Slot; version: string; run: HerdrRun; /** pi's sessions folder. */ sessions: string;
	now(): number; log(event: string, facts: Record<string, string | number | boolean>): void;
	link(): LinkService | undefined; /** Where the policy is, before the link service is built. */ policy?: PolicyDeps;
	towers(): { recovering(): boolean; runs: { allyPanes(): { pane: string; device: string; team?: string }[]; calling(run: string): boolean } } | undefined;
	monitors(): MonitorSeen[]; integrationOff(): boolean;
}

/** The unattended teammates of an attended computer's teams, each once. */
export function machinesOf(link: LinkService | undefined): Machine[] | undefined {
	const holder = link?.holder;
	if (!holder) return undefined;
	const out = new Map<string, Machine>();
	for (const t of holder.list()) for (const x of t.devices) if (x.unattended) {
		const m = out.get(x.id) ?? { device: x.id, label: x.label, teams: [] };
		m.teams.push({ team: t.team, caps: holder.capsFor(t.team, x.id), up: holder.linkUp(t.team) });
		out.set(x.id, m);
	}
	return [...out.values()];
}

export function startMachines(o: MachinesWire): { remote: Remote; record(): void; look(net: LocalNet): void; tick(): void; list: ReturnType<typeof createWorkList> } {
	const holder = () => o.link()?.holder, policy = () => o.link()?.policyNow() ?? readPolicy(o.policy);
	const look = createWorkLook({
		slot: o.slot, now: o.now, run: o.run, root: o.sessions, log: o.log, unattended: () => ((mode) => (mode === "refused" ? undefined : mode === "unattended"))(policy().mode),
		// Without the tower service nobody has looked at what Herdr brings back.
		recovering: () => o.towers()?.recovering() ?? true, monitors: o.monitors, allyPanes: () => o.towers()?.runs.allyPanes() ?? [], callsOf: (run) => o.towers()?.runs.calling(run) ?? false,
		reportDelegate: () => o.link()?.config().delegate?.device, integrationOff: o.integrationOff,
	});
	const label = (device: string) => holder()?.list().flatMap((t) => t.devices).find((x) => x.id === device)?.label ?? device.slice(0, 6);
	const remote = createRemote({
		stateDir: o.slot.stateDir, now: o.now, log: o.log, attended: () => policy().mode === "attended", self: () => holder()?.deviceId, machines: () => machinesOf(o.link()), label,
		member: (team, device) => { const h = holder(); return !h ? undefined : h.rosterKnown(team) ? h.isMember(team, device) : o.link()!.config().teams.has(team) ? undefined : false; },
		mains: (device) => holder()?.unitsSeen().filter((u) => u.device === device).map((u) => ({ at: u.at, mains: u.mains ?? [] })) ?? [],
	});
	const list = createWorkList({ stateDir: o.slot.stateDir, now: o.now, version: o.version, policy, member: (team, device) => holder()?.member(team, device), seen: look.seen });
	return { remote, record: () => void look.record(), look: (net) => void look.look({ sessions: [...net.sessions], panes: [...net.ps] }), tick: () => { try { remote.tick(); } catch (error) { o.log("remote-look-failed", { why: (error as Error).message.slice(0, 200) }); } }, list };
}
export type Machines = ReturnType<typeof startMachines>;
