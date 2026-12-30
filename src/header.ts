// The line that opens every message Straw Boss sends through intercom for a session (call_tower, boss_broadcast, tower_send, a handoff). The code
// writes it, never the model, so a receiver can tell from the line alone who sent the message and in what role, what kind of message it is, who else
// got it, and whether the sender waits for a reply. The line is one the sender's own fields make up:
//   [straw net from=<name> id=<session id> role=<tower|main|member|train|session> [head=yes] workspace=<label> kind=<kind> scope=<scope> to=<recipients> reply=<expected|none> [why=<why>]] <message>
// A message that came over Straw Link adds the verified sender after the workspace (docs/specs/2026-10-25-straw-link.md, Header):
//   … workspace=<label> remote=<device label> device=<short id> team=<team> verified=yes kind=tower_send …

import { restrictLabel } from "./link/text.ts";

export type Kind = "call_tower" | "call_peer" | "broadcast" | "tower_send" | "tower_reply" | "handoff" | "link_reply" | "wait_card" | "car_notice" | "board_clear" | "auto_notice" | "review_notice" | "capacity_notice" | "capacity_grant" | "line_notice" | "wait_parked" | "wait_returned" | "watch_report" | "link_wait" | "link_wait_state" | "link_notice" | "box_report" | "link_job" | "evidence_request" | "dispatch";
/** The roles a joined session publishes in its pane's `sb_role` token, and so the roles a header names (`train`: the worker the tower opened for an integrator's manifest). */
export const ROLE_WORDS = ["tower", "main", "member", "train"] as const;
/** `session` is a pi session that did not join the net (a scope `all` broadcast reaches it). `head`: the tower of the head workspace. */
export interface Party { name: string; id: string; role: (typeof ROLE_WORDS)[number] | "session"; head?: boolean; workspace?: string }
/** Why a main calls the tower (D19): a finished milestone, before it touches something shared, blocked, or (docs/specs/2026-11-30-topic-mains.md) work outside its topic that it hands to the tower to route. `unspecified` is a caller that gave none. The code writes it from this set, so the tower reads the reason from the line, not from the message. */
export const WHYS = ["milestone", "shared", "blocked", "route", "fork"] as const;
export type Why = (typeof WHYS)[number] | "unspecified";
const WHY = new Set<string>([...WHYS, "unspecified"]);
/** The tower identity a `link_reply` was asked through (`for=`), written by the code from the ask the server recorded. */
const FOR = /^[A-Za-z0-9_.:-]{1,80}$/;
/** The verified sender of a message that came over Straw Link: its device label and short id from the roster, and the team. */
export interface Remote { device: string; short: string; team: string }
/** `origin`: `remote:<device id>` on a message a tower sent to a local session during a Straw Link remote turn, so its receiver knows a peer's text started it. */
export interface Stamp { from: Party; kind: Kind; scope: string; to: Party[]; reply: boolean; remote?: Remote; origin?: string; /** The ask id the message carries (a `tower` with `awaitsReply`): an ally run answers it with `inReplyTo`. */ asks?: string; /** A `link_reply` for a main: the tower identity that asked on its behalf. */ for?: string; /** A `call_tower`: why the main calls. */ why?: Why; /** The head tower's forward: the ask it opened (`H12`), and `boss:<event id>` when the boss's own turn made it. */ ask?: string; relay?: string; /** A tower's answer to the head's ask. */ inReplyTo?: string; /** A `wait_card`: the wait the boss pressed a card of (`W9`). */ wait?: string; /** A link wait (docs/specs/2026-11-21-box-mac-waits.md): the teammate device a code-written `link_wait`, `link_wait_state`, or `link_notice` line is about (`remote=`, `device=`; no `verified=`, since no peer wrote it). */ peer?: { label: string; short: string }; /** A main's `call_tower` that waits on a teammate device (§2.1): its short id, the owner and what, from the call's own fields; `cancel` withdraws the open wait to it. */ waitsOn?: { short: string; owner?: string; what?: string; cancel?: true }; /** A tower's forward of a car slip: the id of the `call_tower` event it came in and the session id that sent it (docs/specs/2026-11-07-train-workers.md §5.5); the code writes both from the event it recorded, and they go together. */ fwd?: string; fwdFrom?: string; /** A main's code-written handover notice (tools.ts, closemain.ts `handedNotice`): its successor's session id, which the tower's gate queues as an event (quiet-F007). */ handedTo?: string; /** A `call_tower` milestone of a main that wrapped and closes its own pane (wrapup.ts): the gate records it and wakes no run. */ wrapped?: true; /** The delivery id of a send that settles a tower's event: a receiver keeps one message per sender and id (docs/specs/2026-11-29-tower-delivery.md, (b)). */ dlv?: string; /** A `route` call: the repository or app the work is in (a path or a repository name), which the tower's gate matches with the mains' topics. */ route?: string; /** A tower's dispatch offer (docs/specs/2026-12-11-tower-dispatch.md §5): the pool item it offers; sb's code alone writes it. */ item?: string; /** A fork (docs/specs/2026-11-30-boss-fork.md): its id, the new main's reserved session id, on its `why=fork` request and on the new main's `why=milestone` of the import; sb's code alone writes either. */ fork?: string }
const ORIGIN = /^remote:[a-z2-7]{26}$/;
/** A remote sender's `id=`: never a session id of this machine, so a reply cannot be aimed at a local session by a remote's choice. */
export const REMOTE_ID = /^link:[a-z2-7]{26}$/;

/** Control characters and runs of whitespace become one space, so a name cannot start a second line or a second field. */
export const clean = (text: string) => text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim();
const quote = (value: string) => (/[\s"\]=;]/.test(clean(value)) ? `"${clean(value).replace(/"/g, "'")}"` : clean(value));
const roleOf = (p: Party) => (p.head ? "head tower" : p.role);
/** A header names at most this many recipients, then how many more there are (a scope `all` broadcast can reach every session on the machine). */
const MAX_NAMED = 20;
const recipient = (p: Party) => `${clean(p.name)} (${roleOf(p)}${p.workspace ? ` of ${clean(p.workspace)}` : ""})`;

const FWD = /^[0-9a-f]{16}$/, FWD_FROM = /^[A-Za-z0-9_.:@-]{1,128}$/;
const WAIT = /^[WL]\d{1,6}$/, HEAD_ASK = /^H\d{1,6}$/, RELAY = /^boss:[A-Za-z0-9_.-]{1,80}$/;
export function header({ from, kind, scope, to, reply, remote, origin, asks, for: asked, why, ask, relay, inReplyTo, wait, fwd, fwdFrom, peer, waitsOn, handedTo, dlv, route, fork, item, wrapped }: Stamp): string {
	if ((peer && !/^[a-z2-7]{6}$/.test(peer.short)) || (waitsOn && !/^[a-z2-7]{6}$/.test(waitsOn.short))) throw new Error("A teammate device is named by its short id");
	if ((fwd === undefined) !== (fwdFrom === undefined)) throw new Error("A forward names both the event it came in and its sender");
	if (fwd !== undefined && !FWD.test(fwd)) throw new Error("A forward is the 16-hex id of the call_tower event it came in");
	if (fwdFrom !== undefined && !FWD_FROM.test(fwdFrom)) throw new Error("A forward names its sender by session id");
	if (handedTo !== undefined && !FWD_FROM.test(handedTo)) throw new Error("A handover names its successor by session id");
	if (dlv !== undefined && !FWD.test(dlv)) throw new Error("A delivery id is 16 hex");
	if ((item !== undefined) !== (kind === "dispatch") || (item !== undefined && !/^p_[a-z2-7]{10}$/.test(item))) throw new Error("A dispatch offer names its pool item, and only a dispatch offer does");
	if (wait !== undefined && !WAIT.test(wait)) throw new Error("A wait is W and its number");
	if (ask !== undefined && !HEAD_ASK.test(ask)) throw new Error("A head ask id is H and a number");
	if (inReplyTo !== undefined && !HEAD_ASK.test(inReplyTo)) throw new Error("An in-reply-to is the head's ask id, H and a number");
	if (relay !== undefined && !RELAY.test(relay)) throw new Error("A relay is boss: and an event id");
	if (why !== undefined && !WHY.has(why)) throw new Error("why is milestone, shared, blocked, route, fork, or unspecified");
	if ((why === "fork" && fork === undefined) || (fork !== undefined && ((why !== "fork" && why !== "milestone") || !FWD_FROM.test(fork)))) throw new Error("A fork call names its fork by the new main's session id, and only a fork call or its import's milestone does");
	if ((route !== undefined) !== (why === "route")) throw new Error("A route call names the repository its work is in, and only a route call does");
	if (route !== undefined && (!route.trim() || route.length > 300 || /[\u0000-\u001f\u007f-\u009f]/.test(route))) throw new Error("A route is a path or a repository name of 1 to 300 characters");
	if (asked !== undefined && !FOR.test(asked)) throw new Error("A link_reply names the tower that asked by its identity");
	if (origin !== undefined && !ORIGIN.test(origin)) throw new Error("A remote origin is remote: and a link device id");
	if (asks !== undefined && !/^[0-9a-f]{32}$/.test(asks)) throw new Error("An ask id is 16 random bytes in hex");
	// A remote header's sender-controlled fields are cut to the label character set and 40 characters here as well as where the link code builds them; the team is this computer's own name for it, so it keeps its characters (80 at most).
	if (remote && (!REMOTE_ID.test(from.id) || !/^[a-z2-7]{6}$/.test(remote.short))) throw new Error("A remote header needs a link device id and a short id");
	const text = (value: string) => (remote ? restrictLabel(value) : value);
	const fields = [
		`from=${quote(text(from.name || from.id))}`, `id=${quote(from.id)}`, `role=${from.role}`, ...(from.head ? ["head=yes"] : []),
		...(from.workspace ? [`workspace=${quote(text(from.workspace))}`] : []),
		...(peer && !remote ? [`remote=${quote(restrictLabel(peer.label))}`, `device=${peer.short}`] : []),
		...(remote ? [`remote=${quote(restrictLabel(remote.device))}`, `device=${remote.short}`, `team=${quote(clean(remote.team).slice(0, 80))}`, "verified=yes"] : []),
		`kind=${kind}`, `scope=${scope}`, `to=${quote([...to.slice(0, MAX_NAMED).map(recipient), ...(to.length > MAX_NAMED ? [`+${to.length - MAX_NAMED} more`] : [])].join("; "))}`, `reply=${reply ? "expected" : "none"}`,
		...(why ? [`why=${why}`] : []),
		...(route !== undefined ? [`route=${quote(route)}`] : []),
		...(fork !== undefined ? [`fork=${fork}`] : []),
		...(waitsOn ? [`waits-on=${waitsOn.short}`, ...(waitsOn.cancel ? ["waits-cancel=yes"] : [...(waitsOn.owner ? [`waits-owner=${quote(waitsOn.owner)}`] : []), `waits-what=${quote(waitsOn.what ?? "")}`])] : []),
		...(origin ? [`origin=${origin}`] : []),
		...(asks ? [`asks=${asks}`] : []),
		...(asked ? [`for=${asked}`] : []),
		...(ask ? [`ask=${ask}`] : []),
		...(relay ? [`relay=${relay}`] : []),
		...(inReplyTo ? [`in-reply-to=${inReplyTo}`] : []),
		...(wait ? [`wait=${wait}`] : []),
		...(fwd !== undefined && fwdFrom !== undefined ? [`fwd=${fwd}`, `fwd-from=${fwdFrom}`] : []),
		...(handedTo ? [`handed-to=${handedTo}`] : []),
		...(item ? [`item=${item}`] : []),
		...(wrapped ? ["wrapped=yes"] : []),
		...(dlv ? [`dlv=${dlv}`] : []),
	];
	return `[straw net ${fields.join(" ")}]`;
}

/** The message under its header. */
export const stamp = (s: Stamp, message: string) => `${header(s)} ${message}`;

export { bodyOf, fieldsOf, withoutField } from "./headerfields.ts";
