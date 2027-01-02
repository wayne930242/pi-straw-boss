import { ENTRY_WORDS, orderWords, SHIP_WORDS, type ShipAgent, type ShipEntryView, type ShipPlanStep, type ShipPlanView, type ShipStepView, type ShipTargetView, type ShipTone, type ShipVersionView, type ShipYes, unnamed, WHY_WORDS } from "../src/contracts/ship.ts";
import { agentOf } from "./agent.ts";
import { h, hc, type Kid, nodes, put } from "./dom.ts";
import { aim } from "./render.ts";
import { m } from "./sentences.ts";
import { code, count, cut, isRepo, line, nameOf, places, plansFor, some, word, yesOf } from "./shiplines.ts";
import { ago, type Ctx, entryRow, facts, firsts, group, type Icon, mark, nextOf, nowAt, part, pill, prose, roomy, row, say, span, stateAt, stepWords, targetRow, untested, versionRow, when, whyText } from "./shipread.ts";

// One piece of 上線清單, opened (ship.ts): what he is asked, a version that is being joined, one entry, one version, one place. What he says yes to is shown whole, and the button stands after all of it.

/** `id`: what the press under it would be for; while it stays the same the buttons stay where they are. */
export interface Piece { title: string; id: string; kids: Kid[] }

const title = (words: string) => h("h2", { tabindex: "-1", "data-focus": "title" }, words);
const states = (tone: Icon, words: string, more?: string) => hc("p", "sh-state", mark(tone), h("b", null, words), more && h("small", null, more));
/** A chip with its time: at the end of its line over what he is asked, beside it under a title. */
const pilled = (tone: "need" | "stopped", words: string, more: string) => hc("p", tone === "need" ? "sh-state sh-ends" : "sh-state", pill(tone, words), h("small", null, more));
const head = (words: string) => h("h3", { class: "sh-label" }, words);
/** Rows with a number, one under another. */
const rows = (...kids: Kid[]) => roomy(hc("div", "sh-rows", ...kids));
const paras = (...list: (string | false | undefined)[]) => list.filter((x): x is string => Boolean(x)).map((x) => say(x, "sh-text"));

const ROLES: Record<NonNullable<ShipAgent["is"]>, () => string> = { owner: m.sh_is_owner, reader: m.sh_is_reader, joiner: m.sh_is_joiner, deployer: m.sh_is_deployer, lead: m.sh_is_lead, tower: m.sh_is_tower };
/** The one way from a piece to an agent's conversation; one that is closed has none. */
function agent(a: ShipAgent | undefined): Kid {
	if (!a) return false;
	const kids = [h("b", null, cut(a.name, 80)), a.is && h("small", null, ROLES[a.is]()), hc("span", "sh-see", a.closed ? m.sh_closed() : m.sh_see())], el = a.closed ? hc("div", "sh-agent", ...kids) : hc("a", "sh-agent", ...kids);
	if (!a.closed) (aim(el, { view: "agent", agent: agentOf(a.session) }), put(el, "data-focus", `agent:${a.session}`));
	return el;
}

/** The words of `now` that `before` did not have, between what both begin and end with. */
export function changed(before: string, now: string): [same: string, fresh: string, same: string] {
	const a = before.split(/(?<=\s)/), b = now.split(/(?<=\s)/), same = (x: string | undefined, y: string | undefined) => x !== undefined && y !== undefined && x.trimEnd() === y.trimEnd(), most = Math.min(a.length, b.length);
	let from = 0, to = 0;
	while (from < most && same(a[from], b[from])) from++;
	while (to < most - from && same(a.at(-1 - to), b.at(-1 - to))) to++;
	return [b.slice(0, from).join(""), b.slice(from, b.length - to).join(""), b.slice(b.length - to).join("")];
}
/** Raw words, whole: a command he says yes to is cut nowhere, and hides nothing. */
const raw = (text: string) => hc("pre", "sh-raw", code(text));
const command = (now: string, before?: string): Kid[] => {
	if (before === undefined || before === now) return [raw(now)];
	const [a, fresh, b] = changed(code(before), code(now));
	return [h("small", null, m.sh_was()), raw(before), h("small", null, m.sh_is()), h("pre", { class: "sh-raw sh-diff" }, a, fresh && h("b", null, fresh), b)];
};
/** The end of a log. `first`: the line that names the failure. */
function log(c: Ctx, run: string | undefined, first?: string): Kid {
	if (run === undefined) return false;
	const got = c.log(run), lines = got && got !== "lost" ? [...got.lines] : [];
	while (lines.length && !lines.at(-1)!.trim()) lines.pop();
	const told = got === undefined ? m.loading() : got === "lost" ? m.sh_log_lost() : got.gone ? m.sh_log_gone() : lines.length ? "" : m.sh_log_none();
	return hc("section", "sh-log", h("small", null, m.sh_log()), told ? say(told) : h("pre", { class: "sh-raw", tabindex: "0", "data-focus": `log:${run}` }, ...lines.slice(-12).flatMap((l, i) => [i ? "\n" : "", /^\s*(FAIL|ERROR)\b/.test(l) || (first !== undefined && l.trim() === first.trim()) ? h("b", null, cut2(l)) : cut2(l)])));
}
const cut2 = (l: string) => ((x) => (x.length > 400 ? `${x.slice(0, 399)}…` : x))(code(l));

// ---------- his yes to a command ----------
/** When it takes a version, which he says yes to as well: both, where it was another. */
function order(c: Ctx, { after, was }: ShipYes): Kid[] {
	const words = (key?: string) => say(key === undefined ? word(orderWords()) : line(({ name }) => word(orderWords(name)), { name: cut(nameOf(c.ship, c.v.id, key), 60) }));
	return was ? [h("small", null, m.sh_was()), words(was.after), h("small", null, m.sh_is()), words(after)] : after === undefined ? [] : [words(after)];
}
function askedOf(c: Ctx, t: ShipTargetView & { yes: ShipYes }, mixed: boolean): Kid {
	const { why, command: now, before } = t.yes;
	return hc("section", "sh-asked", h("header", null, h("h3", null, cut(t.name, 80)), h("b", null, word(WHY_WORDS[why.is]))), say(prose(why.is === "first" ? m.sh_yes_first() : before !== undefined ? m.sh_yes_changed() : why.text && cut(why.text), mixed && (t.kind === "ask" ? m.sh_yes_then_ask() : m.sh_yes_then()))), ...command(now, before), ...order(c, t.yes));
}
function yes(c: Ctx, id: string): Piece | undefined {
	const card = yesOf(c.v).find((x) => x.id === id);
	if (!card) return undefined;
	const { asks } = card, one = asks.length === 1 ? asks[0]! : undefined, free = asks.every((t) => t.yes.why.is === "asked-before"), since = Math.min(...asks.map((t) => t.yes.since)), ask = asks.filter((t) => t.kind === "ask").length, mixed = ask > 0 && ask < asks.length, names = places(asks.map((t) => t.name));
	const ends = (words: string, no: string) => hc("div", "sh-yes", say(words), c.act(m.sh_yes_go(), { do: "allow", body: { id } }, "sh-go"), c.note("piece"), say(no));
	const words = free ? line(m.sh_free_title, { name: names }) : one ? line(m.sh_yes_one, { name: names }) : m.sh_yes_many({ n: asks.length }), now = one?.now?.version;
	return {
		title: words, id: `yes ${id}`,
		kids: [pilled("need", word(SHIP_WORDS.asks.words), ago(since, c.now)), title(words), ...(free
			? [facts([m.sh_free_so_far(), m.sh_free_was()], [m.sh_free_after(), m.sh_free_will()]), h("small", null, m.sh_command()), ...asks.flatMap((t) => [!one && h("h3", null, cut(t.name, 80)), ...command(t.yes.command, t.yes.before), ...order(c, t.yes)]), ends(one && now ? line(m.sh_free_stays, { name: names, version: now }) : m.sh_free_all(), m.sh_free_no())]
			: [!mixed && say((ask ? m.sh_yes_then_ask : m.sh_yes_then)()), ...asks.map((t) => askedOf(c, t, mixed)), ends(one ? m.sh_yes_this() : m.sh_yes_all({ n: asks.length }), m.sh_yes_no())])],
	};
}

// ---------- the plan ----------
const repoOf = (c: Ctx, named: string) => c.ship.repos.find((v) => isRepo(v, named));
const placeOf = (c: Ctx, s: ShipPlanStep) => cut(nameOf(c.ship, s.repo, s.target), 60);
const stepName = (c: Ctx, s: ShipPlanStep, to = s.to) => `${placeOf(c, s)}　${cut(repoOf(c, s.repo)?.repo ?? s.repo, 40)} ${to}`;
function planAsks(c: Ctx, plan: ShipPlanView): Kid[] {
	const said = c.note("piece"), again = c.fresh && plan.brings.some((b) => b.entries.some((e) => e.fresh)), order = [...new Set(plan.steps.map((s) => s.repo))], all = plansFor(c.ship, plan), both = all.some((name) => new Set(plan.steps.filter((s) => nameOf(c.ship, s.repo, s.target) === name).map((s) => s.repo)).size > 1);
	/** Where the versions ran before they are offered here: said only when each of them is known to run there. */
	const ran = plan.steps.map((s) => ((v) => ((t) => (t?.after !== undefined && v!.versions.find((x) => x.name === s.to || x.id === s.to)?.live.some((l) => l.target === t.after) ? nameOf(c.ship, s.repo, t.after) : undefined))(v?.targets.find((x) => x.target === s.target)))(repoOf(c, s.repo)));
	const names = (repo: string) => cut(repoOf(c, repo)?.repo ?? repo, 40), when_ = plan.next !== undefined && say(m.sh_plan_no_next({ time: when(plan.next, c.now) }));
	return [
		pilled("need", word(SHIP_WORDS.asks.words), ago(plan.at, c.now)), title(m.sh_plan_title()),
		c.fresh && h("section", { class: "sh-card", "data-tone": "need", role: "status" }, h("h3", null, m.sh_plan_new()), said || say((again ? m.sh_plan_new_more : m.sh_plan_new_check)())),
		say(prose(ran.every((x) => x !== undefined) && line(m.sh_plan_ready, { places: some([...new Set(ran as string[])].map((x) => cut(x, 60))) }), both && order.length > 1 && line(m.sh_plan_order, { first: names(order[0]!), then: some(order.slice(1).map(names)) }))),
		...[...plan.brings.map((b) => ({ b, mine: plan.steps.filter((s) => s.brings === b.id) })), ...untold(plan)].map(({ b, mine }) => {
			const at = [...new Set(mine.map((s) => placeOf(c, s)))], old = b.entries.filter((e) => !e.fresh), shown = again ? b.entries.filter((e) => e.fresh) : b.entries, folded = again && old.length > 0 && !c.unfolded(`old:${b.id}`);
			const item = (e: (typeof b.entries)[number]) => h("li", again && e.fresh ? { class: "sh-fresh" } : null, h("span", null, cut(e.title, 200)), again && e.fresh && h("b", { class: "sh-new" }, m.sh_plan_fresh()));
			const commands = mine.filter((s) => s.command);
			return hc("section", "sh-brings", h("header", null, h("h3", null, names(b.repo)), h("span", null, b.from ? m.sh_plan_from({ from: b.from, to: b.to }) : m.sh_plan_first({ to: b.to })), h("small", null, count(at.length))),
				say(some(at)), !b.entries.length && say(m.sh_plan_unsaid()), ...b.entries.filter((e) => e.lasting !== undefined).map((e) => hc("div", "sh-lasting", mark("error"), h("b", null, m.sh_undo_no()), h("span", null, cut(e.lasting!, 300)))),
				shown.length > 0 && h("ul", null, ...shown.map(item)), folded && c.button(m.sh_plan_kept({ n: old.length }), `turn:old:${b.id}`, () => c.turn(`old:${b.id}`), "sh-more"), again && !folded && old.length > 0 && h("ul", null, ...old.map(item)),
				...commands.flatMap((s) => [h("h4", null, placeOf(c, s)), ...command(s.command!.now, s.command!.before)]));
		}),
		hc("div", "sh-yes", say(plan.steps.length > 1 ? m.sh_plan_goes() : m.sh_plan_goes_1()), hc("div", "sh-choice", c.act(m.sh_plan_yes(), { do: "answer", body: { id: plan.id, yes: true } }, "sh-go"), hc("div", "sh-apart", c.act(m.sh_plan_no(), { do: "answer", body: { id: plan.id, yes: false } }))), !c.fresh && said, when_),
	];
}
/** Steps whose contents the plan does not say: 上線 covers them too, so they are shown. */
function untold(plan: ShipPlanView) {
	const lost = new Map<string, ShipPlanStep[]>();
	for (const s of plan.steps) if (!plan.brings.some((b) => b.id === s.brings)) ((key) => lost.set(key, [...(lost.get(key) ?? []), s]))(JSON.stringify([s.repo, s.from, s.to]));
	return [...lost].map(([id, mine]) => ({ b: { id, repo: mine[0]!.repo, from: mine[0]!.from, to: mine[0]!.to, entries: [] as ShipPlanView["brings"][number]["entries"] }, mine }));
}
const STEP: Record<ShipPlanStep["state"], Icon> = { todo: "idle", doing: "busy", done: "done", failed: "quiet-failed", notnow: "wait", skipped: "idle" };
function planStep(c: Ctx, s: ShipPlanStep, all: ShipPlanStep[]): HTMLElement {
	const before = all.slice(0, all.indexOf(s)).some((x) => x.target === s.target && nameOf(c.ship, x.repo, x.target) === nameOf(c.ship, s.repo, s.target) && (x.state === "notnow" || x.state === "failed"));
	const at = s.state === "done" ? s.end !== undefined && when(s.end, c.now) : s.state === "doing" ? `${word(ENTRY_WORDS.shipping.words)}${s.at === undefined ? "" : ` ${span(c.now - s.at)}`}` : s.state === "failed" ? word(SHIP_WORDS.failed.words) : s.state === "notnow" ? word(SHIP_WORDS.notNow.words) : s.state === "skipped" ? m.sh_plan_moved() : before ? m.sh_plan_behind() : m.sh_plan_todo();
	return row({ focus: "", icon: STEP[s.state], ...(s.state === "done" ? { says: m.sh_is_done() } : {}), title: stepName(c, s), ...(at ? { at } : {}), under: [s.notNow && s.state === "notnow" && part(cut(code(s.notNow.line)), { raw: true })], cls: s.state === "todo" ? "sh-step sh-quiet" : "sh-step" });
}
function planRuns(c: Ctx, plan: ShipPlanView): Kid[] {
	const done = plan.steps.filter((s) => s.state === "done").length, late = plan.steps.filter((s) => s.state === "notnow" && s.notNow);
	return [title(plan.state === "done" ? m.sh_plan_done() : m.sh_plan_runs()), states(plan.state === "done" ? "done" : "busy", m.sh_plan_did({ n: done, all: plan.steps.length })), ...paras(plan.state === "running" && m.sh_plan_leave()),
		...plan.steps.map((s) => planStep(c, s, plan.steps)), ...late.map((s) => say(prose(line(m.sh_plan_again, { name: placeOf(c, s), time: when(s.notNow!.again, c.now) }), line(m.sh_plan_until, { time: when(s.notNow!.until, c.now) }))))];
}
/** One place, once for what is done there and once for what is not: what it has now of each repository, and the step that says how it stands. */
interface At { name: string; has: Map<string, string>; step: ShipPlanStep }
function placesOf(c: Ctx, plan: ShipPlanView): { done: At[]; left: At[] } {
	const sides = { done: new Map<string, At>(), left: new Map<string, At>() }, open = (s: ShipPlanStep) => plan.steps.some((x) => x.repo === s.repo && x.target === s.target && x.state !== "done");
	for (const s of plan.steps) {
		if (s.state === "done" && open(s)) continue; // a later step there is not done: what it has is told with that one
		const side = s.state === "done" ? sides.done : sides.left, name = placeOf(c, s), repo = cut(repoOf(c, s.repo)?.repo ?? s.repo, 40), at: At = side.get(name) ?? { name, has: new Map(), step: s };
		if (s.state === "done") at.has.set(repo, s.to);
		else if (!at.has.has(repo)) at.has.set(repo, s.undoneTo ?? s.from ?? m.sh_no_version());
		if (s.state === "failed" || (s.state === "notnow" && at.step.state !== "failed")) at.step = s;
		side.set(name, at);
	}
	return { done: [...sides.done.values()], left: [...sides.left.values()] };
}
function planHalf(c: Ctx, plan: ShipPlanView): Kid[] {
	const bad = plan.steps.find((s) => s.state === "failed"), { done, left } = placesOf(c, plan), at_ = bad && placeOf(c, bad), rest = left.filter((p) => p.name !== at_).length, hold = bad && repoOf(c, bad.repo)?.targets.find((t) => t.target === bad.target)?.hold, at = bad?.end ?? bad?.at ?? plan.at;
	const side = ({ name, has, step }: At, fine: boolean) => row({ focus: "", icon: STEP[step.state], ...(fine ? { says: m.sh_is_done() } : {}), title: `${name}　${some([...has].map(([repo, version]) => `${repo} ${version}`))}`, ...(fine ? {} : { at: step.state === "failed" ? word(SHIP_WORDS.failed.words) : step.state === "notnow" ? word(SHIP_WORDS.notNow.words) : step.state === "skipped" ? m.sh_plan_moved() : m.sh_plan_not_begun() }), cls: fine || step.state === "failed" ? "sh-step" : "sh-step sh-quiet" });
	return [title(bad ? line(m.sh_plan_half, { name: placeOf(c, bad) }) : m.sh_plan_half_word()), pilled("stopped", m.sh_plan_half_word(), when(at, c.now)),
		...paras(bad?.why && prose(whyText(bad.why)), bad?.undoneTo && line(m.sh_plan_undone, { name: placeOf(c, bad), repo: cut(repoOf(c, bad.repo)?.repo ?? bad.repo, 40), version: bad.undoneTo }), rest > 0 && m.sh_plan_rest({ n: rest })),
		done.length > 0 && head(m.sh_plan_done_group()), ...done.map((p) => side(p, true)), left.length > 0 && head(m.sh_plan_left_group()), ...left.map((p) => side(p, false)),
		(plan.next !== undefined || hold) && head(m.sh_next()), plan.next !== undefined && say(m.sh_plan_asks_next({ time: when(plan.next, c.now) })), agent(hold?.told), log(c, bad?.run, bad?.why?.raw)];
}
function plan(c: Ctx): Piece | undefined {
	const p = c.ship.plan;
	if (!p) return undefined;
	const kids = p.state === "asking" ? planAsks(c, p) : p.state === "half" ? planHalf(c, p) : p.state === "no" ? [title(m.sh_plan_declined()), ...paras(p.next !== undefined && m.sh_plan_asks_next({ time: when(p.next, c.now) }))] : planRuns(c, p);
	return { title: m.sh_plan_title(), id: `plan ${p.id} ${p.state}`, kids: p.state === "asking" ? kids : [c.note("piece"), ...kids] };
}

// ---------- a version that is being joined ----------
const DOES: Record<ShipStepView["state"], Icon> = { todo: "idle", doing: "busy", done: "done", failed: "quiet-failed", skipped: "idle" };
/** What only its icon says; the others say it at their end. */
const SAYS = { todo: m.sh_plan_todo, doing: m.sh_is_doing, done: m.sh_is_done };
const stepTitle = (c: Ctx, s: ShipStepView) => (s.is === "push" ? m.sh_merge_to({ base: c.v.base }) : s.is === "deploy" ? line(m.sh_deploy_to, { place: cut(s.target === undefined ? places(firsts(c.v).map((t) => t.name)) : (c.v.targets.find((t) => t.target === s.target)?.name ?? s.target), 60) }) : word(stepWords(s.is)));
function lane(c: Ctx): Piece | undefined {
	const join = c.v.lane.join;
	if (!join) return undefined;
	const mine = c.v.entries.filter((e) => join.entries.includes(e.id)).sort((a, b) => a.place - b.place), still = c.v.lane.state === "stopped" || c.v.on === "off"; // off: no new join starts anyway
	return { title: join.version, id: `lane ${still}`, kids: [
		title(join.version), states(ENTRY_WORDS.joining.tone, word(ENTRY_WORDS.joining.words), [m.sh_from({ time: when(join.since, c.now) }), join.round > 1 && m.sh_round({ n: join.round })].filter(Boolean).join(m.sh_dot())),
		rows(...mine.map((e) => entryRow(c, e, "joining"))),
		hc("div", "sh-steps", ...join.steps.map((s) => row({ focus: "", icon: DOES[s.state], ...(s.state in SAYS ? { says: SAYS[s.state as keyof typeof SAYS]() } : {}), title: stepTitle(c, s), ...(s.state === "done" && (s.end ?? s.at) !== undefined ? { at: when((s.end ?? s.at)!, c.now) } : s.state === "doing" && s.at !== undefined ? { at: span(c.now - s.at) } : s.state === "failed" ? { at: m.sh_failed() } : s.state === "skipped" ? { at: m.sh_skipped() } : {}), cls: s.state === "doing" ? "sh-step sh-does" : s.state === "todo" || s.state === "skipped" ? "sh-step sh-quiet" : "sh-step" }))),
		...join.agents.map(agent), c.note("piece"), !still && hc("div", "sh-acts", c.act(m.sh_hold(), { do: "hold", body: { on: "lane" } }), h("small", null, m.sh_hold_lane())),
	] };
}

// ---------- one entry ----------
const versionOf = (c: Ctx, named: string | undefined): ShipVersionView | undefined => (named === undefined ? undefined : c.v.versions.find((x) => x.id === named || x.name === named));
function entry(c: Ctx, id: string): Piece | undefined {
	const e = c.v.entries.find((x) => x.id === id);
	if (!e) return undefined;
	return { title: e.title, id: `entry ${id}`, kids: [title(cut(e.title, 400)), ...(e.state === "back" ? cameBack(c, e) : e.why ? failed(c, e) : asItIs(c, e))] };
}
/** The reason the log gives, where nobody put it into words. */
const firstLine = (e: ShipEntryView): Kid[] => (e.why?.raw !== undefined && e.why.text === undefined ? [h("small", null, m.sh_raw_first()), raw(e.why.raw)] : []);
function cameBack(c: Ctx, e: ShipEntryView): Kid[] {
	const { why, left } = e, others = left && (left.others === 0 ? m.sh_others_none() : left.version ? m.sh_others_in({ n: left.others, version: left.version }) : m.sh_others_on({ n: left.others }));
	return [states(ENTRY_WORDS.back.tone, word(ENTRY_WORDS.back.words), `${m.sh_num({ n: e.place })}${m.sh_dot()}${ago(e.since, c.now)}`),
		...paras(prose(why && m.sh_back_text({ why: word(WHY_WORDS[why.is]) }), why?.text && cut(why.text, 400), why?.twice && m.sh_twice())),
		agent(e.owner), facts([m.sh_next(), e.owner && !e.owner.closed && m.sh_back_next()], [m.sh_others(), others]), ...firstLine(e), log(c, e.run, why?.raw)];
}
function failed(c: Ctx, e: ShipEntryView): Kid[] {
	const x = versionOf(c, e.version), last = x?.failed?.at(-1), n = (x?.entries.length ?? 1) - 1, target = c.v.targets.find((t) => t.target === last?.target), name = cut(target?.name ?? last?.target ?? "", 60);
	return [states("quiet-failed", word(SHIP_WORDS.failed.words), `${m.sh_num({ n: e.place })}${m.sh_dot()}${e.version === undefined ? word(ENTRY_WORDS[e.state].words) : m.sh_in({ place: word(ENTRY_WORDS[e.state].words), version: x?.name ?? e.version })}`),
		...paras(prose(whyText(e.why!), last?.undoneTo && line(m.sh_fail_back, { place: name, version: last.undoneTo }))),
		agent(e.owner), facts([m.sh_next(), m.sh_fail_next()], [m.sh_same(), n > 0 && m.sh_same_more({ n })]), target && group({ focus: "", title: m.sh_where() }, targetRow(c, target)), ...firstLine(e), log(c, e.run ?? last?.run, e.why?.raw)];
}
/** An entry with nobody to go to: where it stands and what comes next. */
function asItIs(c: Ctx, e: ShipEntryView): Kid[] {
	const { words, tone } = ENTRY_WORDS[e.state], join = c.v.lane.join, doing = join?.entries.includes(e.id) ? join.steps.find((s) => s.state === "doing") : undefined, to = firsts(c.v).map((t) => t.name), rest = e.state === "ready" || e.state === "joining";
	return [states(tone, word(words), `${m.sh_num({ n: e.place })}${m.sh_dot()}${ago(e.since, c.now)}`), agent(e.owner),
		facts([m.sh_is_urgent(), e.urgent && cut(e.urgent, 300)], [m.sh_now(), e.state === "ready" ? (e.waits?.length ? line(m.sh_waits, { what: cut(some(e.waits), 200) }) : m.sh_now_ready()) : doing && m.sh_now_join({ step: word(stepWords(doing.is)), time: span(c.now - (doing.at ?? join!.since)) })],
			[m.sh_next(), rest && (to.length ? line(m.sh_then, { base: c.v.base, place: places(to) }) : m.sh_merge_to({ base: c.v.base }))], [m.sh_note(), e.note && cut(e.note, 400)], [m.sh_undo(), e.alone ? m.sh_undo_no() : e.undo && cut(e.undo, 400)])];
}

// ---------- one version, one place ----------
function version(c: Ctx, id: string): Piece | undefined {
	const x = versionOf(c, id);
	if (!x) return undefined;
	const { v, now } = c, is = x.live.length || x.inside ? "live" : "merged", at = x.live[0]?.at ?? x.at, inside = versionOf(c, x.inside), holds = v.versions.filter((y) => y.inside !== undefined && versionOf(c, y.inside) === x), place = (target: string) => v.targets.find((t) => t.target === target), asks = v.targets.filter((t) => t.kind === "ask" && t.planAt !== undefined), without = x.customersWithout ?? 0;
	return { title: x.name, id: `version ${x.id}`, kids: [
		title(x.name), states(ENTRY_WORDS[is].tone, word(ENTRY_WORDS[is].words), x.inside ? m.sh_with({ time: when(at, now), version: x.inside }) : when(at, now)),
		...paras(x.inside && m.sh_inside_text({ version: x.inside }), x.unchecked && untested(v), x.noTests && m.sh_untested(), x.greenAfterRerun && word(SHIP_WORDS.greenAfterRerun.words), x.alone && m.sh_alone()),
		rows(...x.entries.map((e) => ((own) => row({ focus: `row:entry:${e.id}`, num: m.sh_num({ n: e.place }), title: cut(e.title, 400), whole: true, under: [own && part(cut(own.name, 80))], ...(own && !own.closed ? { to: own.session } : {}) }))(v.entries.find((y) => y.id === e.id)?.owner))),
		(x.live.length > 0 || without > 0 || (x.failed?.length ?? 0) > 0) && group({ focus: "", title: m.sh_where() },
			...x.live.map((l) => row({ focus: "", icon: "done", says: word(ENTRY_WORDS.live.words), title: cut(place(l.target)?.name ?? l.target, 80), at: when(l.at, now), cls: "sh-place" })),
			...(x.failed ?? []).map((f) => row({ focus: "", icon: "quiet-failed", says: word(SHIP_WORDS.failed.words), title: cut(place(f.target)?.name ?? f.target, 80), at: when(f.at, now), under: [part(whyText(f.why)), f.undoneTo && part(line(m.sh_fail_back, { place: cut(place(f.target)?.name ?? f.target, 60), version: f.undoneTo }))], cls: "sh-place" })),
			without > 0 && row({ focus: "", icon: asks.length ? "wake" : "wait", title: without === 1 ? m.sh_has_not_1() : m.sh_has_not({ n: without }), at: m.sh_no_version(), under: [asks.length > 0 && part(m.sh_asks_at({ time: when(Math.min(...asks.map((t) => t.planAt!)), now) }))], cls: "sh-place" })),
		inside && group({ focus: "", title: m.sh_inside_group() }, versionRow(c, inside)), holds.length > 0 && group({ focus: "", title: m.sh_holds_group() }, ...holds.map((y) => versionRow(c, y))),
	] };
}
function target(c: Ctx, key: string): Piece | undefined {
	const t = c.v.targets.find((x) => x.target === key);
	if (!t) return undefined;
	const { hold } = t, own = hold && unnamed(hold.why), name = cut(t.name, 80), bad = c.v.versions.flatMap((x) => (x.failed ?? []).filter((f) => f.target === key).map((f) => ({ x, f }))), s = stateAt(c, t), now = t.now?.version, at = nowAt(t, c.now);
	return { title: t.name, id: `target ${key} ${hold?.since ?? ""}`, kids: [
		title(name), hold ? pilled("stopped", word(SHIP_WORDS.held.words), span(c.now - hold.since)) : states(s.tone ?? (t.now ? "done" : "idle"), s.word ?? at, s.word ? at : s.why),
		...paras(prose(hold && (hold.his ? m.sh_held_his() : m.sh_held_text({ why: word(WHY_WORDS[hold.why.is]) })), hold?.why.text ? cut(hold.why.text, 400) : own && word(own), hold && now && line(m.sh_held_now, { name, version: now }), !hold && s.word && !s.raw && s.why)), hold?.why.raw && !own && !hold.run && raw(hold.why.raw), !hold && s.raw && raw(t.notNow?.line ?? s.why!),
		facts([m.sh_new_versions(), (t.kind === "ask" ? m.sh_by_yes : m.sh_by_itself)()], [word(SHIP_WORDS.failed.words), bad.length > 0 && some(bad.map(({ x }) => x.name))], [m.sh_told(), hold?.told && cut(hold.told.name, 80)], [m.sh_next(), hold && nextOf(hold, c.now)]),
		agent(t.agent), agent(hold?.told), c.note("piece"),
		hc("div", "sh-acts", hold ? c.act(m.sh_go(), { do: "go", body: { on: key, since: hold.since } }, "sh-solid") : c.act(m.sh_hold(), { do: "hold", body: { on: key } }), h("small", null, hold ? m.sh_go_place() : m.sh_hold_place())),
		log(c, hold?.run ?? bad[0]?.f.run, hold?.why.raw),
	] };
}

/** The piece `key` names (`plan`, `lane`, or a kind with its id); undefined when it is no longer there. */
export function pieceOf(c: Ctx, key: string): Piece | undefined {
	const at = key.indexOf(":"), kind = at < 0 ? key : key.slice(0, at), id = key.slice(at + 1);
	switch (kind) {
		case "plan": return plan(c);
		case "lane": return lane(c);
		case "yes": return yes(c, id);
		case "entry": return entry(c, id);
		case "version": return version(c, id);
		case "target": return target(c, id);
		default: return undefined;
	}
}
/** What stood here is gone; what his press came to is not, and is what he reads first. */
export const gonePiece = (c: Ctx): Kid[] => ((said) => (said ? [said, say(m.sh_gone_piece())] : [title(m.sh_gone_piece())]))(c.note("piece"));
