import { pairsOf, placeText, withCli } from "./lineops.ts";
import { able, type Entry, type LineLook, lineNames, lineOf, type Past } from "./lines.ts";
import { forecast, heldText, holderText, lineText, pauseText, rangeText, ranOf } from "./linetext.ts";
import { resourcesOf } from "./server/logbook.ts";

// One reading of every line of the computer, and what is made of it: `board_read {only: "lines"}`, the tower's brief, and the answer to a heads-up. The sb server makes the reading once per look (server/linewatch.ts) and hands the
// same one to all; a session, or a server that keeps no watch, makes its own.

export interface LineReading { look: LineLook; /** The runs that ended, read when somebody wants them. */ past(): Past[] }
export const readLines = (stateDir: string, env: NodeJS.ProcessEnv, now?: () => number): LineReading[] => lineNames(stateDir).map((name) => { const line = lineOf(stateDir, name, env, now); return { look: line.look(), past: line.past }; });
const inUse = ({ look: l }: LineReading) => l.holders.length > 0 || l.waiters.length > 0 || l.pause !== undefined || l.lent !== undefined;
const named = (e: Entry) => `«${e.what}» (${e.id}, ${e.name ?? e.session.slice(0, 8)})`;
const pairs = (l: LineLook) => pairsOf(l, resourcesOf).map(({ a, b, why }) => `${l.line}: ${named(a)} and ${named(b)} ${why}`);

/** Section `lines` of the board: each line as `turn list` prints it, and the waiting entries one run could serve. */
export function linesSection(rows: readonly LineReading[], now: number): { lines: string[]; related?: string[] } {
	const related = rows.flatMap((r) => pairs(r.look));
	return { lines: rows.flatMap((r) => lineText(r.look, r.past(), now, ranOf(now)).trimEnd().split("\n")), ...(related.length ? { related } : {}) };
}

/** The rows of the tower's brief: one for each line in use, then the pairs one run could serve, which the tower may suggest. */
export function briefLines(rows: readonly LineReading[], now: number): string[] {
	const used = rows.filter(inUse);
	return [...used.map(({ look: l }) => {
		const times = forecast(l, now, ranOf(now)), wait = l.waiters.map((w) => `«${w.entry.what}»${able(w) ? ((f) => (f ? ` in ${rangeText(f)}` : ""))(times.get(w.entry.id)) : ` (${heldText(w, l, now) ?? "passed over"})`}`);
		return `${l.line}: ${[l.lent, pauseText(l, now), ...l.holders.map((h) => holderText(h, ranOf(now))), ...(wait.length ? [`waiting: ${wait.join(", ")}`] : [])].filter(Boolean).join("; ") || "free"}`;
	}), ...used.flatMap((r) => pairs(r.look)).map((p) => `one run may serve both on ${p} (tower_line suggest; they decide)`)];
}

/** The line a request to the tower names in its first line, `line: box2`. */
export const requestedLine = (text: string, rows: readonly LineReading[]): LineReading | undefined => { const name = /^\s*line:\s*([a-z0-9-]{1,32})\s*(?:\n|$)/.exec(text)?.[1]; return rows.find((r) => r.look.line === name); };
/** The lines a text names: as a resource of the kind heads-ups are compared by (`box2`, `db-main:1433`), or as `line: test` or `database test`. A line may have a common word for its name, and that word alone names nothing. */
export function linesIn(text: string, rows: readonly LineReading[]): LineReading[] {
	const words = new Set(resourcesOf(text)), said = new Set([...text.toLowerCase().matchAll(/\b(?:line|host|server|machine|database|db|port):?\s+([a-z0-9-]+)/g)].map((m) => m[1]!));
	return rows.filter((r) => words.has(r.look.line) || said.has(r.look.line));
}
/** Where a session that is in a line stands there: its turn first. */
function inLine({ look: l }: LineReading, mine: (e: Entry) => boolean, now: number, cli: string): string | undefined {
	const e = l.holders.find((h) => h.entry && mine(h.entry))?.entry ?? l.waiters.find((w) => mine(w.entry))?.entry;
	return e && (e.state === "held" ? `you have the turn on ${l.line}: «${e.what}» (${e.id}).` : e.state === "offered" ? withCli(`your turn on ${l.line} is here: «${e.what}», \`cli.mjs turn start ${e.id}\` takes it.`, cli) : `you are in the line ${l.line} already: «${e.what}» (${e.id}) is ${placeText(l, e.id, now)}.`);
}
/** The answer to a heads-up on resources that have lines, from a session whose entries are `mine`. Nothing is refused. */
export const headsUpText = (rows: readonly LineReading[], mine: (e: Entry) => boolean, now: number, cli: string): string => {
	const places = rows.flatMap((r) => inLine(r, mine, now, cli) ?? []), free = rows.filter((r) => inLine(r, mine, now, cli) === undefined);
	return `sb: ${[...places, ...(free.length ? [joinText(free, now, cli)] : [])].join(" ")} Your heads-up is recorded and nothing is refused.`;
};
const joinText = (rows: readonly LineReading[], now: number, cli: string): string => {
	const names = rows.map((r) => r.look.line), one = names[0]!;
	return `${names.join(" and ")} ${names.length > 1 ? "have lines" : "has a line"}: whoever is next goes when the one before ends, so join it instead of naming a time. A command: \`${cli} turn run --line ${one} --what "…" --est 10-20m -- PROGRAM\` in MonitorCreate; other work: \`${cli} turn join --line ${one} --what "…" --est 10-20m\`, and sb wakes you at your turn. Now: ${briefLines(rows, now).filter((row) => names.some((n) => row.startsWith(`${n}: `))).join(" | ") || `${names.join(" and ")} free`}.`;
};
