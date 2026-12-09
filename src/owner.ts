import { clean } from "./boardtext.ts";
import { ticketField } from "./boardticket.ts";
import { nameKey } from "./capacity.ts";

// Who owns ticket X now (docs/specs/2026-12-09-owner-lookup.md): the pure core. The sources (ownersources.ts) turn what each knows of the ticket into hits; this module matches an id, maps each session a hit names to the head
// of its lineage, joins the live mains of the net's look, orders the hits doing, waiting, ended, and says when two live mains do one ticket. It reads no file and asks nothing.

export type Kind = "main" | "train" | "integrator" | "car" | "pool" | "job" | "closeout";
export type Relation = "doing" | "next" | "done" | "forwarded" | "waiting" | "riding" | "landed" | "returned" | "dropped" | "open" | "claimed" | "sent" | "owes";
/** `ticket`: the recorded id is the ticket; `subject`: the id is a whole token of a todo's subject, a plan node, an item or an owed reply's first words (weaker, and labelled so). */
export type Match = "ticket" | "subject";
export type Evidence = { source: string } & Record<string, string | number | boolean | undefined>;
/** One source's sighting of the ticket. `session` is the id the source names, before its lineage; `at` epoch ms of `since`. */
export interface Hit {
	kind: Kind; relation: Relation; match: Match; session?: string; name?: string; workspace?: string; tab?: string; device?: string; state?: string; at?: number;
	child?: { name: string; state?: string }; train?: string; app?: string; head?: string; item?: string; taken?: { how: string; by: string; at: string }; evidence: Evidence[];
}
export interface Owner extends Omit<Hit, "at"> { via?: string[]; since?: string }
/** A live main of the net's look, by session: its name, workspace and tab labels, its state, and the subagents of its pane that run. */
export interface Live { name: string; state: string; workspace?: string; tab?: string; workers?: string[] }
export interface OwnerAnswer { ticket: string; at: string; conflict: boolean; line?: string; owners: Owner[]; unknown?: { device: string; why: string }[]; partial?: string[]; cars?: string; net?: string }

export const TICKET_FORM = "a ticket id is 1 to 40 letters, digits and _ # . / - (such as ABC-123 or acme/web#42)";
const fold = (id: string) => id.toLowerCase();
/** A recorded id as it is compared: ticketField's form, case folded; nothing else is rewritten (`#92` and `acme#92` stay two ids). */
export const ticketKey = (raw: unknown): string | undefined => ((t) => (t ? fold(t) : undefined))(ticketField(raw).ticket);
export const sameTicket = (recorded: unknown, key: string) => ticketKey(recorded) === fold(key);
/** The query: the id as asked and its key, or why it is refused. */
export function ownerQuery(raw: unknown): { ticket: string; key: string } | { refusal: string } {
	const ticket = ticketField(raw).ticket;
	return ticket ? { ticket, key: fold(ticket) } : { refusal: `Not a ticket id: ${TICKET_FORM}.` };
}
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const tokens = new Map<string, RegExp>();
/** Whether `key` stands in `text` as a whole token: no id character before it, and none after it but a `.` or `/` that ends a sentence or a path. */
export function tokenIn(text: unknown, key: string): boolean {
	if (typeof text !== "string" || !key) return false;
	let re = tokens.get(key);
	if (!re) tokens.set(key, (re = new RegExp(`(?<![A-Za-z0-9_#./-])${escape(key)}(?![A-Za-z0-9_#-]|[./][A-Za-z0-9_])`, "iu")));
	if (tokens.size > 64) tokens.clear();
	return re.test(text);
}

const RANK: Record<Relation, number> = { doing: 0, riding: 1, next: 2, waiting: 3, claimed: 4, forwarded: 5, owes: 6, sent: 7, open: 8, done: 9, landed: 10, returned: 11, dropped: 12 };
const ENDED = new Set<Relation>(["done", "landed", "returned", "dropped"]);
const gone = (state: string | undefined) => state === "dead" || state === "closed";
/** 0 doing (an in-progress todo of a main that lives, a car on a train), 1 waiting, 2 ended (a done todo, a car that ended, a close-out). */
const group = (o: Owner) => (o.kind === "closeout" || ENDED.has(o.relation) ? 2 : (o.relation === "doing" || o.relation === "riding") && !gone(o.state) ? 0 : 1);
const iso = (ms: number) => new Date(ms).toISOString();

/**
 * The answer: each hit's session mapped to its lineage head (`via` the ids before it), a main's (or a close-out's) liveness from the look (a main it does not show is `dead`; none when there is no look), every hit listed in order, and
 * `conflict` when two live mains hold the ticket in progress by its own id.
 */
export function ownersOf(o: { ticket: string; at: number; hits: readonly Hit[]; lineage(session: string): string[]; live?: ReadonlyMap<string, Live> }): OwnerAnswer {
	const owners = o.hits.map(({ at, ...h }, i): Owner & { i: number } => {
		const chain = h.session ? o.lineage(h.session) : [], session = chain.at(-1) ?? h.session, via = chain.length > 1 ? chain.slice(0, -1) : undefined, live = session ? o.live?.get(session) : undefined;
		const named = live && (h.kind === "main" || h.kind === "closeout" || !h.name) ? { name: clean(live.name, 40), ...(live.workspace ? { workspace: clean(live.workspace, 40) } : {}), ...(live.tab ? { tab: clean(live.tab, 40) } : {}) } : {};
		const state = (h.kind === "main" || h.kind === "closeout") && o.live ? (live ? live.state : h.kind === "main" ? "dead" : "closed") : h.state;
		const child = h.child && live ? { ...h.child, ...(live.workers?.some((w) => nameKey(w) === nameKey(h.child!.name)) ? { state: "running" } : {}) } : h.child;
		return { ...h, ...(session ? { session } : {}), ...(via ? { via } : {}), ...named, ...(state ? { state } : {}), ...(child ? { child } : {}), ...(at !== undefined ? { since: iso(at) } : {}), i };
	});
	owners.sort((a, b) => group(a) - group(b) || RANK[a.relation] - RANK[b.relation] || (a.match === b.match ? 0 : a.match === "ticket" ? -1 : 1) || a.i - b.i);
	const doing = new Set(owners.filter((x) => x.kind === "main" && x.relation === "doing" && x.match === "ticket" && x.session && o.live?.has(x.session)).map((x) => x.session));
	const conflict = doing.size > 1;
	return { ticket: o.ticket, at: iso(o.at), conflict, ...(conflict ? { line: `conflict: ${doing.size} live mains have ${o.ticket} in progress (${[...doing].map((s) => s!.slice(0, 8)).join(", ")}); one of them should hand it over or drop it` } : {}), owners: owners.map(({ i: _i, ...x }) => x) };
}

const hhmm = (iso: string, timeZone?: string) => new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, ...(timeZone ? { timeZone } : {}) }).format(new Date(iso));
/** The CLI's and `/boss owner`'s lines: one per owner (`ABC-42  doing     main "box2 api" (api/main, working) todo #14 since 07:12, child w running`) in local time, then what the answer could not see. */
export function ownerLines(a: OwnerAnswer, timeZone?: string): string[] {
	const rows = a.owners.map((o) => {
		const where = [[o.workspace, o.tab].filter(Boolean).join("/"), o.state].filter(Boolean).join(", "), e = o.evidence[0] ?? { source: "" };
		const what = [e.todo !== undefined ? `todo #${e.todo}` : "", o.train ? `train ${o.train}` : "", o.item ? `item ${o.item}` : "", o.device ? `device ${o.device}` : "", o.via ? `via ${o.via.map((x) => x.slice(0, 8)).join(" ")}` : "", o.taken ? `${o.taken.how} by ${o.taken.by.slice(0, 8)}` : "", o.match === "subject" ? "(named in its text)" : ""].filter(Boolean).join(" ");
		return `${a.ticket}  ${o.relation.padEnd(9)} ${o.kind} "${o.name ?? o.session?.slice(0, 8) ?? "?"}"${where ? ` (${where})` : ""}${what ? ` ${what}` : ""}${o.since ? ` since ${hhmm(o.since, timeZone)}` : ""}${o.child ? `, child ${o.child.name}${o.child.state ? ` ${o.child.state}` : ""}` : ""}`;
	});
	return [...(a.line ? [a.line] : []), ...(rows.length ? rows : [`${a.ticket}: no owner found on this computer`]), ...(a.partial ? [`partial: ${a.partial.join(", ")} not read whole (no answer within 2 s, or past the cap)`] : []), ...(a.cars ? [`cars: ${a.cars}`] : []), ...(a.net ? [`net: ${a.net}`] : []), ...(a.unknown ?? []).map((u) => `unknown: ${u.device} (${u.why})`)];
}
