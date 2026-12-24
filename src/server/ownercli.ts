import { type OwnerAnswer, ownerLines } from "../owner.ts";
import type { Asked } from "./procscli.ts";

// `cli.mjs owner <id> [--here] [--json]` (docs/specs/2026-12-09-owner-lookup.md §2): the server's `owner` answer, as JSON or one line per owner in local time. With no server running it refuses and says how to start one: the car book lives in
// the server's memory, and an answer without it would look whole. Exit codes: 0 answered, 1 no server or a refusal.

export const NO_SERVER = "no sb server is running, so the car book (which lives in its memory) cannot be read: start it with `cli.mjs up` (or /boss server in pi), then ask again";

export async function runOwner(ask: (request: { cmd: string } & Record<string, unknown>) => Promise<Asked>, ticket: string, json: boolean, { out, err }: { out(text: string): void; err(text: string): void }, here = false): Promise<number> {
	const asked = await ask({ cmd: here ? "owner-here" : "owner", ticket });
	if (!asked.ok) return (err(`${/no sb server is running/.test(asked.error) ? NO_SERVER : asked.error}\n`), 1);
	out(json ? `${JSON.stringify(asked.reply)}\n` : `${ownerLines(asked.reply as unknown as OwnerAnswer).join("\n")}\n`);
	return 0;
}
