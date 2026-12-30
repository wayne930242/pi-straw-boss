import { activateNamed } from './deferred.ts';
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type ExtensionAPI, type ExtensionContext, getPackageDir, VERSION as PI_VERSION } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { execFileSyncExe } from "./exe.mjs";
import { maestroPin, pinText } from "./host/pin.ts";
import { mainModelWarning } from "./host/main-model.ts";
import { hostState } from "./host/state.ts";
import { agentDirOf, diagnose, type DoctorFacts, type DoctorReport, type DoctorRole, gitInstallDir, LOAD_STAMP_KEY, type LoadStamp, packageName, pinOf, renderDoctor, selfCheckText, settingsPackages } from "./doctor.ts";

// The doctor in this process (docs/how-it-works.md#the-doctor): the sb_doctor tool, /boss doctor (boss.ts), and the self-check at each session start. Every session in a pane gets the
// self-check, a child too, which never warns (doctor.ts selfCheckText); the tool and the command go to the sessions that are no child. What this process has is read here; what it means is doctor.ts's.

export const DOCTOR_MESSAGE = "sb-doctor";
const DESCRIPTION = "Before assuming a missing tool: check subagent, intercom, todo, MonitorCreate registration/activation, subagent host and freshness, and next steps.";

export interface DoctorDeps {
	env: NodeJS.ProcessEnv;
	role: () => DoctorRole;
	tell?: (text: string, level: "info" | "warning" | "error") => void;
	/** HEAD of a checkout (git rev-parse), for the stale check; undefined when it cannot be read. */
	headOf?: (dir: string) => string | undefined;
	/** The version of the pi installed on disk now (its package.json), against the one running. */
	piInstalled?: () => string | undefined;
}

const gitHead = (dir: string) => {
	try {
		return String(execFileSyncExe("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8", timeout: 5_000, killSignal: "SIGKILL", stdio: ["ignore", "pipe", "ignore"] })).trim() || undefined;
	} catch {
		return undefined;
	}
};
const diskPi = () => {
	try {
		return (JSON.parse(readFileSync(join(getPackageDir(), "package.json"), "utf8")) as { version?: string }).version;
	} catch {
		return undefined;
	}
};

/** What this process has: its tools, active set, the load stamp, the settings, and, with `deep`, the installed builds (a git call and a file read). */
export function liveFacts(pi: ExtensionAPI, ctx: Pick<ExtensionContext, "model"> | undefined, d: DoctorDeps, deep: boolean): DoctorFacts {
	const agentDir = agentDirOf(d.env), entries = settingsPackages(agentDir), herdr = entries.find((e) => packageName(e) === "pi-herdr-agents");
	const stamp = (globalThis as Record<symbol, LoadStamp | undefined>)[LOAD_STAMP_KEY];
	const install = deep && herdr !== undefined ? gitInstallDir(agentDir, herdr) : undefined;
	let ttsr: string | undefined;
	if (deep) pi.events?.emit("sb:ttsr:status", (reason: string) => { ttsr = reason; });
	return {
		...(ttsr ? { ttsr } : {}),
		role: d.role(),
		denied: (d.env.PI_DENY_TOOLS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
		packages: entries.map(packageName).filter((n): n is string => Boolean(n)),
		tools: pi.getAllTools().map((t) => ({ name: t.name, exposure: t.exposure, source: t.sourceInfo?.source })),
		active: pi.getActiveTools(),
		...(stamp ? { stamp } : {}),
		...(deep ? { installed: { pin: pinOf(herdr), head: install ? (d.headOf ?? gitHead)(install) : undefined }, pi: { running: PI_VERSION, installed: (d.piInstalled ?? diskPi)() } } : {}),
		provider: ctx?.model?.provider,
		model: ctx?.model?.id,
		host: { state: hostState(), ...(deep ? { maestro: pinText(maestroPin()) } : {}) },
	};
}

export interface Doctor {
	/** Registers sb_doctor, once: at the join, as the other net tools are (a session off the net registers no tool). */
	addTool(): void;
	report(ctx: Pick<ExtensionContext, "model"> | undefined): DoctorReport;
	/** H2's fix: the expected tools that are registered and inactive are made active again; the names it added. */
	fix(): string[];
}

export function registerDoctor(pi: ExtensionAPI, d: DoctorDeps): Doctor {
	const report = (ctx: Pick<ExtensionContext, "model"> | undefined, deep = true) => diagnose(liveFacts(pi, ctx, d, deep));
	// Check once at the first turn after each session start, when every extension has registered its tools.
	let pending = false;
	pi.on("session_start", () => void (pending = true));
	pi.on("before_agent_start", (_event, ctx) => {
		if (!pending || hostState()?.state === "pending") return; // the host registers its tools after an awaited load: a first turn right after a reload can come before it
		pending = false;
		const text = selfCheckText(report(ctx, false));
		if (!text) return;
		activateNamed(pi, text);
		if (ctx?.hasUI) ctx.ui.notify(text, "warning");
		else d.tell?.(text, "warning");
		return { message: { customType: DOCTOR_MESSAGE, content: text, display: true } };
	});
	let added = false;
	const addTool = () => {
		if (added) return;
		added = true;
		pi.registerTool({
			name: "sb_doctor", label: "sb_doctor", exposure: 'deferred', description: DESCRIPTION, parameters: Type.Object({}),
			execute: async (_id, _params, _signal, _update, ctx) => {
				const r = report(ctx);
				let issue: string | undefined;
				if (ctx?.modelRegistry) try { issue = mainModelWarning(ctx, ctx.cwd); } catch (error) { issue = (error as Error).message; }
				return { content: [{ type: "text", text: renderDoctor(r) + (issue ? `\nmainModel: ${issue}` : "") }], details: issue ? { ...r, mainModel: issue } : r };
			},
		});
	};
	return {
		addTool,
		report,
		fix: () => {
			const r = report(undefined, false), add = r.missing.filter((t) => t.state === "inactive").map((t) => t.name);
			if (add.length) pi.setActiveTools([...new Set([...pi.getActiveTools(), ...add])]);
			return add;
		},
	};
}
