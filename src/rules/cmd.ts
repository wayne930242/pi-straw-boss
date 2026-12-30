import type { Ask } from "../host.ts";
import type { Locale } from "../locale.ts";
import { inForce, readRules, type Rule } from "./record.ts";
import { ruleWords } from "./words.ts";

/** `/boss rule [list | lift R1 | undo R1]`: the boss's own typed command, so the act itself is his word. No tool reaches it. */
export async function runRuleCommand(args: string, d: { stateDir: string; lang: Locale; now(): number; interactive: boolean; session: string; name: string; ask: Ask | undefined; tell(text: string, level?: "info" | "warning" | "error"): void }): Promise<void> {
	const w = ruleWords(d.lang), line = args.trim(), act = /^(lift|undo)\s+(R\d+)$/i.exec(line);
	if (line === "" || line === "list") {
		const { file, odd, problem } = readRules(d.stateDir), rules = file.rules.filter((r) => inForce(r, d.now()));
		return d.tell([...(problem ? [problem] : []), ...(rules.length ? [w.head(rules.length), ...rules.map(w.row)] : [w.none]), ...(odd.length ? [w.odd(odd)] : [])].join("\n"), problem ? "warning" : "info");
	}
	if (!act) return d.tell(w.usage, "warning");
	if (!d.interactive) return d.tell(w.noUi, "error");
	const id = act[2]!.toUpperCase(), read = readRules(d.stateDir);
	if (!read.problem && !read.file.rules.some((r) => r.id === id)) return d.tell(read.odd.includes(id) ? w.odd([id]) : w.unknown(id), "warning");
	const undo = act[1]!.toLowerCase() === "undo";
	const reply = await d.ask?.({ cmd: "rule", op: undo ? "own-undo" : "own-lift", session: d.session, name: d.name, args: { id } }, { start: "auto" });
	if (!reply?.ok) return d.tell(w.failed(String(reply?.error ?? "no server")), "error");
	const rule = reply.rule as Rule;
	d.tell(typeof reply.clash === "string" ? w.clash(rule, reply.clash) : reply.restored ? w.restored(rule) : reply.already ? w.already(rule) : undo ? w.undone(rule, reply.back as string | undefined) : w.lifted(rule));
}
