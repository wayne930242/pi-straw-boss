import { makeCtx, trusted } from "./server/client.ts";
import { patience, type Patience } from "./server/hellopatience.ts";
import { slotOf } from "./server/record.ts";
import { callControl, type Reply } from "./server/socket.ts";

export type ServerCall = (request: Record<string, unknown>, timeoutMs?: number) => Promise<Reply | undefined>;

/**
 * One request to the live sb server of this account over its control socket; undefined when none runs, it is not trusted, or it does not answer. A server is never started for it.
 * `patient`: a server whose hello comes late is asked again, as every look asks it (hellopatience.ts). A tool call wants that; a poll that comes again by itself leaves it out, or it would add to the load.
 */
export function callServer(env: NodeJS.ProcessEnv, stateDir: string, patient?: Patience): ServerCall {
	return async (request, timeoutMs = 10_000) => {
		try {
			const ctx = makeCtx({ env, slot: slotOf(stateDir, env), version: "0.0.0", cli: "cli.mjs", by: "train_car", spawn: () => { throw new Error("train_car never starts a server"); } });
			const record = await trusted(ctx);
			if (!record || !ctx.alive(record.pid)) return undefined;
			if (patient) return await patience(ctx, request, { timeoutMs, ...patient }).tell(record).then(({ answer, heard }) => (heard ? answer : undefined));
			return (await callControl(record.socket, record.secret, { ...request, cmd: String(request.cmd) }, timeoutMs)).reply;
		} catch {
			return undefined;
		}
	};
}
