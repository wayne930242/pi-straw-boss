import type { OwnerAnswer } from "../owner.ts";

const hhmm = (iso: string, timeZone?: string) => new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, ...(timeZone ? { timeZone } : {}) }).format(new Date(iso));

/** The CLI and `/boss owner`: one line per local observation, followed by gaps in the evidence and peer replies. */
export function ownerLines(a: OwnerAnswer, timeZone?: string): string[] {
	const rows = a.owners.map(o => {
		const state = o.relation === "forwarded" ? "awaiting receipt" : o.state;
		const where = [[o.workspace, o.tab].filter(Boolean).join("/"), state].filter(Boolean).join(", ");
		const todo = o.evidence[0]?.todo;
		const what = [
			todo !== undefined ? `todo #${todo}` : "", o.train ? `train ${o.train}` : "",
			o.app && o.head ? `${o.app}@${o.head}` : "", o.item ? `item ${o.item}` : "", o.device ? `device ${o.device}` : "",
			o.via ? `via ${o.via.map(x => x.slice(0, 8)).join(" ")}` : "", o.taken ? `${o.taken.how} by ${o.taken.by.slice(0, 8)}` : "",
			o.match === "subject" ? "(named in its text)" : "",
		].filter(Boolean).join(" ");
		return `${a.ticket}  ${o.relation.padEnd(9)} ${o.kind} "${o.name ?? o.session?.slice(0, 8) ?? "?"}"${where ? ` (${where})` : ""}${what ? ` ${what}` : ""}${o.since ? ` since ${hhmm(o.since, timeZone)}` : ""}${o.child ? `, child ${o.child.name}${o.child.state ? ` ${o.child.state}` : ""}` : ""}`;
	});
	return [
		...(a.line ? [a.line] : []), ...(rows.length ? rows : [`${a.ticket}: no owner found on this computer`]),
		...(a.partial ? [`partial: ${a.partial.join(", ")} not read whole (unreadable, no answer within 2 s, or past the cap)`] : []),
		...(a.cars ? [`cars: ${a.cars}`] : []), ...(a.net ? [`net: ${a.net}`] : []), ...(a.resend ? [`resend: ${a.resend}`] : []),
		...(a.peers ?? []).map(p => `peer ${p.device}: ${p.hit ? `${p.relation} "${p.name}"` : p.listed ? `on the list of "${p.listed}", not claimed` : "no owner"}`),
		...(a.unknown ?? []).map(u => `unknown: ${u.device} (${u.why})`),
	];
}
