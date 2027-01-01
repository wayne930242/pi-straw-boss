/** The marker and optional crash or return flag a tower run writes before the event body (`eventText` in runmode.ts); the GUI and head recap read them back. The head's brief opens with its own `BRIEF_MARK` and is not an event. */
export const BOSS_MARK = "[the boss writes to you from the GUI or /boss tower; this is an instruction]";
export const CRASH_FLAG = "[possibly handled by a run that crashed: check before acting]", RETURNED_FLAG = "[a run took this before you and ended without acting on it or a handoff note: check what was done, then handle it]", BRIEF_MARK = "[brief from the sb server]";
export const eventIdMark = (id: string) => ` [event id: ${id}]`;
/** Read only the first line. Old session entries have no suffix. */
export const eventMarker = (line = "") => line.replace(/ \[event id: [0-9a-f]{16}\]$/, "");

/** The flag line after the marker, when the line is one: a reader shows it as a flag of its own, never as the first line of the body (a header there would not be read, MIDRUN-F007). */
export const flagOf = (line: string | undefined): "crash" | "returned" | undefined => (line === CRASH_FLAG ? "crash" : line === RETURNED_FLAG ? "returned" : undefined);
/** sb's line before the boss's words that answer a wait (`note` of the event), and the body without it: a reader shows his words alone. */
export const answerLine = (id: string, what: string) => `The boss's answer to wait ${id}${what ? ` (${what})` : ""}:`;
export const ownWords = (lines: string[]) => (/^The boss's answer to wait W\d+(?: \(.*\))?:$/.test(lines[0] ?? "") && lines[1] === "" ? lines.slice(2) : lines);
/** Strip the code-written boss header, crash or return flag and answer line, not words the boss wrote. */
export function bossTurn(text: string | undefined): { body: string; crashed: boolean; returned?: true } | undefined {
	const lines = (text ?? "").split("\n");
	if (eventMarker(lines[0]) !== BOSS_MARK) return undefined;
	const flag = flagOf(lines[1]);
	return { body: ownWords(lines.slice(flag ? 2 : 1)).join("\n"), crashed: flag === "crash", ...(flag === "returned" ? { returned: true as const } : {}) };
}

/**
 * A name from outside the sb server (an intercom sender, a device label) cleaned for a line the server or the GUI writes. An allowlist: terminal escape sequences (7- and 8-bit, finished or not) and controls become spaces, then only
 * letters, digits, spaces and ._-@ are kept (NFC first, so accented letters stay whole); the cut counts code points. Known limits (docs/how-it-works.md): bracket-like letters stay, combining marks go.
 */
export const cleanLabel = (v = "", max = 80) => [...v.replace(/(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]?|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?/g, " ").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").normalize("NFC").replace(/[^\p{L}\p{N}\s._@-]/gu, "").replace(/\s+/g, " ").trim()].slice(0, max).join("");
