import type { Item, Todo } from "../src/items.ts";
import type { Mark } from "../src/netdata.ts";
import type { Net, Unit } from "../src/contracts/snapshot.ts";
import type { Rest } from "../src/rest.ts";

// `?ade` in the demo (docs/specs/2026-12-24-ade.md): one more project whose agents stand still in what the other views never show at rest: one that an error stopped, one near the point where pi compacts, whose log has an edit's diff,
// one that finished just now, with a question behind it and three subagents that ended (an hour ago, a minute ago, now), and one that goes on in a new session every 30 seconds (`?ade=<seconds>` sets another time), two seconds after the one before has left, as a rotation does.
// Its five plain terminals: three with nothing running, which close by the page's own button (one is told that vim has started meanwhile), and two with something running, which have none.
// `?ade&rest` adds two projects whose agents each rest for another reason, and two that ask him something, so that more stand in 要你處理 than it shows.
const NEAR = { ctx: 170_000, at: 183_616 }, GAP_MS = 2000, HAND = "ade/hand";
export const isAde = (key: string) => key.startsWith("ade/");

const main = (key: string, name: string, mark: Mark, over: Partial<Unit> = {}): Unit => ({ id: key, key, control: true, name, role: "main", mark, subs: [], ...over });
const DIFF = [" 40 export function toCents(value: number) {", "-41   return Math.round(value * 100);", "+41   return Math.sign(value) * Math.round(Math.abs(value) * 100);", " 42 }", ...Array.from({ length: 24 }, (_, i) => `+${43 + i} // credit note case ${i + 1}: the sum is rounded once, after the tax`)].join("\n");

export function adeFromUrl(net: Net, change: (edit: (net: Net) => void) => void, search = location.search) {
	const asked = new URLSearchParams(search).get("ade");
	if (asked === null) return;
	net.bases.push({ id: "wade", label: "Canal Site", mark: "error", tower: null, outposts: [], outside: [], tabs: [{ id: "wade:t1", label: "canal", units: [
		main("ade/error", "stopped-main", "error", { since: Date.now() - 3 * MIN }), main("ade/near", "full-main", "idle", { compact: { at: NEAR.at } }), main(HAND, "handover-main", "idle"),
	] }] });
	(net.plain ??= []).push(...["canal", "notes", "scratch", "dev server", "database"].map((name, i) => ({ id: `wade-${name}`, ws: "wade", name, dir: "~/work/canal", ...(i < 3 ? { idle: true as const } : {}) })));
	const real = globalThis.fetch;
	globalThis.fetch = async (input, init) => {
		if (!String(input).endsWith("api/close/plain")) return real(input, init);
		await new Promise((done) => setTimeout(done, 700));
		const { ids } = JSON.parse(String(init!.body)) as { ids: string[] }, stayed = ids.filter((id) => id === "wade-scratch").map((id) => ({ id, error: "running", program: "vim" })), closed = ids.filter((id) => id !== "wade-scratch");
		change((n) => void (n.plain = n.plain?.filter((p) => !closed.includes(p.id)).map((p) => (ids.includes(p.id) ? { ...p, idle: undefined } : p))));
		return new Response(JSON.stringify({ closed, stayed }), { status: closed.length ? 200 : 409, headers: { "content-type": "application/json" } });
	};
	if (new URLSearchParams(search).has("rest")) net.bases.push(...rests(Date.now()));
	if (new URLSearchParams(search).has("away")) net.away = putAside(Date.now());
	const now = Date.now(), over = (key: string, name: string, ago: number): Unit => ({ ...main(`ade/done/${key}`, name, "done"), role: "subagent", ended: true, endedAt: now - ago });
	net.bases.at(-1)!.tabs[0]!.units.unshift(main("ade/done", "finished-main", "done", { since: now, subs: [over("old", "ended-an-hour-ago", 3_600_000), over("mid", "ended-a-minute-ago", 60_000), over("new", "ended-now", 0)] }));
	const units = (n: Net) => n.bases.find((b) => b.id === "wade")!.tabs[0]!.units;
	let step = 0, key = HAND;
	setInterval(() => {
		const from = key;
		key = `${HAND}-${++step}`;
		change((n) => units(n).pop());
		setTimeout(() => change((n) => units(n).push(main(key, "handover-main", "idle", { agent: HAND, step, from }))), GAP_MS);
	}, (Number(asked) || 30) * 1000);
}

const MIN = 60_000, REST = "ade/rest/";
/** One agent for each reason to rest, and the cases the list leaves blank. */
function rests(now: number): Net["bases"] {
	const at = (h: number, days = 0) => new Date(now).setHours(h + days * 24, 0, 0, 0), one = (key: string, name: string, rest?: Rest, over: Partial<Unit> = {}) => main(REST + key, name, "idle", { ...(rest ? { rest } : {}), ...over });
	const watching = (key: string, name: string, what: string, rest: Rest) => one(key, name, rest, { mark: "commanding", monitors: [{ id: "1", what, status: "running", lines: 3, at: now - 28 * MIN }] });
	const base = (id: string, label: string, units: Unit[]): Net["bases"][number] => ({ id, label, mark: "idle", tower: null, outposts: [], outside: [], tabs: [{ id: `${id}:t1`, label: "work", units }] });
	const asking = (key: string, name: string, ago: number, header: string, question: string, options: string[]) => {
		const form = { question, options: options.map((title) => ({ title })), multiple: false, freeform: true }; // `answer` is what the page answers with; `ask` what it reads where it cannot
		return one(key, name, undefined, { mark: "waiting", since: now - ago * MIN, pending: { callId: `${REST}${key}/ask`, tool: "ask_user_question", ask: form, answer: { dialog: `d-${key}`, digest: "0".repeat(64), cancel: true, questions: [{ header, ...form }] } } });
	};
	const kid = one("images/convert", "convert-old-images", { why: "stopped", end: now - 22 * MIN, n: 2 }, { role: "subagent" });
	return [
		base("wrest", "Rest Harbor", [
			asking("dupes", "vendor-duplicates", 21, "Duplicates", "Delete the 17 that the merge left over?", ["Delete them", "Keep them"]), asking("release", "rounding-release", 6, "Release", "When should this fix go out?", ["Tonight 22:00", "Tomorrow 08:00", "Not yet"]),
			one("refund", "refund-entered-twice", { why: "stopped", end: now - 14 * MIN, n: 3 }), watching("merge", "merge-test", "Linux and Windows tests", { why: "watch", at: at(23) }), one("resend", "resend-queue", { why: "wake", at: at(23) }),
			one("soon", "stops-in-a-minute", { why: "stopped", end: now - 4 * MIN, n: 2 }), one("checkout", "checkout-check", { why: "line", who: "test machine", n: 3 }), one("login", "login-page", { why: "wait", who: "refund-entered-twice", key: `${REST}refund` }),
			one("images", "home-images-load-slowly", { why: "wait", who: kid.name, key: kid.key }, { mark: "commanding", subs: [kid, main(`${REST}images/measure`, "measure-load-time", "working", { role: "subagent" })] }),
		]),
		base("wrest2", "Rest Orchard", [
			one("prices", "price-list-check", { why: "stopped", end: now - 41 * MIN, n: 1 }), one("nightly", "nightly-import", { why: "wake", at: at(9, 1) }), one("vendor", "clean-up-the-duplicate-vendors", { why: "wait", who: "the new database" }), one("limit", "over-its-limit", { why: "wake", at: at(23), quota: true }),
			one("turn", "on-the-test-machine", { why: "using", who: "test machine" }), one("fields", "report-fields", { why: "none" }), one("titles", "older-session"), one("export", "ledger-export", undefined, { mark: "working", since: now - 2 * MIN }),
		]),
	];
}
/** `?ade&away`: mains sb put away, two of which take somebody, and a tab that closed by itself. */
function putAside(now: number): NonNullable<Net["away"]> {
	const one = (session: string, project: string, why: string, hours: number, more: object = {}) => ({ kind: "parked" as const, state: "waits" as const, session: `${REST}${session}`, name: session, project, workspace: "wade", since: now - 300 * MIN, why, until: now + hours * 60 * MIN, status: "waiting" as const, ...more });
	return { room: 1, next: now + 120 * MIN, rows: [one("refund-tests", "Harbor API", "the test run", 1, { status: "red" }), one("month-end", "Harbor API", "Monday's export", 2), one("order-import", "Orchard Data", "the supplier's file", 30)],
		needs: [one("tax-table", "Harbor API", "the new tax table", 1, { state: "failed", status: "failed", error: "its folder is gone", command: "pi --session demo.jsonl" }), one("price-date", "Orchard Data", "your answer", 9, { state: "boss", need: "From which date do the new prices count?" }), one("stock-count", "Harbor API", "the night import", -1, { state: "overdue", overdue: now - 60 * MIN, critical: true })],
		closed: [{ kind: "closed", session: `${REST}login-copy`, name: "login-copy", project: "Lighthouse Web", workspace: "wade", why: "", at: now - 1200 * MIN }] };
}
/** The todos of one that rests, or undefined for any other session. */
export function adeTodos(key: string): Todo[] | undefined {
	if (!key.startsWith(REST)) return undefined;
	const open = (id: number, subject: string, more: Partial<Todo> = {}): Todo => ({ id, subject, status: "pending", ...more });
	if (/fields|titles/.test(key)) return [];
	return [open(1, "Find out why it is entered twice", { status: "completed" }), open(2, "Use the refund's number to drop the second notice"), open(3, "Test the same notice sent twice"), open(4, "List the 17 that are in twice, with their amounts"), open(5, "Clear the 17 duplicates", { waitsOn: "the list from customer service" }), open(6, "Merge into the main line", { waitsOn: "refund-entered-twice" }), open(7, "Write the note for the customers", { blockedBy: [5] })];
}

/** The log of one of them, or undefined for any other session. */
export function adeHistory(key: string): Item[] | undefined {
	if (!isAde(key)) return;
	const at = (n: number) => new Date(Date.UTC(2026, 9, 17, 8, n)).toISOString();
	const said = (n: number, text: string, more: Partial<Item> = {}): Item => ({ id: `${key}/a${n}`, kind: "assistant", model: "harbor-1", at: at(n), text, ...more });
	const asked: Item = { id: `${key}/u1`, kind: "user", at: at(0), text: "Round the credit notes once, after the tax." };
	if (key.startsWith(REST)) return [{ ...asked, text: "Clean up what was entered twice, and say what you need from me." }, said(1, "I compared the two ledgers. 17 entries are in twice after the merge.")];
	if (key === "ade/error") return [asked, said(1, "I am reading the ledger first."), said(2, "", { stop: "error", error: "529 overloaded_error: the provider is overloaded" })];
	if (key === "ade/done") {
		const about = Array.from({ length: 18 }, (_, i) => `${i + 1}. Case ${i + 1}: the credit note is rounded ${i % 2 ? "with its invoice" : "on its own"}.`).join("\n");
		return [asked, said(1, `There are 18 cases, and two ways to round them:\n\n${about}`), said(2, "", { tools: [{ id: "ade-ask", name: "ask_user_question", summary: "Rounding", args: "{}" }] }), { id: `${key}/r1`, kind: "result", callId: "ade-ask", name: "ask_user_question", isError: false, text: "On its own", bytes: 10, at: at(3) }, said(4, "Done: each credit note is rounded on its own.")];
	}
	if (key !== "ade/near") return [asked, said(1, `This is session ${Number(key.slice(HAND.length + 1)) + 1} of the same agent. Type in the box and wait: what you type comes along into the next one.`)];
	const call = { id: "ade-edit", name: "edit", summary: "billing/ledger.ts", args: JSON.stringify({ path: "billing/ledger.ts" }) };
	return [asked, said(1, "The sign was lost in the rounding.", { tools: [call] }), { id: `${key}/r1`, kind: "result", callId: call.id, name: call.name, isError: false, text: "Edited billing/ledger.ts", bytes: 24, at: at(1), diff: DIFF, edits: [25, 1] }, said(2, "Credit notes are rounded once now, and 24 cases hold it.", { ctx: NEAR.ctx })];
}
