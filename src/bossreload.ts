import type { ServerLook } from "./server-look.ts";

// `/boss reload [--except ID,…] [--stale] [--include-armed] [<session or name>…]`, `/boss reload status [<pass>]`, `/boss reload cancel <pass>` (docs/specs/2026-12-09-command-center.md §5): the boss's typed input only, like
// every /boss command. The sb server runs the pass (server/reloadpass.ts) and this session is its starter, so it goes last and is told the result first; the command answers once the pass started.

/** What Tab completes after /boss. */
export const RELOAD_ARGUMENTS: Record<string, string> = {
	reload: "Reload idle local sessions, this one last. Name trains, integrators and acceptance mains explicitly. --except ID,… omits sessions; --stale only older versions; --include-armed also active monitors and loops",
	"reload status": "Show the reload pass: done, waiting and why, its deadline (reload status r3: another)",
	"reload cancel": "Cancel the running reload pass: reload cancel r3",
};

/** Runs the command when `line` is a reload; false for any other line. */
export async function runBossReload(line: string, d: { server?: ServerLook; lang?: "en" | "zh-TW"; me(): string; tell(text: string, level?: "info" | "warning" | "error"): void }): Promise<boolean> {
	const words = line.split(/\s+/).filter(Boolean);
	if (words[0] !== "reload") return false;
	if (!d.server) return (d.tell("The sb server is not available in this session.", "warning"), true);
	const sub = words[1] === "status" || words[1] === "cancel" ? words[1] : undefined, rest = words.slice(sub ? 2 : 1);
	if (sub === "cancel" && rest.length !== 1) return (d.tell("Name the pass: /boss reload cancel r3", "warning"), true);
	const zh = d.lang === "zh-TW", index = sub ? -1 : rest.indexOf("--except");
	const except = index < 0 ? undefined : rest.splice(index, 2)[1]?.split(",");
	if (index >= 0 && (!except || except.some(id => !id || id.startsWith("--")))) return (d.tell(zh ? "請填要排除的工作階段：--except ID,…" : "Name sessions to exclude: --except ID,…", "warning"), true);
	const flags = new Set(rest.filter((w) => w.startsWith("--"))), names = rest.filter((w) => !w.startsWith("--"));
	const unknown = [...flags].filter((f) => sub || (f !== "--stale" && f !== "--include-armed"));
	if (unknown.length) return (d.tell(`Unknown option ${unknown[0]}: /boss reload [--except ID,…] [--stale] [--include-armed] [<name|id>…], /boss reload status [<pass>], /boss reload cancel <pass>`, "warning"), true);
	const request = sub === "status" ? { cmd: "reload-status", ...(names[0] ? { pass: names[0] } : {}) } : sub === "cancel" ? { cmd: "reload-cancel", pass: names[0] } : { cmd: "reload-start", by: "boss", session: d.me(), ...(except ? { except } : {}), ...(names.length ? { sessions: names } : {}), ...(flags.has("--stale") ? { stale: true } : {}), ...(flags.has("--include-armed") ? { armed: true } : {}) };
	const r = await d.server.ask(request, { start: "never" });
	if (!r.ok) return (d.tell(String(r.error ?? "no answer").startsWith("unknown command") ? "The sb server runs a pi-straw-boss older than the reload pass: restart it (/boss server restart), then try again." : `sb: ${String(r.error ?? "no answer")}`, "error"), true);
	const unmatched = (r.pass as { unmatched?: string[] } | undefined)?.unmatched;
	const action = r.joined ? (zh ? "已加入執行中的重載" : "Joined the running pass") : (zh ? "已啟動" : "Started");
	const last = !r.joined && !names.length && !except ? (zh ? "本工作階段若在名單內，會排在最後。" : "This session goes last if targeted. ") : "";
	const said = sub ? String(r.line) : `${action}: ${String(r.line)}${unmatched?.length ? ` · ${zh ? "找不到" : "no session matches"} ${unmatched.join(", ")}` : ""}. ${last}/boss reload status`;
	return (d.tell(said), true);
}
