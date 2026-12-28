import { where } from "./where.ts";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { autoSummary, clock } from "./autostate.ts";
import { asBoss } from "./autoscope.ts";
import type { AutoCollect } from "./autocollect.ts";
import { terminalOnlyOpts } from "./intercept.ts";
import type { ServerLook } from "./server-look.ts";
import type { Kit } from "./state.ts";
import type { Before } from "./server/autoround.ts";
import { type Place, PLACES, placesText } from "./server/needcard.ts";
import { lastNightLines } from "./server/nightlist.ts";

// `/boss auto [alert [words] | ask | on [words] | off | confirm]` (docs/specs/2026-11-09-auto-mode.md, §2): the pi door, the first one. `on` stages a request on the server and the same handler then draws the confirm in this terminal (D9); the dialog is
// never relayed, so only the keyboard answers. Writes are refused without a screen, in a run, and in a Straw Link remote turn. The server is started first when it is down, as `/boss server` does.

const WARNING = "While auto mode is on, agents cannot ask you: questions that wait are refused or cancelled, and what needs you is parked. Only you or the head tower end it.";

/** The longest words `/boss auto on` takes: they stand in `auto.json` after the command (200 characters, automode.ts), and cut words are not his. */
const WORDS_MAX = 180;
const names = (label: string, list: string[]) => (list.length ? [`${label}: ${list.slice(0, 12).join(", ")}${list.length > 12 ? ` and ${list.length - 12} more` : ""}.`] : []);
/** What the round adds to the confirm (docs/specs/2026-12-25-auto-alert.md, Stage two): his target, the cards he has not answered, and who has not reported. */
export const beforeLines = (b: Before): string[] => [
	b.until ? `Target: ${clock(b.until)}.` : `No target is set${b.proposed ? ` (the latest plan runs until ${clock(b.proposed)})` : ""}: nobody is told to stop.`,
	b.open ? `${b.open} card${b.open === 1 ? "" : "s"} still open: ${b.open === 1 ? "it waits" : "they wait"} until you are back.` : "No card is open.",
	...(b.where ? [`Where they change something: ${PLACES.flatMap((p: Place) => (b.where![p] ? `${placesText([p])} ${b.where![p]}` : [])).join(", ")}.`] : []),
	`${b.reported} of ${b.asked} mains reported.`, ...names("No report from", b.silent), ...names("Not reached", b.untold),
];

export function createBossAuto({ pi, cfg, s, guiDir, me, tell }: Kit, server: ServerLook | undefined, collect?: AutoCollect) {
	const who = () => ({ name: pi.getSessionName() || s.ownName || me().slice(0, 8) || "a session", session: me(), pane: where(cfg.env).sbPane, pid: process.pid });
	/** The list of the last period stands in his terminal now, so the server carries nothing of it on to the next one; one that is not told so carries it, and he reads it twice. */
	const printed = (ctx: ExtensionCommandContext, until: unknown) => { if (ctx.hasUI && !s.remoteOrigin && until) void server?.ask({ cmd: "auto-printed", until }, { start: "never" }).catch(() => undefined); };
	const show = (ctx: ExtensionCommandContext): void => {
		const now = autoSummary(guiDir);
		tell(`${now.on ? `Auto mode is on since ${clock(now.since)} (${now.by ?? "?"}). /boss auto off ends it.` : "Auto mode is off."}${now.pending ? ` A request waits for your confirm (${Math.ceil(now.pending.expiresInS / 60)} min left): "${now.pending.said}". /boss auto confirm.` : ""}${!now.on && now.report ? ` Last time it ended at ${clock(now.report.until)}: ${now.report.parked} parked waits on ${now.report.towers} towers, ${now.report.cancels} cancels or refusals.` : ""}${!now.on && now.report ? lastNightLines(guiDir).map((l) => `\n${l}`).join("") : ""}`);
		if (!now.on) printed(ctx, now.report?.until);
	};
	/** The terminal confirm of a staged request; a yes sends the confirm with its id. */
	async function confirmHere(ctx: ExtensionCommandContext, pending: { id: string; said: string }, before?: Before, again = false): Promise<void> {
		const title = "Start auto mode?", body = [pending.said, "", ...(again ? ["Something changed while this was open. It is now:", ""] : []), ...(before ? [...beforeLines(before), ""] : []), WARNING].join("\n");
		// Drawn again it is a new text, and the Enter he has just typed for the old one must not start auto mode: "No" stands first, where the cursor is.
		const yes = await asBoss(async () => (again ? (await ctx.ui.select(`${title}\n${body}`, ["No", "Yes"], terminalOnlyOpts())) === "Yes" : ctx.ui.confirm(title, body, terminalOnlyOpts())));
		if (yes !== true) return tell("Auto mode was not started. The request stays for 10 minutes: /boss auto confirm, or the button on the GUI.");
		const done = await server!.ask({ cmd: "auto-confirm", id: pending.id, seen: before?.mark ?? "", ...who() }, { start: "never" });
		if (!done.ok && done.moved === true) return confirmHere(ctx, pending, done.before as Before | undefined, true);
		if (!done.ok) return tell(`Auto mode did not start: ${String(done.error)}`, "error");
		const now = autoSummary(guiDir);
		tell(`Auto mode is on${now.since ? ` since ${clock(now.since)}` : ""}. /boss auto off ends it.`);
	}
	return async function run(rest: string, ctx: ExtensionCommandContext): Promise<void> {
		const typed = rest.trim(), words = /^on\s+([^]+)$/.exec(typed)?.[1]?.replace(/\s+/g, " "), op = words ? "on" : typed;
		if (!op) return show(ctx);
		const alert = /^alert(?:\s+([\s\S]*))?$/.exec(typed);
		if (alert || typed === "ask") {
			if (!collect) return tell("The sb server is not available in this session.", "warning");
			if (alert) return collect.alert(ctx, alert[1] ?? "");
			await collect.open(ctx); return;
		}
		if (!["on", "off", "confirm"].includes(op)) return tell("Usage: /boss auto [alert [words] | ask | on [words] | off | confirm]", "warning");
		if (words && words.length > WORDS_MAX) return tell(`Your words are ${words.length} characters long; at most ${WORDS_MAX} with /boss auto on.`, "warning");
		if (!ctx.hasUI) return tell("/boss auto needs a screen: it is the boss's own switch.", "warning");
		if (s.remoteOrigin) return tell("A teammate's turn cannot switch auto mode: it is the boss's own switch.", "warning");
		if (!server) return tell("The sb server is not available in this session.", "warning");
		if (op === "off") {
			const done = await server.ask({ cmd: "auto-off", ...who() }, { start: "boss" });
			if (!done.ok) return tell(String(done.error), "error");
			// Another door ended it: he reads the list of that period here.
			if (typeof done.report !== "string") return show(ctx);
			tell(done.report);
			return printed(ctx, done.until);
		}
		if (op === "confirm") {
			const asked = await server.ask({ cmd: "auto-state" }, { start: "boss" }), pending = (asked.state as { pending?: { id: string; said: string } } | undefined)?.pending;
			if (!asked.ok) return tell(String(asked.error), "error");
			return pending ? confirmHere(ctx, pending, asked.before as Before | undefined) : tell("No request waits for your confirm. /boss auto on asks for one.");
		}
		const staged = await server.ask({ cmd: "auto-on", said: words ? `/boss auto on ${words}` : "/boss auto on", ...who() }, { start: "boss" });
		if (!staged.ok) return tell(String(staged.error), "error");
		const pending = staged.pending as { id: string; said: string } | undefined;
		if (!pending) return show(ctx);
		return confirmHere(ctx, pending, staged.before as Before | undefined);
	};
}
