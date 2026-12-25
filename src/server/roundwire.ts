import { homedir } from "node:os";
import { join } from "node:path";
import { armedLoop } from "../armedloop.ts";
import { type HerdrRun, panes } from "../herdr.ts";
import { rotations } from "../rotationmarks.ts";
import type { NetWatch } from "./askops.ts";
import { type AutoRound, createRound, type RoundDeps } from "./autoround.ts";
import type { IntercomLike } from "./kit.ts";
import { serverId, type Slot } from "./record.ts";
import { tellOnce } from "./tellonce.ts";
import { cliCommand } from "./version.ts";
import { settledCards } from "./waitsettle.ts";

/** What the running server gives the round (autoround.ts): its net, Herdr's panes, its intercom client. */
export interface StartRound extends Pick<RoundDeps, "now" | "log" | "auto" | "asks" | "unattended" | "tellHead"> {
	slot: Slot;
	run: HerdrRun;
	watch(): NetWatch;
	client(): IntercomLike | undefined;
	/** pi-loop-monitor's folder (`~/.pi/loops`). */
	loopsDir?: string;
}
export const startRound = (o: StartRound): AutoRound => createRound({
	dir: o.slot.stateDir, now: o.now, log: o.log, auto: o.auto, asks: o.asks, unattended: o.unattended, tellHead: o.tellHead, cli: cliCommand(),
	read: () => o.watch().read(),
	lookup: (session) => o.watch().lookup(session),
	foreign: async () => {
		const linked = new Set((await panes(o.run)).filter((p) => p.tokens?.sb_opened_by?.startsWith("link:")).map((p) => p.pane_id));
		return (session) => ((pane) => pane !== undefined && linked.has(pane))(o.watch().lookup(session)?.pane);
	},
	loops: (session) => armedLoop(o.loopsDir ?? join(homedir(), ".pi", "loops"), session, o.now()),
	rotations: () => rotations(o.slot.stateDir), settled: () => settledCards(o.slot),
	tell: tellOnce(o.client, serverId(o.slot)),
});
