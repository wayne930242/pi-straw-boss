import { withCli } from "../lineops.ts";
import { parseAfter, parseSpan } from "../linetext.ts";
import type { ServerCall } from "../server-call.ts";
import { TOP_SESSION } from "../turnmark.ts";
import { readOptions, sessionOf } from "./turnargs.ts";
import { cliCommand } from "./version.ts";

// `cli.mjs turn lend | back` (docs/how-it-works.md, "Your Mac is lent"): what the session that borrows his computer tells the sb server, which keeps the loan (loans.ts). A subagent speaks for the main it works for.

export const LOAN = new Set(["lend", "back"]);
export interface LoanIo { env: NodeJS.ProcessEnv; out(text: string): void; err(text: string): void; now(): number; call: ServerCall; usage(why: string): number }

export async function runLoan(sub: string, argv: readonly string[], io: LoanIo): Promise<number> {
	const read = readOptions(argv, sub === "lend" ? ["what", "est", "words", "by", "until"] : [], []);
	if (typeof read === "string") return io.usage(read);
	const { what, est, words, by, until } = read.flags, session = io.env[TOP_SESSION] || sessionOf(io.env).session;
	if (read.rest.length) return io.usage(`turn ${sub} takes no program`);
	let ask: Record<string, unknown> = { op: "back" };
	if (sub === "lend" && (by !== undefined || until !== undefined)) {
		const span = by === undefined ? undefined : parseSpan(by), after = until === undefined ? undefined : parseAfter(until, io.now());
		if ((by !== undefined && until !== undefined) || what !== undefined || est !== undefined || words !== undefined) return io.usage("turn lend --by 30m or --until 16:00 moves the end, alone");
		if (by !== undefined && span === undefined) return io.usage("--by needs a time such as 30m");
		if (until !== undefined && !(after && "at" in after)) return io.usage("--until needs a time such as 16:00");
		ask = { op: "later", ...(span !== undefined ? { by: span } : {}), ...(after && "at" in after ? { until: after.at } : {}) };
	} else if (sub === "lend") {
		const span = parseSpan(est ?? "");
		if (!what || !words || span === undefined) return io.usage("turn lend needs --what, --est such as 80m, and --words, his own; or --by alone for more time");
		ask = { op: "lend", what, span, words };
	}
	const reply = await io.call({ cmd: "loan", session, ...ask });
	if (reply?.ok) return (io.out(`${String(reply.text)}\n`), 0);
	const why = reply ? String(reply.error) : "no sb server answered, so nothing was recorded";
	return (io.err(`sb: ${withCli(why, cliCommand())}\n`), 1);
}
