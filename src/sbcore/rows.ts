import { basename } from "node:path";
import type { HerdrTab, Pane } from "../herdrmodel.ts";
import { paneId } from "./ids.ts";
import type { Session } from "./protocol.ts";

export const visible = (s: Session) => !s.ending && s.state !== "ended";
const launch = (s: Session) => `${s.id}:${s.pid}:${s.started}`;
export const marker = "piha_delegated_v1";

// Each token is a separate label: independent reporters may race. A reservation
// has no pid yet. Only the first launch (restored is null) can see those tokens.
export function tokenLabels(tokens: Record<string, string | null>, s?: Session) {
	return Object.fromEntries(Object.entries(tokens).map(([k, v]) => [`token:${k}`, v === null ? null : `${s ? launch(s) : "first"}\n${v}`]));
}
function tokens(s: Session) {
	const entries: [string, string][] = [];
	for (const [key, value] of Object.entries(s.labels)) {
		if (!key.startsWith("token:") || key === `token:${marker}`) continue;
		const at = value.indexOf("\n"), tag = value.slice(0, at);
		if (at >= 0 && (tag === launch(s) || (tag === "first" && s.life.restored == null && !s.life.losses.length))) entries.push([key.slice(6), value.slice(at + 1)]);
	}
	// The script is the whole run. Unlike a lease in detail, its identity survives a core restart.
	if (s.state === "running" && s.on_loss === "tell" && s.labels.file) entries.push([marker, "live"]);
	return Object.fromEntries(entries);
}
export function asPane(s: Session): Pane {
	const id = paneId(s.id), t = tokens(s), { tab, group, title, file } = s.labels;
	const external = s.state === "running" && s.on_loss === "tell" && !file && s.labels.worker;
	const pi = s.state === "running" && (basename(s.argv[0]!) === "pi" || t[marker] === "live");
	return {
		pane_id: id, tab_id: tab || id, workspace_id: group, terminal_id: launch(s), cwd: s.cwd, tokens: t,
		...(title && { label: title }), ...(external && { agent: external }), ...(pi && { agent: "pi" }), ...(pi && s.status && { agent_status: s.status }),
		...(file && pi && { agent_session: { value: file } }),
	};
}
export function asTabs(rows: Session[]): HerdrTab[] {
	const tabs = new Map<string, HerdrTab>();
	for (const s of rows) {
		const { tab, title, group } = s.labels, id = tab || paneId(s.id);
		if (!tab || !tabs.has(id)) tabs.set(id, { tab_id: id, workspace_id: group ?? "", label: title ?? "" });
	}
	return [...tabs.values()];
}
