import { type CloseoutRun, outcomeText, type Stop } from "../closeoutrule.ts";
import { type HerdrRun, panes, type Sleep, waitFor } from "../herdr.ts";
import type { PaneFact } from "../straggler.ts";
import { processReader } from "../terminal/herdr-processes.ts";
import type { CancelResult } from "./park.ts";
import { herdrOperations } from "../terminal/herdr.ts";
import type { TerminalOperations } from "../terminal/operations.ts";

/** What runs in a pane's foreground: the run's own `script`, exactly one plain pi, or unknown (restored.ts's proof; Windows lists no argv a plain pi can be told by). */
export async function shapeOf(run: HerdrRun, pane: string, script: string, windows = process.platform === "win32"): Promise<PaneFact["shape"]> {
	try {
		const info = await processReader({ run }, "required")(pane), list = info?.foreground_processes;
		if (!Array.isArray(list) || !list.length) return "unknown";
		if (list.some((p) => p.argv?.some((a) => a === script || a.endsWith(script)))) return "script";
		if (windows) return "unknown";
		const pis = list.filter((p) => p.argv0 === "pi" || (p.argv0 === undefined && p.name === "pi"));
		const lead = pis.length > 1 ? pis.filter((p) => typeof p.pid === "number" && p.pid === info?.foreground_process_group_id) : pis;
		if (lead.length !== 1 || (pis.some((p) => p.argv0 === "pi") && pis.length > 1) || list.some((p) => p !== lead[0] && !(Array.isArray(p.argv) && p.argv.length))) return "unknown";
		return "plain";
	} catch {
		return "unknown";
	}
}

export interface StopDeps {
	run: HerdrRun;
	terminal?: Pick<TerminalOperations, "closePane">;
	sleep: Sleep;
	active(): boolean;
	mark(ids: string[]): void;
	cancel(id: string): Promise<CancelResult>;
}

/** Stop only while this close-out still controls the run. A lost caller cannot confirm a stop for the next owner. */
export async function stopRun(d: StopDeps, r: CloseoutRun & { stop: Stop }): Promise<boolean> {
	if (!d.active()) return false;
	try {
		if (r.stop === "cancel") {
			d.mark([r.id]);
			const res = await d.cancel(r.id), status = res.details?.status;
			r.outcome = status === "confirmed" || status === "requested" || status === "already-terminal" ? outcomeText("cancel", true) : outcomeText("cancel", res.details?.error ?? `the cancel answered ${status ?? "nothing"}`);
		} else if (r.stop === "close-pane" && r.pane) {
			await (d.terminal ?? herdrOperations(d)).closePane(r.pane);
			if (!d.active()) return false;
			const gone = await waitFor(d.sleep, async () => !(await panes(d.run).catch(() => [])).some((p) => p.pane_id === r.pane), 5000, 250);
			r.outcome = gone ? outcomeText("close-pane", true) : outcomeText("close-pane", `pane ${r.pane} was still open after 5 s`);
		} else r.outcome = r.state === "confirming" ? "not confirmed" : outcomeText("none", true, r.state === "foreign" ? r.pane : undefined);
	} catch (error) {
		r.outcome = outcomeText(r.stop, (error as Error).message);
	}
	return d.active();
}
