import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Kit } from "./state.ts";
import { mainName } from "./closeoutrule.ts";
import type { Origin } from "./work/piece.ts";
import { hasGate, noteGate, pieceFor, recording, takeKeys, takeWork } from "./work/store.ts";
import { mailOf, mailOrigin, takeForward } from "./work/ways.ts";

// A main or member with nothing open takes up a piece of work at the first tool call of a turn, or at a `!` command (docs/specs/2026-12-31-remote-machines.md, section 1). Who it is for is the turn's cause: what was typed here, a message,
// or else the machine itself (a timer, a watch, a child's result). Only on an unattended machine; it refuses nothing and waits for nobody.

/** One cause of several: when they disagree, nobody can say which one the turn serves. */
const agreed = (list: readonly Origin[]): Origin | undefined => {
	const first = list[0], same = (o: Origin) => o.kind === first!.kind && o.device === first!.device && o.parent === first!.parent && o.ref === first!.ref;
	return first && (list.every(same) ? first : { kind: "unknown" });
};

export function registerWorkGate({ pi, cfg, guiDir, s, me, role }: Kit, off: () => boolean, pane: string | undefined): void {
	/** Typed inputs no turn has taken yet; the cause of the turn under way; whether that turn has its piece. */
	let typed: Origin[] = [], cause: Origin | undefined, opened = false;
	const here = () => !off() && !s.isTower && recording(guiDir);
	const clear = () => { typed = []; cause = undefined; opened = false; };
	const session = (ctx: ExtensionContext) => ctx.sessionManager.getSessionId() || me();
	const take = (ctx: ExtensionContext, origin: Origin) => {
		const id = session(ctx);
		if (!id) return;
		if (!hasGate(guiDir, id)) noteGate(guiDir, id);
		takeWork(guiDir, { owner: { kind: "session", id }, part: { origin }, now: cfg.now(), fresh: true, name: mainName([pi.getSessionName(), s.ownName, s.info.tab], id), cwd: ctx.cwd, main: role() === "main" || role() === "train" });
	};
	pi.on("session_start", (_event, ctx) => { clear(); if (here()) noteGate(guiDir, session(ctx)); });
	pi.on("session_shutdown", clear);
	pi.on("input", (event) => {
		if (!here()) return;
		// A prompt sb or another extension sends takes no keys (a note then stays for what he typed), and is the machine's own.
		typed.push(event.source === "interactive" ? takeKeys(guiDir, pane, cfg.now()) : event.source === "extension" ? { kind: "self" } : { kind: "unknown" });
	});
	pi.on("message_start", (event, ctx) => {
		if (!here()) return;
		const mail = mailOf(event.message);
		if (mail) takeForward(guiDir, session(ctx), mail, cfg.now());
		if (event.message.role === "user") { cause ??= agreed(typed); typed = []; }
		else if (mail) cause ??= mailOrigin(guiDir, mail);
	});
	pi.on("tool_call", (_event, ctx) => {
		if (opened || !here()) return;
		opened = true;
		take(ctx, cause ?? { kind: "self" });
	});
	pi.on("user_bash", (_event, ctx) => {
		if (!here()) return;
		const origin = takeKeys(guiDir, pane, cfg.now());
		if (!pieceFor(guiDir, session(ctx))) take(ctx, origin);
	});
	pi.on("agent_settled", () => { cause = undefined; opened = false; });
}
