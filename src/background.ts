import type { Bus } from "./owners.ts";

/** Local display facts only. A description may be shown; never substitute a monitor command, loop prompt or output. */
export interface Background { kind: "monitor" | "wake"; label: string; at: number }
export const BACKGROUND_EVENT = "straw-boss:background";
const rec = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object";
const label = (x: unknown) => typeof x === "string" ? x.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim().slice(0, 100) : "";
export function backgroundOf(x: unknown): Background | undefined {
	if (rec(x) && (x.kind === "monitor" || x.kind === "wake") && label(x.label) && typeof x.at === "number" && Number.isSafeInteger(x.at) && x.at >= 0) return { kind: x.kind, label: label(x.label), at: x.at };
	return undefined;
}
export const backgroundText = (b: Background, now?: number) => `waiting on ${b.kind === "wake" ? "wake for" : "monitor"} ${b.label}${now === undefined ? "" : `, ${Math.max(0, Math.floor((now - b.at) / 60_000))} min`}`;

/** Observe pi-loop-monitor's public events, not its private store. Keep a fired wake through the turn handling it: the broker can still say idle as that turn starts. */
export function trackBackground(bus: Bus, changed: (b?: Background) => void, now = Date.now) {
	const running = new Map<string, Background>(), names = new Map<string, string>(), wakes = new Map<string, { fact: Background; monitor?: string; handled?: true }>();
	let said: Background | undefined, tick: NodeJS.Immediate | undefined;
	const flush = () => {
		tick = undefined;
		const next = running.values().next().value ?? wakes.values().next().value?.fact;
		if (next !== said) changed(said = next);
	};
	// monitor:finished and loop:fire are distinct events of the same completion. Never publish the empty gap between them.
	const soon = () => { tick ??= setImmediate(flush); };
	const off = [bus.on("monitor:started", d => {
		if (!rec(d) || typeof d.monitorId !== "string") return;
		const what = label(d.description) || `#${label(d.monitorId)}`;
		names.set(d.monitorId, what); if (names.size > 128) names.delete(names.keys().next().value!);
		running.set(d.monitorId, { kind: "monitor", label: what, at: now() }); soon();
	}), bus.on("monitor:finished", d => {
		if (!rec(d) || typeof d.monitorId !== "string") return;
		running.delete(d.monitorId);
		for (const [id, w] of wakes) if (w.monitor === d.monitorId) wakes.delete(id); // intermediate signals retire at the terminal event
		soon();
	}), bus.on("loop:fire", d => {
		if (!rec(d) || typeof d.loopId !== "string") return;
		const outcome = rec(d.monitorOutcome) ? d.monitorOutcome : undefined, id = typeof outcome?.monitorId === "string" ? outcome.monitorId : undefined;
		if (outcome?.status === "running") return; // onSignal is covered by the live monitor, even when identical signals coalesce without a message
		wakes.set(d.loopId, { fact: { kind: "wake", label: id ? `monitor ${names.get(id) ?? `#${label(id)}`}` : `loop #${label(d.loopId)}`, at: now() }, monitor: id });
		if (wakes.size > 128) wakes.delete(wakes.keys().next().value!); soon();
	})];
	return { current: () => said,
		message(m: unknown) {
			if (!rec(m) || m.role !== "custom" || m.customType !== "pi-loop-monitor" || !rec(m.details)) return;
			for (const id of Array.isArray(m.details.loopIds) ? m.details.loopIds : [m.details.loopId]) { const w = wakes.get(id); if (w) w.handled = true; }
		},
		settled() { for (const [id, w] of wakes) if (w.handled) wakes.delete(id); soon(); },
		dismiss(tool: string, input: unknown) {
			if (!rec(input)) return;
			if ((tool === "LoopDelete" || tool === "LoopUpdate") && typeof input.id === "string" && !wakes.get(input.id)?.handled) wakes.delete(input.id);
			if (tool === "MonitorStop") for (const [id, w] of wakes) if (!w.handled && w.monitor && w.monitor === input.monitorId) wakes.delete(id);
			soon();
		},
		off() { off.forEach(f => f()); if (tick) clearImmediate(tick); }
	};
}
