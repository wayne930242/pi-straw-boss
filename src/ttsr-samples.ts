import { runInNewContext } from "node:vm";
import { buildRule, interrupts, parseFrontmatter, toolDigest, TtsrManager } from "./ttsr-rules.ts";

// Use the same command fixtures as weihung-basic-agent's tests/rule-fixtures.mjs.
// This manager never sees the session's role, turn count, or injections.
function check(path: string, text: string): string[] {
	const failures: string[] = [];
	const rule = buildRule(path, text, failures);
	if (!rule) return failures.length ? failures : ["TTSR could not build a stream rule from this file."];
	const { data } = parseFrontmatter(text)!;
	const blocks = [data.blocks ?? []].flat(), allows = [data.allows ?? []].flat();
	if (!blocks.length) failures.push("Provide at least one command in blocks.");
	if (!allows.length) failures.push("Provide at least one command in allows.");
	const tools = ["bash", "MonitorCreate"].filter(name => rule.scope.allowAnyTool || rule.scope.toolScopes.some(scope => scope.toolName === name.toLowerCase()));
	if (!tools.length) failures.push("The rule's scope must include bash or MonitorCreate to check command samples.");
	if (failures.length) return failures;

	const manager = new TtsrManager([rule]);
	for (const toolName of tools) {
		const blocked = (command: string) => {
			const { digest, filePaths } = toolDigest(toolName, { command });
			return manager.check(digest, { source: "tool", toolName, filePaths }).some(match => interrupts(match, "tool"));
		};
		for (const command of blocks) {
			if (!blocked(command)) failures.push(`blocks: ${toolName} would allow ${JSON.stringify(command)}.`);
			else {
				manager.markInjected([rule.name]);
				if (!blocked(command)) failures.push(`blocks: ${toolName} would allow ${JSON.stringify(command)} on a retry.`);
			}
		}
		for (const command of allows) {
			if (blocked(command)) failures.push(`allows: ${toolName} would block ${JSON.stringify(command)}.`);
		}
	}
	return failures;
}

function boundedCheck(path: string, text: string): string[] {
	try {
		// A JS timer cannot preempt RegExp.test. V8's watchdog interrupts even a single
		// runaway match. Only the fixed call is code; the proposal stays in the closure.
		return runInNewContext("check()", { check: () => check(path, text) }, { timeout: 500 });
	} catch (error) {
		return [`TTSR could not check the samples: ${(error as Error).message}. Simplify the pattern, or try again if the computer is busy.`];
	}
}

export function checkStreamRule(data: unknown): void {
	if (!data || typeof data !== "object" || !("reply" in data) || typeof data.reply !== "function") return;
	if (!("path" in data) || typeof data.path !== "string" || !("text" in data) || typeof data.text !== "string") {
		data.reply(["TTSR needs a path and rule text to check the samples."]);
		return;
	}
	data.reply(boundedCheck(data.path, data.text));
}
