import { isAbsolute } from "node:path";
import type { Kit } from "../state.ts";
import { lineageHead } from "./lineage.ts";
import { poolEnabled, poolKey } from "./store.ts";
import { reserveTicket, ticketHolder } from "./tickets.ts";
import { ruleStop, ticketKey } from "../rules/gate.ts";
import { projectOf } from "../rules/record.ts";
import { TOP_SESSION } from "../turnmark.ts";

const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
/** pi-team-work checks the same out object before it runs ttt claim. Pi neither waits for a listener nor propagates its errors. */
export function registerTicketClaims({ pi, cfg, guiDir, role }: Kit, remote: () => boolean = () => false) {
	pi.events.on("teamwork:claiming", message => {
		if (!object(message) || message.v !== 1 || !object(message.out) || message.out.refuse !== undefined) return;
		const { out, sessionId, ticket, cwd } = message;
		try {
			// The boss's rules, also for a start that comes from no tool call, and with the pool off. A ticket this session holds already starts nothing.
			if (typeof sessionId === "string" && typeof ticket === "string" && typeof cwd === "string" && isAbsolute(cwd) && ticketHolder(guiDir, poolKey(cwd).key, ticket) !== sessionId) {
				const stop = ruleStop(guiDir, "work.start", { projects: [projectOf(cwd)], path: cwd, role: cfg.env.PI_SUBAGENT_ID ? "child" : role(), ticket, sessions: [sessionId], now: cfg.now(), key: ticketKey(ticket) });
				if (stop) { out.refuse = stop; return; }
			}
			if (remote() || !poolEnabled(guiDir)) return;
			if (typeof sessionId !== "string" || typeof ticket !== "string" || typeof cwd !== "string" || !isAbsolute(cwd) || cwd.includes("\0")) {
				out.refuse = "A ticket claim needs a session, a ticket and an absolute working directory.";
				return;
			}
			const got = reserveTicket(guiDir, { cwd, session: sessionId, ticket, now: cfg.now(), ...(cfg.env.PI_SUBAGENT_ID && cfg.env[TOP_SESSION] ? { main: cfg.env[TOP_SESSION] } : {}) }, holder => lineageHead(guiDir, holder));
			if ("refusal" in got) out.refuse = got.refusal;
		} catch { out.refuse = "Could not check the local ticket claim. Try again."; }
	});
}
