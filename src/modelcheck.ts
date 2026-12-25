import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ModelMiss } from "./capacity.ts";
import { agentDirOf } from "./doctor.ts";
import type { Kit } from "./state.ts";

// Whether a new session of a main runs on the model that was wanted (boss 2026-12-25, docs/specs/2026-11-24-capacity.md "The model a main runs on"). pi chooses a session's model itself, before any extension runs in it
// (`findInitialModel` in its core/model-resolver.js): a default of settings.json that the catalog of its process does not hold, or that has no login there, falls through to its provider's own default and pi returns no message. A
// boss_rotate keeps the old process, and with it the catalog of the day it started. sb cannot choose for pi, so it compares once at the start and says what it finds.

type Registry = Pick<ExtensionContext["modelRegistry"], "find" | "hasConfiguredAuth">;
const ref = (provider: unknown, id: unknown) => (typeof provider === "string" && provider && typeof id === "string" && id ? `${provider}/${id}` : undefined);

/** `defaultProvider`/`defaultModel` of settings.json, a trusted project's before the agent folder's; none when neither names one. */
export function defaultModel(agentDir: string, project?: string): string | undefined {
	const all = [join(agentDir, "settings.json"), ...(project ? [join(project, ".pi", "settings.json")] : [])].map((file) => {
		try { return JSON.parse(readFileSync(file, "utf8")) as { defaultProvider?: unknown; defaultModel?: unknown } | null; } catch { return null; }
	});
	return ref(all.findLast((s) => s?.defaultProvider !== undefined)?.defaultProvider, all.findLast((s) => s?.defaultModel !== undefined)?.defaultModel);
}

/** The model the entries of a session with a history name last: its last choice, or what last answered. None for a session that has not answered yet. */
export function lastModel(entries: readonly unknown[]): string | undefined {
	let last: string | undefined, answered = false;
	for (const e of entries as { type?: string; provider?: unknown; modelId?: unknown; message?: { role?: string; provider?: unknown; model?: unknown } }[]) {
		if (e?.type === "model_change") last = ref(e.provider, e.modelId) ?? last;
		else if (e?.type === "message" && e.message?.role === "assistant") [answered, last] = [true, last ?? ref(e.message.provider, e.message.model)];
	}
	return answered ? last : undefined;
}

export function modelMiss(o: { wanted: string | undefined; model: { provider: string; id: string } | undefined; registry?: Registry | undefined; now: number; upMs: number }): ModelMiss | undefined {
	const runs = ref(o.model?.provider, o.model?.id) ?? "no model", at = o.wanted?.indexOf("/") ?? -1;
	if (!o.wanted || at < 1 || runs === o.wanted) return undefined;
	const days = Math.floor(o.upMs / 86_400_000), found = o.registry?.find(o.wanted.slice(0, at), o.wanted.slice(at + 1));
	const why = !o.registry ? "" : !found ? `the pi of this pane${days >= 1 ? `, started ${days} d ago,` : ""} does not know that model` : !o.registry.hasConfiguredAuth(found) ? "the pi of this pane has no login for its provider" : "pi chose another (enabledModels, or a --model of its start)";
	return { wanted: o.wanted, runs, why, at: o.now };
}

/** The model `--model` gives this pi, and so every session it starts: exact (`provider/id`, without a thinking level), `null` for a pattern pi resolves, `undefined` without the flag. */
export function givenModel(argv: readonly string[]): string | null | undefined {
	const at = argv.lastIndexOf("--model");
	if (at < 0) return undefined;
	const given = (argv[at + 1] ?? "").replace(/:(?:off|minimal|low|medium|high|xhigh|max)$/, "");
	return /^[^\s/*?]+\/[^\s*?]+$/.test(given) && !argv.includes("--provider") ? given : null;
}

/** What the main reads in its first message. */
export const missText = (m: ModelMiss) => `sb: you run on ${m.runs}, not on ${m.wanted}, the model this main should have${m.why ? `: ${m.why}` : ""}. Your tower is told. A new pi process reads the models again; /model changes it here.`;

/**
 * The check of one session, on an unattended device: a function session.ts calls once for a main that continues another, or that sb opened. It answers what the main reads, and hands the miss to `set` (its capacity file, which
 * the server tells its tower and the controller's side from). A model chosen later in the session ends the miss.
 */
export function createModelCheck({ pi, cfg }: Pick<Kit, "pi" | "cfg">, o: { attended(): boolean; set(miss: ModelMiss | undefined): void; argv?: readonly string[] }): () => string | undefined {
	let ctx: ExtensionContext | undefined, model: ExtensionContext["model"];
	pi.on("session_start", (_e, c) => { [ctx, model] = [c, c.model]; });
	pi.on("model_select", (e) => { if (e.source !== "restore") o.set(undefined); });
	return () => {
		if (!ctx || o.attended()) return undefined;
		const given = givenModel(o.argv ?? process.argv), trusted = ctx.isProjectTrusted?.() === true;
		const wanted = given === null ? undefined : given ?? lastModel(ctx.sessionManager.getBranch()) ?? defaultModel(agentDirOf(cfg.env), trusted ? ctx.cwd : undefined);
		const miss = modelMiss({ wanted, model, registry: ctx.modelRegistry, now: cfg.now(), upMs: process.uptime() * 1000 });
		o.set(miss);
		return miss && missText(miss);
	};
}
