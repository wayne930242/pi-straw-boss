import { LIMITS } from "../link/kinds.ts";
import type { WaitKind } from "./linkwaits.ts";

/** The words of the router in sb's locale: every line it writes is the code's; a peer's words appear only quoted and marked as theirs (D11). */
export const WORDS = {
	en: {
		happened: (label: string, what: string, kind: WaitKind) => kind === "incident" ? `${label} (teammate device) reports a problem that touches work here: «${what}».` : kind === "question" ? `${label} (teammate device) asks this computer's standing main: «${what}».` : `${label} (teammate device) waits on this computer: «${what}».`,
		quoted: (excerpt: string) => ` Its message, in the teammate's words: «${excerpt}».`,
		told: (names: string[]) => names.length ? ` Told ${names.join(", ")}, gone without answering.` : " No main here to tell.",
		do: (kind: WaitKind) => `Press “I'm done” once ${kind === "question" ? "it is answered" : "it is handled here"}. Press “Skip” if ${kind === "incident" ? "it is not this computer's" : "nobody here will do it"}. To say more, reply to the tower.`,
		after: (label: string) => `${label} hears which one you pressed, and this ends.`,
		more: (n: number, label: string) => ` And ${n} more from ${label}, listed once this one ends.`,
	},
	"zh-TW": {
		happened: (label: string, what: string, kind: WaitKind) => kind === "incident" ? `${label}（隊友裝置）回報一個碰到這台電腦工作的問題：「${what}」。` : kind === "question" ? `${label}（隊友裝置）問這台電腦的值守：「${what}」。` : `${label}（隊友裝置）在等這台電腦：「${what}」。`,
		quoted: (excerpt: string) => `它的訊息（隊友原話）：「${excerpt}」。`,
		told: (names: string[]) => names.length ? `已通知 ${names.join("、")}，但對方沒回覆就離開了。` : "這裡沒有可以通知的主 agent。",
		do: (kind: WaitKind) => `${kind === "question" ? "回答了" : "這裡處理好了"}就按「我做完了」；${kind === "incident" ? "不是這台電腦的事" : "這裡沒有人會做"}就按「略過」。想多說幾句，就回覆塔台。`,
		after: (label: string) => `${label} 會知道你按了哪一個，這件事就結束。`,
		more: (n: number, label: string) => ` 另有 ${n} 項來自 ${label}，這張結束後再列出。`,
	},
} as const;
/** The fold line a third card carries, in either locale (it is replaced, not added to, at each fold). */
export const MORE = / (And \d+ more( from [^;]*)?; see board_read\.|And \d+ more from .*; board_read (?:\(section waits\)|\{only:"waits"\}) lists them\.|And \d+ more from .*, listed once this one ends\.|另有 \d+ 項(來自 .*，(?:見 board_read (?:的 waits 區|\{only:"waits"\})|這張結束後再列出)|，見 board_read)。)$/u;
/** A teammate's message as a card quotes it: without its `[waits on you: …]` line, and without a first line that is the whole of `said`, which the card says already. Of a first line that `said` holds cut short, the part it leaves out stays: cut by the card, which adds "…", or in `what` by the wire's limit in bytes, which adds nothing. */
export function unsaid(text: string, said: string, what = said): string {
	const [first = "", ...rest] = text.replace(/^\[waits on you: [^\]\n]*\]\s*/, "").trimStart().split("\n"), fold = (s: string) => s.replace(/\s+/g, " ").trim();
	const line = fold(first), known = fold(said), part = known.replace(/…$/, "").trimEnd(), cutShort = (known.endsWith("…") && Array.from(known).length >= 100) || Buffer.byteLength(what) >= LIMITS.stopReason - 5;
	if (line === known) return rest.join("\n");
	return cutShort && line.startsWith(part) ? [`…${line.slice(part.length)}`, ...rest].join("\n") : [first, ...rest].join("\n");
}
