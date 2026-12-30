import { createHash } from "node:crypto";
import { stamp } from "../header.ts";
import { type CarFile, endOf, type StateEntry } from "../train/cars.ts";
import { isCode, shortCode } from "../train/spec.ts";
import type { CarBook } from "./carbook.ts";
import type { Intercom } from "./carnotices.ts";
import type { TodoLife } from "./cartodos.ts";
import { iso } from "./phrase.ts";

// What a train landed goes to the project's releaser as a handover, built from what the cars say (docs/specs/2026-12-23-car-settle.md): app, version, verified targets, cars, heads, commits, and the cars that did not land. The integrator reads
// no old train for it and writes only a hold or a remark of its own.

/** A train whose cars do not all have their end is told all the same this long after its last landing. */
const OPEN_MS = 10 * 60_000;
/** How long a project without a live releaser is left alone. */
const AWAY_MS = 60_000;
/** How long a landing waits for a releaser before the integrator's tower hears that there is none, and how long until it hears that of the project's next ones. */
const NOBODY_MS = 60 * 60_000, AGAIN_MS = 24 * NOBODY_MS;
const MAX_CARS = 40;

interface Landing { project: string; app: string; code: string; landed: { life: TodoLife; end: StateEntry }[]; out: { file: CarFile; end: StateEntry }[]; open: CarFile[] }
/** The landings no releaser has heard of, one for each app of a train (one without `verified` is from before sb sent these, when the integrator did); a train that still carries a car waits for it, ten minutes at most. */
export function landings(lives: readonly TodoLife[], now: number): Landing[] {
	const trains = new Map<string, Landing>();
	for (const life of lives) {
		const { file } = life, end = endOf(file), code = end?.carrier ?? file.states.find((s) => s.state === "received")?.train;
		if (!isCode(code)) continue;
		const key = `${file.project}/${file.app}/${code}`, t = trains.get(key) ?? { project: file.project, app: file.app, code, landed: [], out: [], open: [] };
		trains.set(key, t);
		if (!end) t.open.push(file); else if (end.state === "landed") t.landed.push({ life, end }); else t.out.push({ file, end });
	}
	return [...trains.values()].filter((t) => t.landed.some(({ life, end }) => Array.isArray(end.verified) && !life.notice?.todo?.done.releaser) && (!t.open.length || now - Math.max(...t.landed.map(({ end }) => Date.parse(end.at))) >= OPEN_MS));
}
const list = (cars: readonly string[]) => `${cars.slice(0, MAX_CARS).join("; ")}${cars.length > MAX_CARS ? `; and ${cars.length - MAX_CARS} more` : ""}`;
const nameOf = (file: CarFile) => `${file.car.tickets.join(", ")} (${file.car.head.slice(0, 12)})`;
const versionsOf = (t: Landing) => [...new Set(t.landed.map(({ end }) => (typeof end.version === "string" ? end.version : "without a new release")))].join(", ");
const idOf = (all: readonly Landing[]) => createHash("sha256").update(JSON.stringify(all.flatMap((t) => [t.project, t.app, t.code, ...t.landed.map(({ end }) => end.at)]))).digest("hex").slice(0, 16);
export function landingText(t: Landing): string {
	const verified = [...new Set(t.landed.flatMap(({ end }) => (Array.isArray(end.verified) ? (end.verified as string[]) : [])))];
	return [
		`sb: landed: ${t.project}/${t.app} ${versionsOf(t)}, train ${shortCode(t.code)}, ${verified.length ? `read back ${t.landed.some(({ end }) => typeof end.version === "string") ? "at that version" : "unchanged"} on ${verified.join(", ")}` : "read back on no target"}.`,
		`Cars: ${list(t.landed.map(({ life, end }) => `${nameOf(life.file)} as ${String(end.commit).slice(0, 12)}`))}.`,
		...(t.out.length ? [`Not landed: ${list(t.out.map(({ file, end }) => `${nameOf(file)} ${end.state}: ${String(end.reason).slice(0, 160)}`))}.`] : []),
		...(t.open.length ? [`No end yet: ${list(t.open.map(nameOf))}.`] : []),
		"sb wrote this from the cars' records. Ask the integrator for holds before you release.",
	].join("\n");
}

export interface LandingDeps { book: Pick<CarBook, "todoRead" | "updateTodo">; now(): number; intercom(): Intercom | undefined; /** The live main that holds the project's release duty; null when it cannot be told. */ releaser(project: string): Promise<string | null | undefined>; tower(workspace: string): string; log?(event: string, facts: Record<string, string | number | boolean>): void }
export function landingWord(d: LandingDeps) {
	const away = new Map<string, number>();
	const mark = (t: Landing, step: "releaser" | "nobody", how: string) => { for (const { life, end } of t.landed) d.book.updateTodo(life.project, life.key, end, (r) => { r.done[step] = { at: iso(d.now()), how: how.slice(0, 128) }; }); };
	/** The book lets a landing go after three days: with no releaser, the integrator's tower hears of what has waited an hour in one note a day, which wakes nobody. */
	const nobody = async (intercom: Intercom, project: string, all: readonly Landing[]) => {
		if (all.some((t) => t.project === project && t.landed.some(({ life }) => d.now() - Date.parse(life.notice?.todo?.done.nobody?.at ?? "") < AGAIN_MS))) return;
		const due = all.filter((t) => t.project === project && t.landed.some(({ life }) => !life.notice?.todo?.done.nobody) && d.now() - Math.max(...t.landed.map(({ end }) => Date.parse(end.at))) >= NOBODY_MS), by = due.at(-1)?.landed.at(-1)!.end.by;
		if (!by?.workspace) return;
		const to = d.tower(by.workspace), text = `${project} has no live releaser, and these landings wait for one for an hour or more: ${list(due.map((t) => `${t.project}/${t.app} ${versionsOf(t)}, train ${shortCode(t.code)}`))}. If a main should release them, ask the boss for a releaser; sb hands them to it. Otherwise nothing is left to do; the next ones come in one note a day.`;
		const sent = await intercom.send(to, { text: stamp({ from: { name: by.name, id: by.session, role: by.role }, kind: "call_tower", scope: "tower", to: [{ name: "tower", id: to, role: "tower" }], reply: false, why: "blocked" }, text), messageId: `landing-${idOf(due)}-nobody`, noWake: true }).catch(() => undefined);
		if (sent?.delivered === true) for (const t of due) mark(t, "nobody", to);
	};
	/** Asked at each look of the notice sender. A project without a releaser keeps its landings as long as the book does; the next releaser gets them. */
	return async (): Promise<void> => {
		const now = d.now(), all = landings(d.book.todoRead().lives, now);
		for (const t of all) {
			if (now - (away.get(t.project) ?? -Infinity) < AWAY_MS) continue;
			const intercom = d.intercom(), to = intercom && await d.releaser(t.project).catch(() => null);
			if (!to) { away.set(t.project, now); if (intercom && to === undefined) await nobody(intercom, t.project, all); continue; }
			const by = t.landed.at(-1)!.end.by;
			const text = stamp({ from: { name: by.name, id: by.session, role: by.role }, kind: "car_notice", scope: "session", to: [{ name: to, id: to, role: "session" }], reply: false }, landingText(t));
			const sent = await intercom.send(to, { text, messageId: `landing-${idOf([t])}` }).catch(() => undefined);
			if (sent?.delivered !== true) { away.set(t.project, now); continue; }
			mark(t, "releaser", to);
			d.log?.("cars-landing", { project: t.project, train: t.code, cars: t.landed.length });
		}
	};
}
