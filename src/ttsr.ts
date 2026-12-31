import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { discoverRules, type LayerView } from "./ttsr-load.ts";
import { checkStreamRule } from "./ttsr-samples.ts";
import { interrupts, render, type Rule, type Source, toolDigest, TtsrManager } from "./ttsr-rules.ts";

// These names belong to the session file. Older TTSR installations wrote them too.
const ENTRY_TYPE = "ttsr_injection";
const MESSAGE_TYPE = "ttsr-injection";

export function registerTtsr(pi: ExtensionAPI): void {
	let view: LayerView | undefined;
	let refresh: ((view: LayerView) => void) | undefined;
	const resolved = (data: unknown) => {
		if (!data || typeof data !== "object" || !("cwd" in data) || typeof data.cwd !== "string") return;
		view = data as LayerView;
		refresh?.(view);
	};
	const unsubscribe = pi.events.on("pi-layers:resolved", resolved);
	pi.on("session_shutdown", unsubscribe);
	// Both old extensions register /ttsr in their factories. At session_start pi knows about both load orders.
	pi.on("session_start", (_event, ctx) => {
		const owner = pi.getCommands().find(c => c.source === "extension" && /^ttsr(:\d+)?$/.test(c.name));
		if (owner) {
			unsubscribe();
			const reason = `TTSR: sb stood down because ${owner.sourceInfo.path} registered /${owner.name}.`;
			ctx.ui.notify(reason, "warning");
			pi.on("session_shutdown", pi.events.on("sb:ttsr:status", reply => { if (typeof reply === "function") reply(reason); }));
			return;
		}
		refresh = watch(pi, ctx, view);
		if (view?.cwd !== ctx.cwd) pi.events.emit("pi-layers:query", { reply: resolved });
	});
}

function watch(pi: ExtensionAPI, ctx: ExtensionContext, view?: LayerView) {
	pi.on("session_shutdown", pi.events.on("pi-layers:check-stream-rule", checkStreamRule));
	const manager = new TtsrManager([]);
	let warnings: string[] = [];
	const buffers = new Map<string, string>();
	const pendingInterrupt = new Map<string, Rule>();
	const pendingProse = new Map<string, Rule>();
	const toolReminders = new Map<string, Rule[]>();
	const discardedTimestamps = new Set<number>();

	const historyProblems: string[] = [];
	function load(layers?: LayerView) {
		const problems = [...historyProblems];
		try {
			const discovered = discoverRules(pi, ctx.cwd, layers);
			// A later layer resolution replaces the watch list, not the turn counter or injection history.
			manager.rules = discovered.rules;
			problems.push(...discovered.warnings);
		} catch (error) {
			problems.push(`Could not load rules: ${(error as Error).message}`);
		}
		const fresh = problems.filter(problem => !warnings.includes(problem));
		warnings = problems;
		if (fresh.length > 0) ctx.ui.notify(`TTSR rule problems:\n${fresh.join("\n")}`, "warning");
	}

	pi.on("turn_start", () => {
		buffers.clear();
	});

	pi.on("turn_end", () => {
		manager.turnEnded();
	});

	pi.on("message_start", () => {
		buffers.clear();
	});

	pi.on("message_update", (event, ctx) => {
		if (manager.rules.length === 0 || pendingInterrupt.size > 0) return;
		const update = event.assistantMessageEvent;
		if (update.type !== "text_delta" && update.type !== "thinking_delta") return;
		const source: Source = update.type === "text_delta" ? "text" : "thinking";
		const key = `${source}:${update.contentIndex}`;
		const buffer = (buffers.get(key) ?? "") + update.delta;
		buffers.set(key, buffer);
		const matched = manager.check(buffer, { source });
		if (matched.length === 0) return;
		manager.markInjected(matched.map((rule) => rule.name));
		const interrupting = matched.some((rule) => interrupts(rule, source));
		for (const rule of matched) (interrupting ? pendingInterrupt : pendingProse).set(rule.name, rule);
		if (interrupting) {
			ctx.ui.notify(`TTSR: injecting rule ${[...pendingInterrupt.keys()].join(", ")}`, "warning");
			ctx.abort();
		}
	});

	pi.on("message_end", (event) => {
		const message = event.message as { role?: string; stopReason?: string; timestamp?: number };
		if (message.role !== "assistant") return;
		if (message.stopReason === "aborted" || message.stopReason === "error") {
			toolReminders.clear();
			if (pendingInterrupt.size > 0 && message.timestamp !== undefined) discardedTimestamps.add(message.timestamp);
			pendingProse.clear();
			return;
		}
		if (pendingProse.size === 0) return;
		const rules = [...pendingProse.values()];
		pendingProse.clear();
		pi.sendMessage(
			{
				customType: MESSAGE_TYPE,
				content: rules.map((rule) => render(rule)).join("\n\n"),
				display: true,
				details: { rules: rules.map((rule) => rule.name) },
			},
			{ deliverAs: "followUp", triggerTurn: true },
		);
		pi.appendEntry(ENTRY_TYPE, { rules: rules.map((rule) => rule.name) });
	});

	pi.on("agent_settled", () => {
		if (pendingInterrupt.size === 0) return;
		const rules = [...pendingInterrupt.values()];
		pendingInterrupt.clear();
		pi.appendEntry(ENTRY_TYPE, { rules: rules.map((rule) => rule.name) });
		pi.sendMessage(
			{
				customType: MESSAGE_TYPE,
				content: rules.map((rule) => render(rule, "interrupted")).join("\n\n"),
				display: true,
				details: { rules: rules.map((rule) => rule.name) },
			},
			{ triggerTurn: true },
		);
	});

	// contextMode "discard": the interrupted partial response never reaches the model again.
	pi.on("context", (event) => {
		if (discardedTimestamps.size === 0) return;
		const messages = event.messages.filter(
			(message) =>
				!(message.role === "assistant" && discardedTimestamps.has((message as { timestamp?: number }).timestamp ?? -1)),
		);
		return { messages };
	});

	pi.on("tool_call", (event, ctx) => {
		if (manager.rules.length === 0) return;
		const { digest, filePaths } = toolDigest(event.toolName, event.input as Record<string, unknown>);
		const matched = manager.check(digest, { source: "tool", toolName: event.toolName, filePaths });
		if (matched.length === 0) return;
		manager.markInjected(matched.map((rule) => rule.name));
		const blocking = matched.filter((rule) => interrupts(rule, "tool"));
		const passive = matched.filter((rule) => !interrupts(rule, "tool"));
		if (blocking.length > 0) {
			pi.appendEntry(ENTRY_TYPE, { rules: matched.map((rule) => rule.name) });
			ctx.ui.notify(`TTSR: blocked ${event.toolName} by rule ${blocking.map((rule) => rule.name).join(", ")}`, "warning");
			return {
				block: true,
				reason: [...blocking.map((rule) => render(rule, "blocking")), ...passive.map((rule) => render(rule, "passive"))].join("\n\n"),
			};
		}
		toolReminders.set(event.toolCallId, passive);
	});

	pi.on("tool_result", (event) => {
		const rules = toolReminders.get(event.toolCallId);
		if (!rules) return;
		toolReminders.delete(event.toolCallId);
		pi.appendEntry(ENTRY_TYPE, { rules: rules.map((rule) => rule.name) });
		return {
			content: [...event.content, { type: "text", text: rules.map((rule) => render(rule)).join("\n\n") }],
		};
	});

	pi.registerCommand("ttsr", {
		description: "List loaded TTSR rules and rule-file problems",
		handler: async (_args, ctx) => {
			const lines = manager.rules.map(
				(rule) => `${rule.name} [${rule.interruptMode}, ${rule.repeatMode}] ${rule.conditions.map(String).join(" | ")}  ${rule.path}`,
			);
			ctx.ui.notify(
				[`TTSR rules: ${manager.rules.length}`, ...lines, ...(warnings.length > 0 ? ["Problems:", ...warnings] : [])].join("\n"),
				"info",
			);
		},
	});
	// Register the watchers and /ttsr before reading any files or history so a load failure remains visible.
	try {
		for (const entry of ctx.sessionManager.getBranch()) {
			if (entry.type !== "custom" || entry.customType !== ENTRY_TYPE) continue;
			const names = (entry.data as { rules?: unknown })?.rules;
			if (Array.isArray(names)) manager.restore(names.filter((name): name is string => typeof name === "string"));
		}
	} catch (error) {
		historyProblems.push(`Could not restore rule history: ${(error as Error).message}`);
	}
	load(view);
	return (layers: LayerView) => { if (layers.cwd === ctx.cwd) load(layers); };
}
