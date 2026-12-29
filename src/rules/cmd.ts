import type { Ask } from "../host.ts";
import type { Locale } from "../locale.ts";
import { inForce, readRules, type Rule } from "./record.ts";
import { ruleWords } from "./words.ts";

/** `/boss rule [list | lift R1 | undo R1]`: the boss's own typed command, so the act itself is his word. No tool reaches it. */
export async function runRuleCommand(args: string, d: { stateDir: string; lang: Locale; now(): number; interactive: boolean; session: string; name: string; ask: Ask | undefined; tell(text: string, level?: "info" | "warning" | "error"): void }): Promise<void> {
	const w = ruleWords(d.lang), line = args.trim(), act = /^(lift|undo)\s+(R\d+)$/i.exec(line);
	if (line === "" || line === "list") {
		const { file, problem } = readRules(d.stateDir), rules = file.rules.filter((r) => inForce(r, d.now()));
		return d.tell([...(problem ? [problem] : []), ...(rules.length ? [w.head(rules.length), ...rules.map(w.row)] : [w.none])].join("\n"), problem ? "warning" : "info");
	}
	if (!act) return d.tell(w.usage, "warning");
	if (!d.interactive) return d.tell(w.noUi, "error");
	const undo = act[1]!.toLowerCase() === "undo";
	const reply = await d.ask?.({ cmd: "rule", op: undo ? "own-undo" : "own-lift", session: d.session, name: d.name, args: { id: act[2] } }, { start: "auto" });
	if (!reply?.ok) return d.tell(String(reply?.error ?? "no server"), "error");
	const rule = reply.rule as Rule;
	d.tell(reply.already ? w.already(rule) : undo ? w.undone(rule) : w.lifted(rule));
}
