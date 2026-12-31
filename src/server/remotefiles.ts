import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { MachineEvent } from "../contracts/machines.ts";

// What an attended computer keeps of its unattended teammates, under `<state>/remote/<device>/` (docs/specs/2026-12-31-remote-machines.md, sections 1 and 4), written by its sb server alone:
//   list-<team>.json   the last list of work of each team (remotelists.ts)
//   sent/<id>.json     one record for each thing sent there (sentrecord.ts)
//   events.jsonl       最近發生的事, one line each: 30 days or 1 MB

export const DEVICE = /^[a-z2-7]{26}$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
/** A path below a machine's folder. A name that is no plain file name is refused: it can come from the page. */
export function remoteFile(stateDir: string, device: string, ...names: string[]): string {
	if (!DEVICE.test(device) || !names.every((n) => NAME.test(n))) throw new Error("not a machine's file");
	return join(stateDir, "remote", device, ...names);
}
export function putJson(file: string, value: unknown): void {
	mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 });
	const temp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
	try { writeFileSync(temp, `${JSON.stringify(value)}\n`, { mode: 0o600 }); renameSync(temp, file); } catch (error) { rmSync(temp, { force: true }); throw error; }
}
export const getJson = (file: string): unknown => { try { return JSON.parse(readFileSync(file, "utf8")) as unknown; } catch { return undefined; } };
export const filesIn = (dir: string): string[] => { try { return readdirSync(dir); } catch { return []; } };
export const machinesKept = (stateDir: string) => filesIn(join(stateDir, "remote")).filter((n) => DEVICE.test(n));

export const EVENTS_MS = 30 * 24 * 3600_000, EVENTS_BYTES = 1024 * 1024, EVENTS_SHOWN = 30;
const eventsFile = (stateDir: string, device: string) => remoteFile(stateDir, device, "events.jsonl");
/** Every event kept, oldest first. */
export function readEvents(stateDir: string, device: string): MachineEvent[] {
	let text: string;
	try { text = readFileSync(eventsFile(stateDir, device), "utf8"); } catch { return []; }
	return text.split("\n").flatMap((l): MachineEvent[] => { if (!l) return []; try { const e = JSON.parse(l) as MachineEvent; return typeof e?.at === "number" && typeof e.what === "string" ? [e] : []; } catch { return []; } }).sort((a, b) => a.at - b.at);
}
/** Adds events; the log is cut to its age and half its size when it is over either. */
export function addEvents(stateDir: string, device: string, events: readonly MachineEvent[], now: number): void {
	if (!events.length) return;
	const file = eventsFile(stateDir, device);
	mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 });
	appendFileSync(file, events.map((e) => `${JSON.stringify(e)}\n`).join(""), { mode: 0o600 });
	trimEvents(stateDir, device, now);
}
/** Takes back the newest event `is` names: what it told of did not happen. */
export function dropEvent(stateDir: string, device: string, is: (e: MachineEvent) => boolean): void {
	const all = readEvents(stateDir, device), i = all.findLastIndex(is);
	if (i >= 0) writeEvents(stateDir, device, all.toSpliced(i, 1).map((e) => `${JSON.stringify(e)}\n`));
}
function writeEvents(stateDir: string, device: string, lines: readonly string[]): void {
	const file = eventsFile(stateDir, device), temp = `${file}.${process.pid}.tmp`;
	writeFileSync(temp, lines.join(""), { mode: 0o600 });
	renameSync(temp, file);
}
export function trimEvents(stateDir: string, device: string, now: number): void {
	const file = eventsFile(stateDir, device);
	let size: number;
	try { size = statSync(file).size; } catch { return; }
	const all = readEvents(stateDir, device), kept = all.filter((e) => now - e.at <= EVENTS_MS);
	if (size <= EVENTS_BYTES && kept.length === all.length) return;
	const lines = kept.map((e) => `${JSON.stringify(e)}\n`);
	for (let bytes = lines.reduce((n, l) => n + Buffer.byteLength(l), 0); size > EVENTS_BYTES && bytes > EVENTS_BYTES / 2; ) bytes -= Buffer.byteLength(lines.shift()!);
	writeEvents(stateDir, device, lines);
}
