import { writeSync } from "node:fs";

// What the decision sheet still has to tell him when its session ends: /new clears the chat after session_shutdown, and /quit has stopped the screen before it.
// The process keeps the texts for its next session_start, or for stdout at its end. They reach no file, no model and no other process.
interface Waiting { texts: string[]; show?: (text: string) => void; leaving?: true }
const WAITING = Symbol.for("pi-straw-boss.sheet-words");
const state = globalThis as Record<symbol, Waiting | undefined>;
const waiting = () => state[WAITING] ??= { texts: [] };

/** Shows `text` in the session on screen, or keeps it for the next one. */
export function say(text: string): void {
	const w = waiting();
	if (w.show) return w.show(text);
	w.texts.push(text);
	if (w.leaving) return;
	w.leaving = true;
	process.once("exit", () => { try { writeAll(waiting().texts.splice(0).map(t => `${t}\n`).join("")); } catch { /* the terminal is gone */ } });
}
/** This session is on screen: it shows what waits and what comes later, until the returned function runs. */
export function listen(show: (text: string) => void): () => void {
	const w = waiting();
	w.show = show;
	for (const text of w.texts.splice(0)) show(text);
	return () => { if (w.show === show) w.show = undefined; };
}
// An exit handler cannot wait for a stream; pi has restored the terminal by now.
function writeAll(text: string): void {
	const bytes = Buffer.from(text);
	for (let at = 0, tries = 0; at < bytes.length && tries < 1000;) {
		try { at += writeSync(1, bytes, at); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EAGAIN") throw e; tries++; }
	}
}
