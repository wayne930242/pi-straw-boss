import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { CAR_ROWS_EVENT, type CarRowV1 } from "./carline.ts";
import { ASK_MS } from "./carrows.ts";
import { createCarTodos, tasksOf } from "./cartodo.ts";
import { localeOf } from "./locale.ts";
import { wokenBy } from "./parkdelivery.ts";
import { callServer, type ServerCall } from "./server-call.ts";
import type { Move } from "./server/cartodos.ts";
import type { Held } from "./ship/todos.ts";
import { registries } from "./ship/store.ts";
import { shipCall } from "./shiptool.ts";
import type { Kit } from "./state.ts";
import { snapshotScan } from "./todo.ts";

// The session's half of a ship entry's todo (docs/specs/2027-01-01-ship-registry.md, "Who is told"): every 15 s it tells the server that keeps the registries which of its todos are open or handed over, makes the moves that are due in its own
// ledger as it does for a car (cartodo.ts), and adds the state of each entry to the rows the ledger draws under its todos. Where no repository was ever shipped it asks nothing.

export interface ShipRowsDeps {
	pi: Pick<ExtensionAPI, "on" | "events" | "sendMessage">;
	me(): string; enabled(): boolean; call: ServerCall; snapshot(): unknown; cwd(): string; lang(): string;
	woke?(links: readonly string[]): boolean; say?(text: string): void;
	/** Between two looks; 0 looks only on `refresh` (tests). */ every?: number;
}
export function registerShipRows(d: ShipRowsDeps) {
	// The next look sees in the list itself what came of a move, so nothing is reported.
	const todos = createCarTodos({ pi: d.pi, me: d.me, snapshot: d.snapshot, importing: () => false, call: async () => ({ ok: true }), say: d.say ?? (() => {}), ...(d.woke ? { woke: d.woke } : {}) });
	let rows: CarRowV1[] = [], timer: ReturnType<typeof setInterval> | undefined, running: Promise<void> | undefined;
	async function look(): Promise<void> {
		const held = d.enabled() && d.me() ? tasksOf(d.snapshot()).flatMap((t): Held[] => (t.uid && (t.rides.length || t.status === "pending" || t.status === "in_progress") ? [{ uid: t.uid, rides: t.rides }] : [])) : [];
		if (!held.length) return void (rows = []);
		const reply = await d.call({ cmd: "ship", do: "todos", session: d.me(), cwd: d.cwd(), lang: d.lang(), held }).catch(() => undefined);
		if (!reply?.ok) return;
		rows = reply.rows as CarRowV1[];
		if ((reply.moves as Move[]).length && todos.question().todos) await todos.answered({ moves: reply.moves });
	}
	const refresh = () => (running ??= look().finally(() => { running = undefined; }));
	// After the cars' own answer (carrows.ts), which it adds to.
	d.pi.events.on(CAR_ROWS_EVENT, (raw) => { const p = raw as { rows?: { rows: CarRowV1[] } } | null; if (rows.length && p && typeof p === "object") p.rows = { version: 1, session: d.me(), ...p.rows, rows: [...(p.rows?.rows ?? []), ...rows] } as never; });
	d.pi.on("session_start", () => { todos.restarted(); if (timer) clearInterval(timer); if (d.every === 0) return; void refresh(); (timer = setInterval(() => void refresh(), d.every ?? ASK_MS)).unref?.(); });
	d.pi.on("session_shutdown", () => { if (timer) clearInterval(timer); timer = undefined; });
	return { refresh };
}
/** The rows of a session in a pane. Its server is the one that keeps the registries, as the tool's (shiptool.ts); a poll comes again by itself, so it does not wait for a late hello. */
export function shipRowsOf({ pi, cfg, s, guiDir, me, tell }: Kit): void {
	const scan = snapshotScan(), call = cfg.ask ? shipCall(cfg.env, guiDir, cfg.ask) : callServer({ ...cfg.env, HERDR_SOCKET_PATH: undefined, HERDR_SESSION: undefined }, guiDir);
	registerShipRows({ pi, me, call, enabled: () => !s.isTower && cfg.server !== null && registries(guiDir).length > 0, snapshot: () => { try { return scan(s.branch()); } catch { return undefined; } }, cwd: cfg.cwd, lang: () => localeOf(cfg.env, guiDir), woke: (links) => wokenBy(guiDir, s.file, cfg.now(), links), say: (text) => tell(text, "warning") });
}
