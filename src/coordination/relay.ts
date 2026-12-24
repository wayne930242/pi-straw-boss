import type { Relayed } from "../ask.ts";
import type { Background } from "../background.ts";
import type { Base, Unit } from "../net.ts";

type Tower = NonNullable<Base["tower"]>;
type ObservedUnit = (Unit | Tower) & Pick<Unit, "ended" | "note" | "compact"> & Pick<Tower, "service">;

export function unitsOf(b: Base): ObservedUnit[] {
	const sessions = [...b.tabs.flatMap(t => t.units), ...b.outside];
	return [...(b.tower ? [b.tower, ...b.tower.subs] : []), ...sessions.flatMap(u => [u, ...u.subs])];
}

/** Attach the relay's display data. A queue position can replace the displayed background,
 * but the activity reading uses the relay's own background, not the board's. */
export function attachRelay(u: ObservedUnit, relayed?: Relayed, queue?: ReadonlyMap<string, Background>) {
	const dialogs = relayed?.dialogsOf(u.key);
	Object.assign(u, relayed?.docsOf?.(u.key));
	const queued = relayed?.queuedOf?.(u.key);
	// Before the tower starts, the service owns its queue even if a bridge still reports the old pane.
	if (queued?.length && !["standing", "waking", "held"].includes(u.service?.state ?? "running")) u.queued = queued;
	const monitors = relayed?.monitorsOf?.(u.key);
	if (monitors?.length) u.monitors = monitors;
	const compact = relayed?.compactOf?.(u.key);
	if (compact) u.compact = compact;
	const background = relayed?.backgroundOf?.(u.key);
	if (background || queue?.has(u.key)) u.background = queue?.get(u.key) ?? background;
	const monitoring = monitors?.some(x => x.status === "running") ?? false;
	const todo = relayed?.todoOf?.(u.key);
	if (todo) u.todo = todo;
	return { dialogs, background, monitoring };
}
