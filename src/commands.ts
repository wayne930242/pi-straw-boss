import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { PI_COMMANDS } from "./picommands.ts";

// Slash command completion for the composer: the server asks a session's bridge which of its commands (extension commands, prompt templates,
// and skills, as pi.getCommands() lists them, and pi's built-ins of picommands.ts when the server asks for them) match what is typed after
// the `/`, or are the ones the page's row names. The bridge filters, so a message carries at most MAX_COMMANDS entries with a description, each cut to MAX_DESCRIPTION_BYTES on the wire, which keeps it under the broker's 16 KB.

export const MAX_COMMANDS = 30, MAX_PREFIX = 64, MAX_NAMES = 8;
const MAX_DESCRIPTION = 160, MAX_DESCRIPTION_BYTES = 240, SOURCES = ["extension", "prompt", "skill"];
export interface Cmd { name: string; source: "extension" | "prompt" | "skill" | "builtin"; description?: string }
/** What else a list is asked for: the built-ins (`true` on the wire; their names here), and only the commands of these names. */
export interface Ask { builtins?: boolean; names?: string[] }
/** A description's start, in whole characters, within both limits; its bytes are counted as JSON writes them. */
function clip(text: string): string {
	const chars = [...text.slice(0, MAX_DESCRIPTION).replace(/[\uD800-\uDBFF]$/, "")], bytes = () => new TextEncoder().encode(JSON.stringify(chars.join(""))).length;
	while (bytes() > MAX_DESCRIPTION_BYTES) chars.pop();
	return chars.join("");
}
/** `names` of a request, in shape. */
export const namesOk = (v: unknown): v is string[] => Array.isArray(v) && v.length <= MAX_NAMES && v.every((n) => typeof n === "string" && n.length <= 128);

/** The built-ins first, in their table's order, then by name. */
const own = (c: Cmd) => Number(c.source !== "builtin"), byName = (a: Cmd, b: Cmd) => own(a) - own(b) || own(a) * a.name.localeCompare(b.name);
/** The session's commands whose name starts with `prefix`, then those that only contain it, each group the built-ins first and then by name, at most MAX_COMMANDS beside the built-ins. */
export function listCommands(pi: Pick<ExtensionAPI, "getCommands">, prefix: string, { builtins = [], names }: { builtins?: string[]; names?: string[] } = {}): Cmd[] {
	let all: Cmd[] = builtins.map((name) => ({ name, source: "builtin" }));
	try {
		all.push(...pi.getCommands().filter((c) => !builtins.includes(c.name)).map((c): Cmd => ({ name: c.name, source: c.source, ...(c.description ? { description: clip(c.description) } : {}) }))); // pi takes its own command first
	} catch {} // a pi without the API lists none of these
	if (names) all = all.filter((c) => names.includes(c.name));
	const p = prefix.toLowerCase(), name = (c: Cmd) => c.name.toLowerCase();
	const starts = all.filter((c) => name(c).startsWith(p)).sort(byName), has = all.filter((c) => !name(c).startsWith(p) && name(c).includes(p)).sort(byName);
	let room = MAX_COMMANDS;
	return [...starts, ...has].filter((c) => c.source === "builtin" || room-- > 0);
}

/** A bridge's list as the server takes it: every entry in shape, or nothing. */
export function checkCommands(raw: unknown): Cmd[] | undefined {
	if (!Array.isArray(raw) || raw.length > MAX_COMMANDS + Object.keys(PI_COMMANDS).length || raw.filter((c) => c?.source !== "builtin").length > MAX_COMMANDS) return;
	const ok = (c: Record<string, unknown>) => typeof c?.name === "string" && c.name.length > 0 && c.name.length <= 128 && !/\s/.test(c.name) && (SOURCES.includes(c.source as string) || (c.source === "builtin" && Object.hasOwn(PI_COMMANDS, c.name))) && (c.description === undefined || (typeof c.description === "string" && c.description.length <= MAX_DESCRIPTION));
	return raw.every(ok) ? raw.map(({ name, source, description }: Cmd) => ({ name, source, ...(description ? { description } : {}) })) : undefined;
}
