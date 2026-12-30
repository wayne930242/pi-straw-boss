import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type TSchema, Type } from "typebox";
import type { Ask } from "../host.ts";
import { localeOf } from "../locale.ts";
import type { Kit } from "../state.ts";
import { ACTS, actWords, expired, fits, inForce, projectOf, readRules, type Rule, ruleLine, stamp } from "./record.ts";
import { ruleWords } from "./words.ts";

// `boss_rule` (docs/specs/2026-12-29-rules.md, The tool): a main or a tower records what the boss ruled, and what he ended. The server checks his words against the witness (src/server/ruleops.ts).

export const RULE_TOOL = "boss_rule";
export const RULE_DESCRIPTION = "He states one: add at once. Temporary: rule (until; acts stop). Personal: preference. Team practice: project file. System change: ticket. add: kind, scope, quote, means in his language ≤80. Preference: lift/replaces on later quote; withdraw your mistake. Rule: lift/ask by id (scope: part). except: exception, for, why.";
const list = (items: TSchema = Type.String()) => Type.Optional(Type.Array(items));
const one = () => Type.Optional(Type.String());
export const ruleParameters = () => Type.Object({
	action: Type.String({ enum: ["add", "lift", "withdraw", "ask", "except", "list"] }), id: one(), quote: one(), means: one(),
	kind: Type.Optional(Type.String({ enum: ["rule", "preference"] })), acts: list(Type.String({ enum: [...ACTS] })),
	scope: Type.Optional(Type.Object({}, { additionalProperties: Type.Array(Type.String()), description: "projects, paths (absolute), roles, tickets, mains; {} all" })), // the server checks the names
	exceptions: list(Type.Object({ text: Type.String(), urgent: Type.Optional(Type.Boolean()) })),
	until: Type.Optional(Type.String({ description: "date, event:…, lift" })), replaces: one(),
	exception: Type.Optional(Type.Integer()), for: one(), why: one(), all: Type.Optional(Type.Boolean()),
});

export function createRuleTool({ pi, cfg, s, guiDir, me, role, tell }: Kit, d: { ask: Ask | undefined; /** Shows him a card here (waitask.ts), and says what he did with it. */ card?(at: { workspace: string; id: string }, signal: AbortSignal | undefined, ctx: ExtensionContext): Promise<string>; remote(): boolean; repos?(cwd: string): readonly string[] }) {
	const holds = () => role() === "main" || role() === "tower";
	let registered = false;
	// For a main and a tower alone, and always in sight: a session that does not see it will not record.
	pi.on("before_agent_start", () => {
		if (!registered) return;
		const active = pi.getActiveTools(), want = holds() ? [...new Set([...active, RULE_TOOL])] : active.filter((n) => n !== RULE_TOOL);
		if (active.length !== want.length) pi.setActiveTools(want);
	});
	const reply = (text: string, details: Record<string, unknown> = {}) => ({ content: [{ type: "text" as const, text }], details });
	return { addTool() {
		if (registered) return;
		registered = true;
		pi.registerTool({
			name: RULE_TOOL, label: RULE_TOOL, description: RULE_DESCRIPTION, parameters: ruleParameters(), defaultActive: false,
			execute: async (_id, params, signal, _update, ctx) => {
				if (!holds()) throw new Error("Only a tab's main or a tower keeps the boss's rules: tell your main what he said");
				if (s.remoteOrigin || d.remote()) throw new Error("A teammate's turn does not touch the boss's rules");
				const { action, ...args } = params, now = cfg.now();
				if (action === "list") {
					const { file, odd, problem } = readRules(guiDir), cwd = ctx?.cwd ?? cfg.cwd(), at = { projects: [projectOf(cwd), ...(d.repos?.(cwd) ?? []).map(projectOf)], role: role(), sessions: [me()] };
					const state = (r: Rule) => (r.ended ? `${r.ended.why} ${stamp(r.ended.at)}${r.ended.by ? ` by ${r.ended.by}` : ""}` : expired(r, now) ? `expired ${stamp(r.end.at!)}` : "in force");
					const rows = file.rules.filter((r) => params.all || (inForce(r, now) && fits(guiDir, r.scope, at, true)));
					return reply([...(problem ? [`Not readable now, the last good reading: ${problem}`] : []), ...(rows.length ? rows.map((r) => `${ruleLine(r)} (${state(r)}; ${r.about ? `asked 「${r.about}」, ` : ""}he said 「${r.quote}」 ${stamp(r.said.at)}; noted by ${r.by.name})`) : ["No rule in force for you."]), ...(odd.length ? [`Not understood by this sb, so they stop nothing here: ${odd.join(", ")}.`] : [])].join("\n"), { ids: rows.map((r) => r.id) });
				}
				if (action === "add" && args.scope === undefined) throw new Error(`Give scope: ${JSON.stringify({ projects: [projectOf(ctx?.cwd ?? cfg.cwd())] })} or {} for all. Lasting team practice belongs in a project file.`);
				if (!d.ask) throw new Error("No sb server answers this session: nothing was recorded");
				const got = await d.ask({ cmd: "rule", op: action, session: me(), name: pi.getSessionName() || s.ownName || me().slice(0, 8), args: action === "ask" ? { ...args, workspace: s.at?.workspaceId, role: role(), lang: localeOf(cfg.env, guiDir) } : args }, { start: "auto" });
				if (!got.ok) throw new Error(`Nothing was recorded: ${String(got.error ?? "the sb server gave no answer")}`);
				const r = got.rule as Rule, w = ruleWords(localeOf(cfg.env, guiDir)), details = { id: r.id, rev: r.rev, means: r.means }, back = got.back as string | undefined;
				if (got.already) return reply(`${r.id} had ended already (${r.ended ? `${r.ended.why} at ${stamp(r.ended.at)} by ${r.ended.by ?? "the boss"}` : `expired at ${stamp(r.end.at!)}`}): it stops nothing now.`, details);
				if (action === "withdraw") return tell(w.withdrawn(r, back)), reply(`Withdrew ${r.id} and erased its words.${back ? ` ${back} is in force again.` : ""}`, { id: r.id });
				if (got.again) return reply(`${r.id} says this already: ${ruleLine(r)} That he said it again is noted.`, details);
				if (action === "ask") {
					const at = got.card as { workspace: string; id: string; other?: true };
					const shown = await d.card?.(at, signal, ctx).catch((e: Error) => `${at.id}: not shown here (${e.message})`) ?? "";
					const after = readRules(guiDir).file.rules.find((x) => x.id === r.id) ?? r, part = after.except?.at(-1), eased = (after.except?.length ?? 0) > (r.except?.length ?? 0);
					if (after.ended) return tell(w.lifted(after)), reply(`${shown.startsWith(`${at.id}: the boss chose `) ? `${shown}\n` : ""}He ended ${r.id}, everywhere. The sessions in scope read it at their next run: message nobody about it.`, details);
					return reply(`${shown}\n${eased ? `${r.id} stands, and lets this through: ${part!.text}.` : `${r.id} stands. Only his press on this card ends it; words he gives there are for you to follow, not a lift.`}${at.other ? " The card was open before and does not offer the part you named." : ""} Do not ask again unless he brings it up; if he answers later, you are told.`, details);
				}
				if (got.was) return reply(`These words are ${r.id} already: ${ruleLine(r)}`, details);
				// sb itself shows him what was taken from his words, where he said them.
				if (action === "add") return tell(w.made(r) + (r.replaces ? w.replaced(r) : "")), reply(`Recorded ${r.id}: ${ruleLine(r)}${r.about ? ` With the question he answered: 「${r.about}」.` : ""} sb showed him this line and tells the sessions in scope at their next run: message nobody about it.${got.beside ? ` ${String(got.beside)} stays in force beside it; only he ends or narrows it: boss_rule {"action":"ask","id":"${String(got.beside)}"}.` : ""}`, details);
				if (got.opened) return tell(w.opened(r)), reply(`${r.id} goes on, for ${actWords(r.acts)} alone: his words opened the rest.`, details);
				if (action === "lift") return tell(w.lifted(r)), reply(`${r.id} is lifted everywhere. The sessions in scope read it at their next run: message nobody about it.`, details);
				return tell(w.used(r)), reply(`Declared for ${r.id}: one act of this session passes in the next 10 minutes. He was shown it. Call again now.`, details);
			},
		});
	} };
}
