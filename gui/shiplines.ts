import { ENTRY_WORDS, SHIP_WORDS, type ShipEntryView, type ShipNet, type ShipPlanView, type ShipPresses, type ShipStop, type ShipTargetView, type ShipTone, type ShipView, type ShipYes, shipCounts, type Words } from "../src/contracts/ship.ts";
import type { Base, Net } from "../src/contracts/snapshot.ts";
import type { Line } from "./adelist.ts";
import type { State } from "./adestate.ts";
import { agentOf } from "./agent.ts";
import { getLocale } from "./paraglide/runtime.js";
import { m } from "./sentences.ts";

// What 上線清單 says outside its page (ship.ts): its row in ADE's list, the word at the agent that handed something over, what waits for him, and the Dashboard's chips. The states and their words are the contract's (src/contracts/ship.ts); here is only how each is drawn.

const DAY = 86_400_000;
/** A state's word in the page's language. */
export const word = (words: Words): string => words[getLocale().startsWith("zh") ? 0 : 1];
/** The icon of a tone; the quiet ones are drawn in grey (ship.css), and 退回 has a drawing of its own on the page. */
export const ICONS: Record<ShipTone, State> = { busy: "busy", line: "line", need: "need", stopped: "stopped", done: "done", "quiet-done": "done", "quiet-back": "idle", "quiet-failed": "error", unknown: "unknown", idle: "idle" };
/** What turns the direction of letters, or stands between them unseen: it stands as its escape, so that what he reads is what runs. A joiner between two signs (an emoji of several) is none. */
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u180e\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\u3164\ufeff\uffa0\ufff9-\ufffb\u{e0000}-\u{e007f}]|(?<![^\0-\x7f])[\u200c\u200d]|[\u200c\u200d](?![^\0-\x7f])/gu;
const escape = (x: string) => ((n) => (n > 0xffff ? `\\u{${n.toString(16)}}` : `\\u${n.toString(16).padStart(4, "0")}`))(x.codePointAt(0)!);
export const plain = (text: string): string => text.replace(HIDDEN, escape);
/** A command or a line of a log: a space that is not the plain one is told too. */
export const code = (text: string): string => plain(text).replace(/[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/g, escape);
/** Words that somebody else wrote, as one line that a row can take. */
export const cut = (text: string, max = 160): string => ((one) => (one.length > max ? `${one.slice(0, max - 1)}…` : one))(plain(text.replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, " ").trim()));
/** A sentence with names, times or places in it. In Chinese a space stands beside one only where it meets Latin letters or digits, whatever the name is made of. */
export function line<P extends object>(sentence: (names: P) => string, names: P): string {
	if (!getLocale().startsWith("zh")) return sentence(names);
	const said = sentence(Object.fromEntries(Object.entries(names).map(([key, x]) => [key, typeof x === "string" ? `\0${x}\0` : x])) as P);
	return said.split("\0").reduce((a, b) => {
		const left = a.trimEnd(), right = b.trimStart(), [l, r] = [left.at(-1), right[0]];
		if (l === undefined || r === undefined) return a + b;
		const [wide, letter] = [/[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/, /[\p{Script=Latin}\p{N}]/u], han = /\p{Script=Han}/u;
		return wide.test(l) && wide.test(r) ? left + right : (han.test(l) && letter.test(r)) || (letter.test(l) && han.test(r)) ? `${left} ${right}` : a + b;
	});
}
export const some = (names: string[]): string => names.join(m.sh_comma());
/** One place by its name, several by how many they are. */
export const places = (names: string[]): string => (names.length === 1 ? cut(names[0]!, 60) : count(names.length));
export const count = (n: number): string => (n === 1 ? m.sh_places_1() : m.sh_places({ n }));

/** The switch of a repository is on, or was asked about: its list stands where its trains stood. */
export const isOn = (v: Pick<ShipView, "on">): boolean => v.on !== "off";
/** It has a row: something came in the last week, or it was switched on today. One that is off has it while its join or its stop is open: the server shows it nowhere else until then. */
export const stands = (v: ShipView, at: number): boolean => v.lane.state !== "idle" || isOn(v) && (v.entries.length > 0 || v.versions.some((x) => x.at > at - 7 * DAY) || v.onAt > at - DAY || asksOf({ repos: [v] }).length > 0);
/** What ends here: a repository with no place to deploy to is done once a version is merged. */
export const endsMerged = (v: ShipView): boolean => Boolean(v.targetsLater) || !v.targets.some((t) => t.kind === "first");
/** A step of a plan names its repository by the registry's name or by the one shown. */
export const isRepo = (v: ShipView, named: string): boolean => v.id === named || v.repo === named;

/** One thing that waits for him. `piece`: what its row opens on the page (ship.ts). */
export interface Waiting { key: string; repo: string; piece: string; name: string; told: string; since: number; of: "plan" | "yes" | "stop" }
/** The commands he is asked about together, each with its target. */
export function yesOf(v: ShipView): { id: string; asks: (ShipTargetView & { yes: ShipYes })[] }[] {
	const cards = new Map<string, (ShipTargetView & { yes: ShipYes })[]>();
	for (const t of v.targets) if (t.yes) cards.set(t.yes.id, [...(cards.get(t.yes.id) ?? []), t as ShipTargetView & { yes: ShipYes }]);
	return [...cards].map(([id, asks]) => ({ id, asks }));
}
/** No agent could be told of it, and he did not stop it himself: then it is his. */
export const isHis = (s: ShipStop | undefined): s is ShipStop => Boolean(s && !s.told && !s.his);
/** The places a plan goes to, each once, whatever it gets there. */
export const plansFor = (ship: ShipNet, plan: ShipPlanView): string[] => [...new Set(plan.steps.map((s) => nameOf(ship, s.repo, s.target)))];
export const nameOf = (ship: ShipNet, repo: string, target: string): string => ship.repos.find((v) => isRepo(v, repo))?.targets.find((t) => t.target === target)?.name ?? target;

/** What waits for him: the plan of the home, the commands without his yes, and what stopped with nobody to take it. */
export function asksOf(ship: ShipNet): Waiting[] {
	const plan = ship.plan?.state === "asking" ? ship.plan : undefined, home = plan && ship.repos.find((v) => isOn(v) && plan.steps.some((s) => isRepo(v, s.repo)));
	const repos = plan ? [...new Set(plan.steps.map((s) => ship.repos.find((v) => isRepo(v, s.repo))?.repo ?? s.repo))] : [];
	return [
		...(plan && home ? [{ key: `plan:${plan.id}`, repo: home.id, piece: "plan", of: "plan" as const, name: m.sh_ask_plan(), told: `${some(repos.map((r) => cut(r, 40)))}${m.sh_dot()}${places(plansFor(ship, plan))}`, since: plan.at }] : []),
		...ship.repos.filter((v) => v.on !== "asked").flatMap((v): Waiting[] => {
			const stop = (on: string, s: ShipStop | undefined, told: string): Waiting[] => (isHis(s) ? [{ key: `stop:${on}`, repo: v.id, piece: on === "lane" ? "" : `target:${on}`, of: "stop", name: "", told, since: s.since }] : []);
			const lane = stop("lane", v.lane.state === "stopped" ? v.lane.stop : undefined, m.sh_nobody());
			return v.on === "off" ? lane : [
				...yesOf(v).map(({ id, asks }): Waiting => {
					const names = asks.map((t) => t.name), free = asks.every((t) => t.yes.why.is === "asked-before");
					return { key: `yes:${id}`, repo: v.id, piece: `yes:${id}`, of: "yes", since: Math.min(...asks.map((t) => t.yes.since)), name: free ? line(m.sh_ask_free, { name: places(names) }) : m.sh_ask_places(), told: free ? m.sh_free_told() : line(m.sh_needs_yes, { what: places(names) }) };
				}),
				...lane,
				...v.targets.flatMap((t) => (t.yes ? [] : stop(t.target, t.hold, line(m.sh_nobody_at, { name: cut(t.name, 60) })))),
			];
		}),
	];
}

/** What counts, in words, and the tone of the first. */
export function countsOf(v: ShipView): { text: string; tone: ShipTone } {
	const counts = shipCounts(v), back = v.entries.filter((e) => e.state === "back").length;
	if (counts.length) return { text: counts.map((c) => (c.is === "stopped" ? word(SHIP_WORDS.stopped.words) : m.sh_count({ word: word(ENTRY_WORDS[c.is].words), n: c.count }))).join(m.sh_dot()), tone: counts[0]!.is === "stopped" ? "stopped" : ENTRY_WORDS[counts[0]!.is].tone };
	if (back) return { text: m.sh_count({ word: word(ENTRY_WORDS.back.words), n: back }), tone: "idle" };
	return v.versions.length ? { text: (endsMerged(v) ? m.sh_all_merged : m.sh_all_live)(), tone: "done" } : { text: m.sh_none_yet(), tone: "idle" };
}

/** The word at the agent that handed something over: its newest entry's, while that still says something. One that is live goes once he has seen it, one that came back as soon as a newer one is there. */
function wordOf(entries: ShipEntryView[]): ShipEntryView | undefined {
	let newer = false;
	for (const e of [...entries].sort((a, b) => b.place - a.place)) {
		if (e.state === "gone") continue;
		if (!e.seen && !(newer && e.state === "back")) return e;
		newer = true;
	}
	return undefined;
}

/** The projects that have a base of this computer. */
const homes = (net: Net) => new Set(net.bases.flatMap((b) => (b.box ? [] : [b.label])));
/** A line of ADE's list with plain words at its end in the place of its badge. */
type Said = Pick<Line, "ship" | "tone">;
/** What ADE's list shows of it (adelist.ts). */
export function shipLines(net: Net, at: number, here?: string) {
	const ship = net.ship!, shown = ship.repos.filter((v) => stands(v, at)), on = ship.repos.filter(isOn), named = homes(net), labelOf = (ws: string) => net.bases.find((b) => b.id === ws && !b.box)?.label;
	const words = new Map<string, Said & { since: number }>();
	for (const v of on) {
		const owned = new Map<string, ShipEntryView[]>();
		for (const e of v.entries) if (e.owner) owned.set(agentOf(e.owner.session), [...(owned.get(agentOf(e.owner.session)) ?? []), e]);
		for (const [agent, entries] of owned) ((e) => e && e.since > (words.get(agent)?.since ?? -Infinity) && words.set(agent, { ship: word(ENTRY_WORDS[e.state].words), tone: ENTRY_WORDS[e.state].tone, since: e.since }))(wordOf(entries));
	}
	const row = (v: ShipView, among: number): Line => {
		const { text, tone } = countsOf(v), id = `ship:${v.id}`;
		return { id, kind: "ship", name: `${word(SHIP_WORDS.list.words)}${among > 1 ? `${m.sh_dot()}${cut(v.repo, 60)}` : ""}`, state: ICONS[tone], ship: text, tone: "idle", opens: [v.id], ...(id === here ? { here: true } : {}) };
	};
	/** A train, integrator or releaser whose yard the snapshot has belongs to a repository that is on trains: the server leaves none there that is on. */
	const railed = new Set((net.yards?.projects ?? []).flatMap((p) => [p.integrator?.key, ...p.trains.map((t) => t.key)]));
	return {
		/** The rows under the project of the base `ws`. */
		rows: (ws: string): Line[] => ((label) => ((mine) => mine.map((v) => row(v, mine.length)))(shown.filter((v) => v.project !== undefined && v.project === label)))(labelOf(ws)),
		/** Those of a project that has no base here, each under a heading of its own. */
		loose: shown.filter((v) => v.project === undefined || !named.has(v.project)).map((v): [Line, Line] => [{ id: `p:ship:${v.id}`, kind: "project", name: cut(v.project ?? v.repo, 60) }, row(v, 1)]),
		/** His open questions, for 要你處理. */
		needs: asksOf(ship).map((w): Line => {
			const v = ship.repos.find((r) => r.id === w.repo)!, title = w.of === "plan" ? w.name : `${word(SHIP_WORDS.list.words)}${m.sh_dot()}${cut(v.repo, 60)}`, told = w.of === "yes" && w.name !== m.sh_ask_places() ? w.name : w.told;
			return { id: `ask:${w.repo}:${w.key}`, kind: "ship", name: title, state: "need", say: word(SHIP_WORDS.asks.words), told, full: `${word(SHIP_WORDS.asks.words)}${m.sh_dot()}${told}`, since: w.since, opens: w.piece ? [w.repo, w.piece] : [w.repo] };
		}),
		/** The word at an agent's row. */
		said: (agent: string): Said => ((w) => (w ? { ship: w.ship, tone: w.tone } : {}))(words.get(agent)),
		/** Whether its list stands in the place of one of the train agents of the base `ws`: `rest` are the keys of all its agents. */
		hides: (ws: string, key: string, train: boolean, rest: string[]): boolean => ((label) => label !== undefined && on.some((v) => v.project === label))(labelOf(ws)) && !railed.has(key) && (train || !rest.some((k) => railed.has(k))),
	};
}

// ---------- his presses, while it is not known what became of them ----------
/** One of his presses, by its path and what it names (contracts/ship.ts `ShipPresses`). */
export type Act = { [K in keyof ShipPresses]: { do: K; body: Omit<ShipPresses[K], "press"> } }[keyof ShipPresses];
/** What a press speaks of, as it stands now. */
export function stateOf(ship: ShipNet, repo: string, act: Act): string {
	if (act.do === "plan" || act.do === "answer") return `${ship.plan?.id} ${ship.plan?.state}`;
	const v = ship.repos.find((x) => x.id === repo);
	if (act.do === "allow") return String(v?.targets.some((t) => t.yes?.id === act.body.id));
	const on = act.body.on;
	return String(on === "lane" ? (v?.lane.state === "stopped" ? v.lane.stop?.since : undefined) : v?.targets.find((t) => t.target === on)?.hold?.since);
}
/** When sb last read anew what a press is for: it is another time once anything there changed, also in a snapshot this page never saw. */
export const readOf = (ship: ShipNet, repo: string, act: Act): string => ship.repos.filter((v) => act.do === "plan" || act.do === "answer" || v.id === repo).map((v) => v.readAt).join();
export interface Sent { id: string; repo: string; act: Act; /** How it stood, and when it was read, at the press. */ was: string; read: string; /** When sb took it. */ done?: number }
/** The presses whose reply never came, or whose effect is not there yet: kept over a page that is shut and opened again. */
export const sent = new Map<string, Sent>();
/** With every snapshot, the page open or not (shipway.ts): once anything changed since a press, the next one is another. One that sb took stays until the list tells of it. */
export function settle(ship: ShipNet) {
	for (const [key, s] of sent) if (s.was !== stateOf(ship, s.repo, s.act) || (s.done === undefined && s.read !== readOf(ship, s.repo, s.act))) sent.delete(key);
}

export interface ShipChip { id: string; text: string; /** It waits for him, or stopped. */ tone: ShipTone }
/** The Dashboard's chips: of a base, or, without one, those no base here names. */
export function chipsOf(net: Net, at: number, base?: Base): ShipChip[] {
	if (base?.box) return []; // a base of another computer shows none of this one's
	const named = homes(net), label = base?.label, mine = (net.ship?.repos ?? []).filter((v) => stands(v, at) && (label === undefined ? v.project === undefined || !named.has(v.project) : v.project === label)), asks = asksOf(net.ship ?? { repos: [] });
	return mine.map((v) => {
		const { text, tone } = countsOf(v), n = asks.filter((w) => w.repo === v.id).length, said = n ? `${m.sh_count({ word: word(SHIP_WORDS.asks.words), n })}${m.sh_dot()}${text}` : text;
		return { id: v.id, text: label === undefined || mine.length > 1 ? `${cut(v.repo, 40)} ${said}` : said, tone: n ? "need" : tone };
	});
}
/** Puts the chips into their place, each a way to its list (main.ts opens it). */
export function fillChips(box: HTMLElement, chips: ShipChip[]) {
	box.hidden = !chips.length;
	const key = JSON.stringify(chips);
	if (box.dataset.chips === key) return;
	box.dataset.chips = key;
	const had = (document.activeElement as HTMLElement | null)?.dataset?.ship, focused = had !== undefined && box.contains(document.activeElement);
	box.replaceChildren(...chips.map((c) => {
		const b = document.createElement("button");
		for (const [name, value] of [["type", "button"], ["class", "pair-btn ship-chip"], ["data-ship", c.id], ["data-tone", c.tone], ["title", m.sh_chip()]] as const) b.setAttribute(name, value);
		b.textContent = c.text;
		return b;
	}));
	if (focused) [...box.children].map((b) => b as HTMLElement).find((b) => b.dataset.ship === had)?.focus();
}
