import { ENTRY_WORDS, SHIP_WORDS, type ShipEntryView, type ShipTargetView, type ShipVersionView, type ShipView, STEP_WORDS, uncheckedWords } from "./contracts/ship.ts";
import { type Lang, line, sayIn, since, whyLine, word } from "./ship/words.ts";

// The ship list as text, for the tool's `list` and `/boss ship` (docs/specs/2027-01-01-ship-registry.md, "The list"): the words are the contract's, as on the page, and whatever state the contract has is said here too.

export function printShip(v: ShipView, lang: Lang): string {
	const say = sayIn(lang), ago = (at: number) => since(lang, v.readAt - at), w = (k: keyof typeof SHIP_WORDS) => word(lang, SHIP_WORDS[k].words), state = (s: ShipEntryView["state"]) => word(lang, ENTRY_WORDS[s].words);
	/** A version is known by its id, and called by its name: the tag, once it has one. */
	const called = (id: string) => v.versions.find((x) => x.id === id)?.name ?? id, alone = say("單獨上線", "ships alone"), waits = (xs: string[]) => say(`等 ${xs.join("、")}`, `waits for ${xs.join(", ")}`);
	const row = (e: ShipEntryView) => [`#${e.place} ${line(e.title, 80)}`, ago(e.since), e.guarding ? w("guarding") : "", e.repaired === undefined ? "" : say(`審查後又改了 ${e.repaired} 行`, `${e.repaired} lines changed since its review`), e.alone ? alone : "", e.waits?.length ? waits(e.waits.map((x) => line(x, 80))) : "", e.urgent ? say(`急件：${line(e.urgent)}`, `urgent: ${line(e.urgent)}`) : "", e.why ? whyLine(lang, e.why) : ""].filter(Boolean).join(" · ");
	/** Where a version is, by the furthest of its targets, and what the page says beside it. */
	const version = (x: ShipVersionView) => [
		`${x.name} ${x.entries.map((e) => `#${e.place}`).join(" ") || say("（主線本身）", "(the base itself)")}`, state(v.targets.some((t) => t.running?.version === x.id) ? "shipping" : x.live.length ? "live" : "merged"),
		x.inside ? say(`跟 ${called(x.inside)} 一起上線`, `with ${called(x.inside)}`) : "", x.alone ? alone : "", x.customersWithout ? say(`還有 ${x.customersWithout} 個地方沒有`, `${x.customersWithout} more without it`) : "",
		x.unchecked ? word(lang, uncheckedWords(v).words) : "", x.noTests ? w("noTests") : "", x.greenAfterRerun ? w("greenAfterRerun") : "", ...(x.failed ?? []).map((f) => `${w("failed")} ${nameOf(f.target)}`),
	].filter(Boolean).join(", ");
	const nameOf = (key: string) => line(v.targets.find((t) => t.target === key)?.name ?? key, 80);
	const target = (t: ShipTargetView) => [
		nameOf(t.target) === t.target ? t.target : say(`${nameOf(t.target)}（${line(t.target, 80)}）`, `${nameOf(t.target)} (${line(t.target, 80)})`), /* `hold` and `go` take the key */ t.undoFrom ? say(`${called(t.undoFrom)} 部署失敗，還沒換回去`, `${called(t.undoFrom)} failed and is not yet rolled back`) : "", t.now ? `${t.now.version ?? t.now.failed ? called((t.now.version ?? t.now.failed)!) : t.now.commit.slice(0, 7)}${t.now.foreign ? say("（不是從這裡上線的）", " (not shipped from here)") : ""} ${t.now.failed ? w("failed") : state("live")} ${ago(t.now.at)}` : "", t.said && !t.hold ? line(t.said) : "", t.unread ? w("unread") : "", t.running ? `${t.running.undo ? say("換回", "back to") : state("shipping")} ${called(t.running.version)} ${ago(t.running.since)}` : "",
		t.hold ? `${w("held")} ${whyLine(lang, t.hold.why)}` : "", t.agent ? say("agent 正在找失敗的原因", "an agent looks into the failure") : "", t.yes ? `${w("asks")} ${whyLine(lang, t.yes.why)}` : "", t.notNow ? `${w("notNow")} ${line(t.notNow.line)}` : "", t.next ? say(`下一版 ${called(t.next)}`, `next ${called(t.next)}`) : "", t.waits && t.after ? waits([nameOf(t.after)]) : "",
		t.planAt === undefined ? "" : say(`${since(lang, t.planAt - v.readAt)}後問你`, `asks you in ${since(lang, t.planAt - v.readAt)}`),
	].filter(Boolean).join(" · ");
	const out = [`${w("list")} · ${v.repo} · ${v.base}${v.on === "on" ? "" : say(v.on === "off" ? "（關著）" : "（還沒開始）", v.on === "off" ? " (off)" : " (not started)")}`], { join, stop } = v.lane;
	if (stop) out.push(`${w("stopped")} · ${whyLine(lang, stop.why)} · ${ago(stop.since)}${stop.told ? say(`，已告訴 ${stop.told.name}`, `, told ${stop.told.name}`) : ""}${stop.next.is === "until" ? say(`，${since(lang, stop.next.at - v.readAt)}後${stop.his ? "繼續" : "再試"}`, `, ${stop.his ? "goes on" : "tries again"} in ${since(lang, stop.next.at - v.readAt)}`) : ""}`);
	if (join) {
		const doing = join.steps.find((s) => s.state === "doing" || s.state === "failed");
		out.push([`${state("joining")} ${join.version}`, doing ? `${word(lang, STEP_WORDS[doing.is as keyof typeof STEP_WORDS])}${doing.at === undefined ? "" : ` ${ago(doing.at)}`}` : "", say(`第 ${join.round} 輪`, `round ${join.round}`)].filter(Boolean).join(" · "));
	}
	for (const s of ["joining", "ready", "back", "gone"] as const) for (const e of v.entries.filter((x) => x.state === s)) out.push(s === "joining" ? `  ${row(e)}` : `${state(s)} ${row(e)}`);
	if (v.versions.length) out.push(`${say("最近", "Latest")} ${v.versions.slice(0, 5).map(version).join(" · ")}`);
	if (!v.targetsLater) for (const t of v.targets) out.push(`  ${target(t)}`);
	if (v.targetsLater) out.push(`${v.found.targets.join(", ")}: ${w("targetsLater")}`);
	if (out.length === 1) out.push(say("沒有等著合併的。", "Nothing waits."));
	return out.join("\n");
}
