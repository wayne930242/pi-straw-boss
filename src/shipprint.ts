import { ENTRY_WORDS, SHIP_WORDS, type ShipEntryView, type ShipView, STEP_WORDS } from "./contracts/ship.ts";
import { type Lang, line, sayIn, since, whyLine, word } from "./ship/words.ts";

// The ship list as text, for the tool's `list` and `/boss ship` (docs/specs/2027-01-01-ship-registry.md, "The list"): the words are the contract's, as on the page.

export function printShip(v: ShipView, lang: Lang): string {
	const say = sayIn(lang), ago = (at: number) => since(lang, v.readAt - at), w = (k: keyof typeof SHIP_WORDS) => word(lang, SHIP_WORDS[k].words), state = (s: ShipEntryView["state"]) => word(lang, ENTRY_WORDS[s].words);
	const row = (e: ShipEntryView) => [`#${e.place} ${line(e.title, 80)}`, ago(e.since), e.guarding ? w("guarding") : "", e.urgent ? say(`急件：${e.urgent}`, `urgent: ${e.urgent}`) : "", e.state === "back" && e.why ? whyLine(lang, e.why) : "", e.version ?? ""].filter(Boolean).join(" · ");
	const out = [`${w("list")} · ${v.repo} · ${v.base}${v.on === "on" ? "" : say(v.on === "off" ? "（關著）" : "（還沒開始）", v.on === "off" ? " (off)" : " (not started)")}`], { join, stop } = v.lane;
	if (stop) out.push(`${w("stopped")} · ${whyLine(lang, stop.why)} · ${ago(stop.since)}${stop.told ? say(`，已告訴 ${stop.told.name}`, `, told ${stop.told.name}`) : ""}`);
	if (join) {
		const doing = join.steps.find((s) => s.state === "doing" || s.state === "failed");
		out.push([`${state("joining")} ${join.version}`, doing ? `${word(lang, STEP_WORDS[doing.is as keyof typeof STEP_WORDS])}${doing.at === undefined ? "" : ` ${ago(doing.at)}`}` : "", say(`第 ${join.round} 輪`, `round ${join.round}`)].filter(Boolean).join(" · "));
	}
	for (const s of ["joining", "ready", "back", "gone"] as const) for (const e of v.entries.filter((x) => x.state === s)) out.push(s === "joining" ? `  ${row(e)}` : `${state(s)} ${row(e)}`);
	if (v.versions.length) out.push(`${say("最近", "Latest")} ${v.versions.slice(0, 5).map((x) => [`${x.name} ${x.entries.map((e) => `#${e.place}`).join(" ") || say("（主線本身）", "(the base itself)")}`, x.unchecked ? w("unchecked") : "", x.noTests ? w("noTests") : "", x.greenAfterRerun ? w("greenAfterRerun") : ""].filter(Boolean).join(", ")).join(" · ")}`);
	if (v.targetsLater) out.push(`${v.found.targets.join(", ")}: ${w("targetsLater")}`);
	if (out.length === 1) out.push(say("沒有等著合併的。", "Nothing waits."));
	return out.join("\n");
}
