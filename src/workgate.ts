import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Kit } from "./state.ts";
import { mainName } from "./closeoutrule.ts";
import { signalSeen } from "./signalseen.ts";
import { type Origin, QUIET_MS } from "./work/piece.ts";
import { hasGate, leaveWork, noteGate, pieceFor, recording, takeKeys, takeWork } from "./work/store.ts";
import { answerOrigin, giverOf, mailOf, mailOrigin, takeForward } from "./work/ways.ts";
import { settleFor } from "./pool/store.ts";

// A main or member with nothing open takes up a piece of work at the first tool call of a turn, or at a `!` command (docs/specs/2026-12-31-remote-machines.md, section 1). Who it is for is the turn's cause: what was typed here, a message,
// or else the machine itself (a timer, a watch, a child's result). Only on an unattended machine; it refuses nothing and waits for nobody.

/** One cause of several: when they disagree, nobody can say which one the turn serves. */
const agreed = (list: readonly Origin[]): Origin | undefined => {
	const first = list[0], same = (o: Origin) => o.kind === first!.kind && o.device === first!.device && o.parent === first!.parent && o.ref === first!.ref;
	return first && (list.every(same) ? first : { kind: "unknown" });
};

/** A piece that could not be written is tried again at a later tool call, not at each one: a lock that is stuck would hold every call up. */
const AGAIN_MS = 5000;

export function registerWorkGate({ pi, cfg, guiDir, s, me, role }: Kit, off: () => boolean, pane: string | undefined): void {
	/** Typed inputs no turn has taken yet; the cause of the turn under way; whether that turn has its piece; when that turn began; when writing it failed last, and the cause of an earlier turn that never got its piece. */
	let typed: Origin[] = [], cause: Origin | undefined, opened = false, began: number | undefined, failed: number | undefined, missed: { cause: Origin; at: number } | undefined;
	const here = () => !off() && !s.isTower && recording(guiDir);
	const settled = () => { cause = undefined; opened = false; began = undefined; failed = undefined; }, clear = () => { typed = []; missed = undefined; settled(); };
	const session = (ctx: ExtensionContext) => ctx.sessionManager.getSessionId() || me();
	/** Whether the session has its piece now. One that an earlier turn failed to write may be that turn's work: with another cause than this one's, nobody can say whose it is. */
	const take = (ctx: ExtensionContext, turn: Origin): boolean => {
		const id = session(ctx), now = cfg.now(), before = missed && now - missed.at < QUIET_MS ? [missed.cause] : [], origin = agreed([...before, turn])!;
		if (!id) return false;
		if (!hasGate(guiDir, id)) noteGate(guiDir, id);
		const got = takeWork(guiDir, { owner: { kind: "session", id }, part: { origin }, now, fresh: true, began: began ?? now, name: mainName([pi.getSessionName(), s.ownName, s.info.tab], id), cwd: ctx.cwd, main: role() === "main" || role() === "train" });
		missed = got ? undefined : { cause: origin, at: now };
		return got !== undefined;
	};
	pi.on("session_start", (_event, ctx) => { clear(); if (here()) noteGate(guiDir, session(ctx)); });
	pi.on("session_shutdown", (event, ctx) => {
		// A session without a role record leaves no other word that it was left on purpose; a main's record says it, and what comes after (dead.ts).
		if (event.reason !== "reload" && !signalSeen() && here() && role() !== "main" && role() !== "train") leaveWork(guiDir, session(ctx));
		clear();
	});
	pi.on("input", (event) => {
		if (!here()) return;
		// A prompt sb or another extension sends takes no keys (a note then stays for what he typed), and is the machine's own.
		typed.push(event.source === "interactive" ? takeKeys(guiDir, pane, cfg.now()) : event.source === "extension" ? { kind: "self" } : { kind: "unknown" });
	});
	pi.on("message_start", (event, ctx) => {
		if (!here()) return;
		began ??= cfg.now();
		const mail = mailOf(event.message);
		if (mail) (settleFor(guiDir, giverOf(mail), cfg.now()), takeForward(guiDir, session(ctx), mail, cfg.now()));
		if (event.message.role === "user") { cause ??= agreed(typed); typed = []; }
		else cause ??= answerOrigin(guiDir, session(ctx), event.message) ?? (mail && mailOrigin(guiDir, mail));
	});
	pi.on("tool_call", (_event, ctx) => {
		if (opened || !here() || (failed !== undefined && cfg.now() - failed < AGAIN_MS)) return;
		opened = take(ctx, cause ?? { kind: "self" });
		failed = opened ? undefined : cfg.now();
	});
	pi.on("user_bash", (_event, ctx) => {
		if (!here()) return;
		const origin = takeKeys(guiDir, pane, cfg.now());
		if (!pieceFor(guiDir, session(ctx))) take(ctx, origin);
	});
	pi.on("agent_settled", settled);
}
