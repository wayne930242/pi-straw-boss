import { isDeepStrictEqual } from "node:util";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Here } from "../heremark.ts";
import { terminalOnlyOpts } from "../intercept.ts";
import type { Kit } from "../state.ts";
import { ledgerOfBranch } from "../todo/replay.ts";
import type { WrapMode } from "./backlog.ts";

export interface WrapCommand {
	commandStarted(): () => void;
	refusal(text: string): string | undefined;
	command(ctx: ExtensionContext, mode: WrapMode, summary?: string): Promise<void>;
}
const save = "Save unfinished personal todos to this project's local ttt backlog";
const leave = "Leave unfinished personal todos in this conversation";
export const WRAP_ARGUMENTS = Object.entries({ wrap: "Choose where unfinished work stays, then wrap up", "wrap save": save, "wrap leave": leave })
	.map(([value, description]) => ({ value, label: value, description }));

export async function runWrapCommand({ tell, me, s }: Kit, ctx: ExtensionContext, line: string, wrap: WrapCommand, here: Here) {
	const parsed = /^wrap(?:\s+(save|leave)(?:\s+([\s\S]+))?)?$/.exec(line);
	if (!parsed) return tell("Usage: /boss wrap [save|leave [summary]]", "warning");
	const session = ctx.sessionManager.getSessionId(), main = me(), cwd = ctx.cwd;
	const ready = () => {
		if (!ctx.isIdle()) throw new Error("A turn is running; wrap after it ends");
		if (ctx.sessionManager.getSessionId() !== session || me() !== main || ctx.cwd !== cwd) throw new Error("Session or project changed. Choose again.");
		const refusal = wrap.refusal("wrap");
		if (refusal) throw new Error(refusal);
	};
	ready();
	let mode: string | undefined = parsed[1];
	if (!mode) {
		if (!ctx.hasUI) return tell("Choose /boss wrap save or /boss wrap leave in a pi terminal.", "warning");
		const before = structuredClone(ledgerOfBranch(s.branch()));
		const choice = await here(() => { ready(); return ctx.ui.select("Where should unfinished work stay?", [save, leave], terminalOnlyOpts()); });
		if (!choice) return;
		if (!isDeepStrictEqual(before, ledgerOfBranch(s.branch()))) throw new Error("The todo list changed. Choose again.");
		mode = choice === save ? "save" : choice === leave ? "leave" : undefined;
	}
	if (mode !== "save" && mode !== "leave") return;
	ready();
	await wrap.command(ctx, mode, parsed[2]);
}
