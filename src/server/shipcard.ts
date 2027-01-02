import { readAuto } from "../autostate.ts";
import { orderWords, WHY_WORDS } from "../contracts/ship.ts";
import { HEAD_KEY } from "../headkey.ts";
import type { Question } from "../ship/allow.ts";
import { type Lang, line, plain, sayIn, word } from "../ship/words.ts";
import type { Slot } from "./record.ts";
import { addCardWait, type Entry, lapsed, readMemory, resolveWait, type ShipCardAsk, updateMemory } from "./towermemory.ts";
import { listServices, readHeadService, readService, towerKeys } from "./towerstore.ts";
import type { Card } from "./waitcard.ts";

// sb's own card for his yes to a target (docs/specs/2027-01-01-ship-registry.md, "His yes to a target"): a wait card, as the one about a rule is (rulecard.ts), so his pane, the page and the phone show the same one. No word of it is an
// agent's, and the press is read by the option's place. What he is asked stands in the registry: a card whose question changed closes, and a new one is written. Without a tower to hold it, or where its commands are too long for a card, the list asks alone.

export type ShipAsk = Question & { repo: string; name: string };
export const DEPLOY = 0;
const CARD_MAX = 3500;
export function shipCard(q: ShipAsk, lang: Lang): Card | undefined {
	const say = sayIn(lang), free = q.asks.every((x) => x.why === "asked-before"), names = q.asks.map((x) => line(x.name, 80)).join(say("、", ", "));
	const order = (after?: string) => word(lang, orderWords(after === undefined ? undefined : line(after, 80)));
	const rows = q.asks.map((x) => `${line(x.name, 80)}${say("（", " (")}${word(lang, WHY_WORDS[x.why])}${say("）：", "): ")}${plain(x.command)}${x.before === undefined ? "" : say(`（原本是：${plain(x.before)}）`, ` (before: ${plain(x.before)})`)}${x.after === undefined && !x.was ? "" : `${say("；", "; ")}${order(x.after)}`}${x.was ? say(`（原本是：${order(x.was.after)}）`, ` (before: ${order(x.was.after)})`) : ""}`);
	const card: Card = {
		type: "choice", lang: lang === "zh" ? "zh-TW" : "en", happened: `${say(`${q.name} 的部署指令，同意之前什麼都不會跑：`, `The deploy commands of ${q.name}. Nothing runs before your yes:`)}\n${rows.join("\n")}`,
		do: free ? say(`${names} 以前每一版都先問你。以後新的版本要不經過你就自己上線嗎？`, `${names} asked you before each version until now. Should new versions go live there without asking you?`) : say(`要讓新的版本自動部署到 ${names} 嗎？`, `Should new versions deploy to ${names} by themselves?`),
		options: [{ label: say("可以上線", "Deploy there"), then: say("測試通過、合併後的版本會用上面的指令自己部署過去。指令或部署的先後改了會再問你。", "What passed its tests and is merged deploys there by the commands above. A changed command or order asks you again.") }, { label: say("先不要", "Not yet"), then: say("那裡維持現狀。要改變主意，在上線清單上按同意。", "It stays as it is. To change your mind, press yes on the ship list.") }],
	};
	return card.happened.length + card.do.length > CARD_MAX ? undefined : card;
}

interface Kept { workspace: string; entry: Entry & { shipAsk: ShipCardAsk } }
export function createShipCards(d: { slot: Slot; now(): number; lang(): Lang; /** Undefined where no repository ever used ship: then no tower is read for it. */ asks(): ShipAsk[] | undefined; log(event: string, facts: Record<string, string | number | boolean>): void }) {
	const { slot } = d, cards = (): Kept[] => [HEAD_KEY, ...towerKeys(slot)].flatMap((workspace) => readMemory(slot, workspace, d.now()).memory.entries.flatMap((entry) => (entry.shipAsk ? [{ workspace, entry: entry as Kept["entry"] }] : [])));
	const close = ({ workspace, entry }: Kept) => void updateMemory(slot, workspace, d.now(), (m) => { delete resolveWait(m, entry.id, undefined, d.now()).shipAsk; }); // without its question: should that be asked again, it gets a card of its own
	const held = (workspace: string) => Boolean(workspace === HEAD_KEY ? readHeadService(slot) : readService(slot, workspace));
	return {
		/** One card he can press for each question, and none for a question that is over. One he put off, or that an agent closed, does not come back while the tower remembers it, a day: the list asks on. */
		sync(): void {
			try {
				const asks = d.asks();
				if (!asks) return;
				const now = d.now(), all = cards();
				if (!asks.length && !all.length) return;
				const open = all.filter((c) => c.entry.state !== "resolved"), ours = (c: Kept, q: ShipAsk) => c.entry.shipAsk.repo === q.repo && c.entry.shipAsk.id === q.id, good = open.filter((c) => asks.some((q) => ours(c, q)) && ["open", "answered"].includes(c.entry.state!) && !lapsed(c.entry, now) && held(c.workspace));
				for (const c of open) if (!good.includes(c)) close(c);
				const workspace = readHeadService(slot) ? HEAD_KEY : listServices(slot)[0]?.workspace;
				for (const q of workspace ? asks : []) {
					if (good.some((c) => ours(c, q)) || all.some((c) => ours(c, q) && (c.entry.press || c.entry.state === "resolved"))) continue;
					const card = shipCard(q, d.lang()), auto = readAuto(slot.stateDir);
					if (card) updateMemory(slot, workspace!, now, (m) => { addCardWait(m, now, "ship", { ok: true, card, from: "self" }, undefined, auto.kind === "ok" && auto.state.on).shipAsk = { repo: q.repo, id: q.id }; });
				}
			} catch (error) { d.log("ship-card-failed", { error: (error as Error).message.slice(0, 300) }); } // the list asks all the same
		},
	};
}
