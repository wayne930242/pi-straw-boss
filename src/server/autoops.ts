import { type By, requesterFrom, sealedText as text } from "../autostate.ts";
import type { AutoPanel, Reply as Http } from "../control.ts";
import type { AutoMode, Outcome } from "./automode.ts";
import type { AutoRound } from "./autoround.ts";
import { STALE } from "./automode.ts";
import type { Reply, Request } from "./socket.ts";

// Auto mode's two doors on the server (docs/specs/2026-11-09-auto-mode.md, §2): the control socket's `auto-*` commands (a session's, no run token: rungate.ts refuses them) and the GUI's panel (control.ts, `auto` and
// `auto/confirm`: the page's token and CSRF, a paired phone too).

/** An unattended device has no boss at it (§10). */
export const UNATTENDED = "an unattended device has no boss at it; its waits go to its controllers";

/** The GUI's panel. A write is the boss's own act, so `on` switches at once (the page's two taps are its confirm) and a pending record from the head is confirmed by id. */
export function autoPanel(auto: AutoMode, unattended: () => boolean = () => false): AutoPanel {
	const by = (remote: boolean): By => ({ via: remote ? "phone" : "gui", name: remote ? "a paired phone" : "the page" });
	const none = (remote: boolean): Http | undefined => {
		if (!unattended()) return undefined;
		auto.refuse(by(remote).via, "unattended", UNATTENDED);
		return { status: 409, body: { error: "unattended", reason: UNATTENDED } };
	};
	const answer = (out: Outcome) => (out.ok ? { status: 200, body: auto.view() } : { status: 409, body: { error: out.error === STALE ? "stale" : "refused", reason: out.error } });
	return {
		snap: () => { const v = auto.view(); return v.on || v.pending ? { on: v.on, ...(v.since ? { since: v.since } : {}), ...(v.pending ? { pending: { id: v.pending.id, said: v.pending.said, expires: v.pending.expires } } : {}) } : undefined; },
		available: () => !unattended(),
		state: () => ({ status: 200, body: auto.view() }),
		report: () => ({ status: 200, body: { report: auto.report() ?? null } }),
		set: (on, remote) => none(remote) ?? answer(on ? auto.switchOn(by(remote)) : auto.switchOff(by(remote))),
		confirm: (id, remote) => none(remote) ?? answer(auto.confirm(id, by(remote))),
	};
}

/** The socket commands. `auto-on` only stages (D9): nothing over the socket switches auto mode on in one step. */
export function autoReply(auto: AutoMode | undefined, request: Request, unattended: () => boolean = () => false, round?: Pick<AutoRound, "before">): Reply | undefined {
	if (!["auto-state", "auto-on", "auto-off", "auto-confirm", "auto-check", "auto-note", "auto-decided", "auto-printed"].includes(request.cmd)) return undefined;
	if (!auto) return { ok: false, error: "auto mode is held by the primary server of this computer" };
	if (["auto-on", "auto-off", "auto-confirm"].includes(request.cmd) && unattended()) return auto.refuse("pi", "unattended", UNATTENDED);
	const by: By = { via: "pi", name: text(request.name, 80) || "a session", ...((r) => (r ? { requester: r } : {}))(requesterFrom(request)) };
	// What he sees before he confirms, from the round; one that cannot be read keeps no confirm from him.
	const before = () => { try { const value = round?.before(); return value ? { before: value } : {}; } catch { return {}; } };
	const done = (out: Outcome): Reply => (out.ok ? { ...out, ok: true } : { ok: false, error: out.error });
	switch (request.cmd) {
		case "auto-state": return { ok: true, state: auto.view(), ...before() };
		case "auto-on": return ((staged) => (staged.ok ? { ...staged, ...before() } : staged))(done(auto.stage(text(request.said, 200) || "/boss auto on", by)));
		case "auto-off": return { ...done(auto.switchOff(by)), state: auto.view() };
		case "auto-confirm": {
			// What he saw when he said yes (`seen`; an older session sends none): when the round has moved on since, he is shown it as it is now and asked again.
			const now = before();
			if (request.seen !== undefined && request.seen !== (now.before?.mark ?? "") && auto.view().pending?.id === request.id) return { ok: false, error: "the round has changed since he was asked", changed: true, ...now };
			return done(auto.confirm(request.id, by));
		}
		case "auto-note": return done(auto.note(request));
		case "auto-printed": return (auto.printed(request.until), { ok: true });
		case "auto-decided": return (auto.decided({ run: text(request.run, 40), to: text(request.to, 80), gist: text(request.gist, 120), basis: text(request.basis, 120) }), { ok: true });
		default: return { ok: true, own: auto.check(request.rev, request.hash), on: auto.view().on }; // the round adds the night to it (autoround.ts `withNight`)
	}
}
