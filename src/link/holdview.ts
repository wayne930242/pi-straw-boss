import type { HolderCore } from "./holdertypes.ts";
import type { LinkConfig } from "./config.ts";
import { restrictLabel } from "./text.ts";
import { shortId } from "./device.ts";

import { type Waiting, type LinkAlert, type AllyBase, type DeviceUnits, type LinkSummary, UNITS_FRESH_MS, listedStatus, type LinkView, HEAD_DIFF_MS, DOWN_MS, HELD_MS, PRESENCE_ONLINE_MS, INBOX_MAX_AGE_MS } from "./holdertypes.ts";
import type { HolderSend } from "./holdsend.ts";
import type { HolderDialogs } from "./holddialogs.ts";
import type { TowerInbox } from "./holdinbox.ts";
import type { HolderBoard } from "./holdboard.ts";

export class HolderView {
	private readonly c: HolderCore;
	private readonly sender: HolderSend;
	private readonly dialogs: HolderDialogs;
	private readonly inbox: TowerInbox;
	private readonly board: HolderBoard;
	constructor(c: HolderCore, sender: HolderSend, dialogs: HolderDialogs, inbox: TowerInbox, board: HolderBoard) { this.c = c; this.sender = sender; this.dialogs = dialogs; this.inbox = inbox; this.board = board; }

	private get device() { return this.c.device(); }


	private alerts(teamIds: string[]): LinkAlert[] {
		const now = this.c.now(), name = (team: string) => this.c.o.config().teams.get(team)?.name ?? team.slice(0, 6), out: LinkAlert[] = [];
		for (const r of this.c.admin.joinRequests()) out.push({ id: `join/${r.id}`, kind: "join-request", level: "warning", team: r.team, teamName: r.teamName, data: { label: r.label, short: r.short, unattended: r.unattended ? 1 : 0 } });
		for (const c of this.dialogs.confirmRequests()) out.push({ id: `confirm/${c.dialogId}`, kind: "confirm", level: "warning", team: c.team, teamName: name(c.team), data: { label: c.fromLabel, short: c.fromShort, tool: restrictLabel(c.tool) } });
		for (const v of this.dialogs.dialogRequests(true)) out.push({ id: `dialog/${v.device}/${v.dialogId}`, kind: "dialog", level: v.closed ? "info" : "warning", team: v.team, teamName: name(v.team), data: { device: v.device, dialogId: v.dialogId, digest: v.digest, owner: v.owner, dialog: v.dialog, label: this.dialogs.memberLabel(v.team, v.device), short: shortId(v.device), answered: v.answered ? 1 : 0, ...(v.closed ? { closed: v.closed.by } : {}) } });
		for (const n of this.dialogs.activeNotices(now)) out.push({ id: `notice/${n.id}`, kind: "notice", level: "warning", team: n.team, teamName: name(n.team), data: { device: n.device, label: this.dialogs.memberLabel(n.team, n.device), short: shortId(n.device), what: n.kind, unit: n.unit, text: n.text, at: n.at } });
		for (const team of teamIds) {
			const why = this.c.stopped.has(team) ? (this.c.o.store.readStopped(team)?.reason ?? "stopped") : this.c.o.store.readStopped(team)?.reason;
			const run = this.c.runs().get(team);
			const reason = run?.dead ?? why;
			if (reason) out.push({ id: `fork/${team}`, kind: "fork", level: "error", team, teamName: name(team), data: { reason } });
		}
		for (const run of this.c.runs().values()) {
			if (run.dead) continue;
			if (run.downSince !== undefined && now - run.downSince > DOWN_MS) out.push({ id: `down/${run.team}`, kind: "unreachable", level: "warning", team: run.team, teamName: name(run.team), data: { minutes: Math.floor((now - run.downSince) / 60_000) } });
			for (const [device, since] of run.headDiff) {
				const seen = run.presences.get(device);
				if (now - since > HEAD_DIFF_MS && seen && now - seen.at <= PRESENCE_ONLINE_MS) out.push({ id: `heads/${run.team}/${device}`, kind: "mismatch", level: "error", team: run.team, teamName: name(run.team), data: { label: seen.presence.label, short: shortId(device) } });
			}
		}
		const waits = new Map<string, { kind: "inbox" | "held" | "served"; team: string; items: Waiting[] }>();
		for (const w of this.c.waiting().values()) {
			// A message for a tower the server runs waits for an ally run slot: the boss hears of it after 10 minutes.
			const wake = this.inbox.wakeOf(w);
			// A wake of an attended device that is queued, in flight, or worked less than two minutes ago, is the answer: no notice until it did not work.
			if (w.absent) continue;
			const kind = w.served ? (now - w.since > HELD_MS ? "served" : undefined) : w.offered ? (now - w.since > HELD_MS ? "held" : undefined) : wake && this.inbox.wakeHides(wake, now) ? undefined : "inbox";
			if (!kind) continue;
			// Messages that wait for different towers, or say different things about it, are different notices: what the boss reads names one tower. The tower is the workspace's own id, never the name a sender wrote (a made-up name is no tower).
			const key = kind === "inbox" ? `inbox/${w.team}/${w.target ?? ""}/${wake?.state === "none" || wake?.state === "off" || wake?.state === "failed" ? wake.state : ""}` : `${kind}/${w.team}`, hit = waits.get(key);
			if (hit) hit.items.push(w);
			else waits.set(key, { kind, team: w.team, items: [w] });
		}
		for (const [key, w] of waits) out.push({ id: key, kind: w.kind, level: "info", team: w.team, teamName: name(w.team), data: w.kind === "inbox" ? this.inboxData(w.items, now) : { count: w.items.length } });
		return out;
	}

	/**
	 * What the notice for messages that wait for a tower says: the sender whose message came first (and how many other senders there are), how many messages, the oldest one's arrival,
	 * how long ago that was (whole minutes under an hour, whole hours under a day, else whole days, so the notice changes only when its words do), the tower asked for, and when the oldest goes.
	 */
	private inboxData(items: { from: string; fromId: string; since: number; workspace?: string; project?: string; wakeKey?: string; local?: "none" | "off" }[], now: number): Record<string, string | number> {
		const oldest = [...items].sort((x, y) => x.since - y.since), senders = new Map<string, string>(oldest.map((w) => [w.fromId, w.from]));
		const since = oldest[0]!.since, workspace = items.find((w) => w.workspace !== undefined)?.workspace;
		const minutes = Math.max(1, Math.floor((now - since) / 60_000)), ageMin = minutes < 60 ? minutes : minutes < 1440 ? Math.floor(minutes / 60) * 60 : Math.floor(minutes / 1440) * 1440;
		const wake = this.inbox.wakeOf(items[0]!);
		return { count: items.length, from: [...senders.values()][0]!, others: senders.size - 1, since, drop: since + INBOX_MAX_AGE_MS, ageMin, ...(workspace !== undefined ? { workspace } : {}), project: items.find((w) => w.project !== undefined)?.project ?? "", ...(wake?.state === "none" || wake?.state === "off" ? { wake: wake.state } : wake?.state === "failed" ? { wake: "failed", reason: wake.reason ?? "other" } : {}) };
	}

	/** The units unattended peers reported lately; a device that stopped reporting for `UNITS_FRESH_MS` shows its last ones marked stale, and none after `UNITS_GONE_MS`. */
	private deviceUnits(): DeviceUnits[] {
		const now = this.c.now(), out: DeviceUnits[] = [];
		for (const run of this.c.runs().values()) {
			if (run.dead) continue;
			for (const [device, seen] of run.units) {
				if (!listedStatus(seen, now)) continue;
				const mine = this.device?.keys.id, dispatchers: NonNullable<DeviceUnits["dispatchers"]> = {};
				for (const by of new Set(seen.mains?.map((x) => x.by))) dispatchers[by] = { label: this.dialogs.memberLabel(run.team, by), ...(by === mine ? { self: true as const } : {}) };
				const waiting = seen.mains ? this.c.o.waits?.openOn?.(device) : undefined;
				out.push({ team: run.team, device, units: seen.units, ...(seen.mains ? { mains: seen.mains, dispatchers } : {}), ...(waiting && Object.keys(waiting).length ? { waiting } : {}), ...(this.sender.capsOf(run, device).includes("unit-stop") ? { canStop: true as const } : {}), at: seen.at, ...(now - seen.at > UNITS_FRESH_MS ? { stale: true as const } : {}) });
			}
		}
		return out;
	}
	/** The latest `unit-status` of each teammate device with its roster label, for a watch on a `link:` key (src/server/linkwatch.ts); a device silent for 30 minutes is gone. */
	unitsSeen(): (DeviceUnits & { label: string })[] {
		return this.deviceUnits().map((u) => ({ ...u, label: this.dialogs.memberLabel(u.team, u.device) }));
	}
	/** Count the teams the full view would list, including stopped and single-member teams,
	 * from the same directory and roster reads the alerts and bases already use. */
	reading(config?: LinkConfig, unreadable?: () => void) {
		const listed = this.board.list(undefined, config?.teams), files = this.c.o.store.teamIds(unreadable);
		const allies = listed.flatMap((t) => t.devices.flatMap((d): AllyBase[] => {
			const base = { team: t.team, teamName: t.name, device: d.id, short: d.short, label: d.label, online: d.online, ...(d.unattended ? { unattended: true as const } : {}) };
			if (d.workspaces.length === 0) return [{ ...base, id: `${t.team}/${d.id}`, workspace: null, tower: "unknown", tabs: [] }];
			return d.workspaces.map((w) => ({ ...base, id: `${t.team}/${d.id}/${w.label}`, workspace: w.label, tower: w.tower, tabs: w.tabs.map((x) => ({ label: x.label, state: x.state })) }));
		}));
		const summary: LinkSummary = { allies, alerts: this.alerts(files), confirms: this.dialogs.confirmRequests(), units: this.deviceUnits() };
		return { summary, teams: new Set([...files, ...listed.map((t) => t.team)]).size };
	}

	/** Everything the team settings page draws. */
	view(config = this.c.o.config(), unreadable?: () => void): LinkView {
		const d = this.device!, teams = this.c.admin.teamViews();
		for (const team of this.c.o.store.teamIds(unreadable)) {
			if (teams.some((t) => t.team === team)) continue;
			const reason = this.c.o.store.readStopped(team)?.reason ?? this.c.runs().get(team)?.dead ?? "not running";
			const policy = config.teams.get(team);
			teams.push({ team, name: policy?.name ?? team.slice(0, 6), project: policy?.project ?? "", share: policy?.share ?? "status", relay: "", epoch: 0, headSeq: 0, self: { role: "member", attended: true }, members: [], status: "stopped", stoppedWhy: reason, relayDown: false, secondAdmin: [], onlyAdmin: false });
		}
		const del = config.delegate, mate = del && this.c.resolveTeammate(del.device);
		const delegate = del && { device: del.device, short: shortId(del.device), label: mate?.ok ? mate.label : shortId(del.device), ...(del.owner ? { owner: del.owner } : {}), level: config.trust.get(del.device) ?? "reply", approval: !!mate?.ok && this.sender.capsFor(mate.team, del.device).includes("tower.approval") };
		return { ...this.reading(config, unreadable).summary, deviceId: d.keys.id, short: d.keys.shortId, label: d.label, relay: config.relay, teams, invites: this.c.admin.invites(), joinRequests: this.c.admin.joinRequests(), join: this.c.admin.joinView(), prefill: this.c.admin.prefill && { ...this.c.admin.prefill }, ...(delegate ? { delegate } : {}) };
	}
}
