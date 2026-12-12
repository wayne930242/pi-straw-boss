import assert from "node:assert/strict";
import { test } from "node:test";
import { toolRenderers } from "../src/host/tool-renderers.ts";

// Maestro marks a launch whose routed model was dropped and replaced (runtimePlan.substitution); the boss sees it under the launch line.
const theme = { fg: (_: string, text: string) => text, bold: (text: string) => text } as never;
const render = (details: Record<string, unknown>) =>
	toolRenderers.subagent!.renderResult!({ content: [], details } as never, { expanded: false, isPartial: false } as never, theme, undefined as never)
		.render(400)
		.map((line) => line.trimEnd());

test("a started launch whose routed model was replaced shows the loud line under its title", () => {
	const lines = render({
		status: "started",
		name: "login-api",
		model: "claude-bridge/claude-opus-5-5",
		thinking: "high",
		runtimePlan: {
			model: "claude-bridge/claude-opus-5-5",
			substitution: { requested: "openai-codex/gpt-6.3-astra", reason: "openai-codex/gpt-6.3-astra is not in this session's enabledModels / --models" },
		},
	});
	assert.deepEqual(lines, [
		"▸ login-api — claude-bridge/claude-opus-5-5 · high",
		"⚠ MODEL SUBSTITUTED: requested openai-codex/gpt-6.3-astra, using claude-bridge/claude-opus-5-5 (openai-codex/gpt-6.3-astra is not in this session's enabledModels / --models)",
	]);
});

test("a started launch on its routed model stays one line", () => {
	const lines = render({ status: "started", name: "login-api", model: "p/m", runtimePlan: { model: "p/m" } });
	assert.deepEqual(lines, ["▸ login-api — p/m"]);
});
