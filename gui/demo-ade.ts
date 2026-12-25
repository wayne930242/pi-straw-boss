import type { Item } from "../src/items.ts";
import type { Mark } from "../src/netdata.ts";
import type { Net, Unit } from "../src/contracts/snapshot.ts";

// `?ade` in the demo (docs/specs/2026-12-24-ade.md): one more project whose three agents stand still in what the other views never show at rest: one that an error stopped, one near the point where pi compacts, whose log has an edit's diff,
// and one that goes on in a new session every 30 seconds (`?ade=<seconds>` sets another time), two seconds after the one before has left, as a rotation does.
const NEAR = { ctx: 170_000, at: 183_616 }, GAP_MS = 2000, HAND = "ade/hand";
export const isAde = (key: string) => key.startsWith("ade/");

const main = (key: string, name: string, mark: Mark, over: Partial<Unit> = {}): Unit => ({ id: key, key, control: true, name, role: "main", mark, subs: [], ...over });
const DIFF = [" 40 export function toCents(value: number) {", "-41   return Math.round(value * 100);", "+41   return Math.sign(value) * Math.round(Math.abs(value) * 100);", " 42 }", ...Array.from({ length: 24 }, (_, i) => `+${43 + i} // credit note case ${i + 1}: the sum is rounded once, after the tax`)].join("\n");

export function adeFromUrl(net: Net, change: (edit: (net: Net) => void) => void, search = location.search) {
	const asked = new URLSearchParams(search).get("ade");
	if (asked === null) return;
	net.bases.push({ id: "wade", label: "Canal Site", mark: "error", tower: null, outposts: [], outside: [], tabs: [{ id: "wade:t1", label: "canal", units: [
		main("ade/error", "stopped-main", "error"), main("ade/near", "full-main", "idle", { compact: { at: NEAR.at } }), main(HAND, "handover-main", "idle"),
	] }] });
	const units = (n: Net) => n.bases.find((b) => b.id === "wade")!.tabs[0]!.units;
	let step = 0, key = HAND;
	setInterval(() => {
		const from = key;
		key = `${HAND}-${++step}`;
		change((n) => units(n).pop());
		setTimeout(() => change((n) => units(n).push(main(key, "handover-main", "idle", { agent: HAND, step, from }))), GAP_MS);
	}, (Number(asked) || 30) * 1000);
}

/** The log of one of them, or undefined for any other session. */
export function adeHistory(key: string): Item[] | undefined {
	if (!isAde(key)) return;
	const at = (n: number) => new Date(Date.UTC(2026, 9, 17, 8, n)).toISOString();
	const said = (n: number, text: string, more: Partial<Item> = {}): Item => ({ id: `${key}/a${n}`, kind: "assistant", model: "harbor-1", at: at(n), text, ...more });
	const asked: Item = { id: `${key}/u1`, kind: "user", at: at(0), text: "Round the credit notes once, after the tax." };
	if (key === "ade/error") return [asked, said(1, "I am reading the ledger first."), said(2, "", { stop: "error", error: "529 overloaded_error: the provider is overloaded" })];
	if (key !== "ade/near") return [asked, said(1, `This is session ${Number(key.slice(HAND.length + 1)) + 1} of the same agent. Type in the box and wait: what you type comes along into the next one.`)];
	const call = { id: "ade-edit", name: "edit", summary: "billing/ledger.ts", args: JSON.stringify({ path: "billing/ledger.ts" }) };
	return [asked, said(1, "The sign was lost in the rounding.", { tools: [call] }), { id: `${key}/r1`, kind: "result", callId: call.id, name: call.name, isError: false, text: "Edited billing/ledger.ts", bytes: 24, at: at(1), diff: DIFF, edits: [25, 1] }, said(2, "Credit notes are rounded once now, and 24 cases hold it.", { ctx: NEAR.ctx })];
}
