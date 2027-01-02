import { setTimeout as sleep } from "node:timers/promises";
import { type HerdrRun, panes, type Session } from "../herdr.ts";
import { leadOf, projectOf } from "../lead.ts";
import { localeOf } from "../locale.ts";
import { lineageHead } from "../pool/lineage.ts";
import { noteMissed, sessionsDir } from "../revive.ts";
import { changePark, parkedRoles, readRecords } from "../roles.ts";
import { createShip, type Ship, type ShipRequest } from "../ship/ops.ts";
import { langOf } from "../ship/words.ts";
import { idOfFile } from "../stragglerscan.ts";
import { standing } from "../waitparking.ts";
import type { IntercomLike } from "./kit.ts";
import { serverId, type Slot, towerId, towerName } from "./record.ts";
import type { Reply, Request } from "./socket.ts";
import { tellOnce } from "./tellonce.ts";
import type { Towers } from "./towertypes.ts";
import { createShipCards } from "./shipcard.ts";
import { createShipPage, type ShipPage } from "./shippage.ts";
import { serverCli } from "./version.ts";
import { worktreeRoot } from "./worktreeprune.ts";

// The ship registries in the sb server (docs/specs/2027-01-01-ship-registry.md, "The record"): the primary server alone keeps them and runs their lanes. Here they get what the server has: its intercom, the lead's seat, the towers.

export interface ShipHostDeps { slot: Slot; env: NodeJS.ProcessEnv; now(): number; run: HerdrRun; log(event: string, facts: Record<string, string | number | boolean>): void; client(): IntercomLike | undefined; towers(): Towers | undefined; /** Nobody is at this computer: no page gets the list, and no press counts. */ unattended(): boolean }
/** `seen`: the sessions as the net was just read, so that the page names the owners that are there now. */
export type ShipHost = Ship & { page: ShipPage; seen(sessions: Session[]): void };
export function startShip({ slot, env, now, run, log, client, towers, unattended }: ShipHostDeps): ShipHost | undefined {
	if (!slot.primary) return undefined;
	let known: Session[] = [];
	const live = async () => { const c = client(), there = c?.isConnected() ? await c.listSessions().catch(() => undefined) : undefined; return (known = there ?? known, there ?? []); };
	const hearer = (s: Session | undefined) => s && { session: s.id, name: s.name ?? s.id.slice(0, 8) };
	const ship = createShip({
		stateDir: slot.stateDir, sessionsDir: sessionsDir(env), worktrees: worktreeRoot(env), cli: serverCli(), env, now, log, project: projectOf, tabs: { run, sleep },
		nameOf: (session) => { const s = known.find((x) => x.id === session); return s && { name: s.name ?? session.slice(0, 8), live: true }; },
		tell: {
			lang: () => langOf(localeOf(env, slot.stateDir)),
			heir: async (session) => { const id = lineageHead(slot.stateDir, session); return hearer((await live()).find((s) => s.id === id)); },
			absent: async (session, wake, advice, key) => {
				const id = lineageHead(slot.stateDir, session), away = parkedRoles(slot.stateDir).find((r) => r.park.session === id && !r.park.failed);
				if (!away) return !client()?.isConnected() || readRecords(slot.stateDir).some(({ record: r }) => idOfFile(r.file) === id && !r.ended) ? "joining" : undefined; // without the intercom nobody is seen
				if (standing(away.park)) { noteMissed(slot.stateDir, away.file, now(), serverId(slot), [wake, advice].filter(Boolean).join("\n"), undefined, false, { id: key, back: true }); return { session: id, name: away.park.name }; }
				// The sweep opens the tab and its welcome says it (parkwatch.ts). One that is being woken already hears it once it is open, as any main.
				const park = changePark(slot.stateDir, away.file, away.ended.at, (p) => (p.wake || p.failed ? p : { ...p, wake, advice, wakeAt: now() }));
				return park?.wake === wake ? { session: id, name: park.name } : "opening";
			},
			lead: async (root) => { if (!client()?.isConnected()) return "joining"; const project = projectOf(root), sessions = project ? await live() : []; return project && sessions.length ? hearer(leadOf(slot.stateDir, project, sessions, await panes(run).catch(() => []))?.session) : undefined; },
			send: tellOnce(client, serverId(slot)),
			tower: (text, key, workspace) => {
				const all = towers()?.status() ?? [], at = [all.find((t) => t.workspace === workspace)?.workspace, towers()?.head.status()?.workspace, all[0]?.workspace].find((ws) => ws !== undefined && towers()!.runs.notice(ws, text, key));
				return at === undefined ? undefined : { session: towerId(slot, at), name: towerName(slot, all.find((t) => t.workspace === at)?.label ?? at) };
			},
		},
	});
	const cards = createShipCards({ slot, now, lang: () => langOf(localeOf(env, slot.stateDir)), asks: ship.asks, log }), after = <T>(done: T): T => (cards.sync(), done), press: Ship["press"] = async (p, door) => after(await ship.press(p, door));
	return { ...ship, press, look: async () => after(await ship.look()), page: createShipPage({ ...ship, press }, { unattended }), seen: (sessions) => void (known = sessions), request: async (r) => (r.do === "todos" ? ship.request(r) : (await live(), after(await ship.request(r)))) }; // the answer names the owners that are there now; what every session's own look asks names none
}
/** The control socket's `ship`. */
export function shipReply(ship: Ship | undefined, primary: boolean, request: Request): Promise<Reply> | undefined {
	if (request.cmd !== "ship") return undefined;
	const { cmd: _cmd, ...asked } = request;
	return ship ? ship.request(asked as ShipRequest) : Promise.resolve({ ok: false, error: primary ? "the server is still starting" : "The ship list is kept by the sb server of the default Herdr" });
}
