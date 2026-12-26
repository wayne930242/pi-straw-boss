import { openingFacts } from "./opening.ts";
import type { SshRoutes } from "../server/carcontext.ts";
import type { TrainDeployment } from "./targets.ts";

/**
 * What a train's open went on, as the opener's ledger keeps it (`Opened.kept`): the base and car heads its manifest named, and the remote of the project and of each app that is a repository of its own, with the apps' names, as the sb server read them from the
 * tower's checkout before the train existed (server/trainnote.ts). It is the only record of them a train taken back or ended after a restart is checked against (boss 2026-12-03, review trainrestart-F002); rows written before 0.136.0 have none.
 */
export interface TrainOpening { deployment?: TrainDeployment; base?: string; heads: string[]; url?: string; appUrls?: Record<string, string | null>; apps?: string[]; /** Where the user's ssh configuration sent each ssh remote then (server/sshroute.ts). */ routes?: SshRoutes; /** Cars the integrator received for the train after its open and before its first assemble (server/carjoin.ts): not of the manifest, but the train's. */ joined?: string[] }
/** The cars a train may touch by its open's row: its manifest's, then those that joined it. */
export const openHeads = (kept: TrainOpening): string[] => [...new Set([...kept.heads, ...(Array.isArray(kept.joined) ? kept.joined : [])])];
/** A train's open as the opener's ledger keeps it (opener.ts `LedgerRow`): its outcome, the session it started, its pane, the integrator it was opened for, and what it went on. */
export interface KeptOpen { outcome: string; opened?: { main: string; sender: string; pane?: string; train?: { project: string; code: string }; kept?: TrainOpening } }
/** A pane that carries a train's `sb_train` token, and the session the broker places in it (none when no live pi is there). */
export interface TrainHolder { tab: string; pane: string; session?: string }

/**
 * A reopen of a live train's code that the opener takes back instead of refusing ("a code is used once"): after an sb server restart the server holds no train's open, and the integrator asks the tower to open the train again. It is the same train when the
 * ledger (on disk, read as the repeated open reads it) holds this code's open for this integrator, the manifest names the same base and the same cars as that open did, and the session that open started still runs in a pane that carries the code's
 * token: a pane token alone proves no train. The answer is that session and its pane, and what that open went on, which the opener answers as a repeated open: no tab opens, and the server notes the train again from it. Otherwise why not.
 */
export function takeBack(rows: readonly KeptOpen[], train: { project: string; code: string }, request: string, sender: string, holders: readonly TrainHolder[]): { main: string; tab: string; pane: string; kept: TrainOpening } | { why: string } {
	const row = rows.filter((r) => r.outcome === "opened" && r.opened?.train?.project === train.project && r.opened.train.code === train.code).at(-1);
	if (!row?.opened) return { why: `this tower's opener keeps no open of train ${train.code} (a row lives 24 h, and while the train's trainboard is kept), so nothing says which session is that train: close its pane, then end it with cli.mjs train end, or revive it with boss_revive_main` };
	if (row.opened.sender !== sender) return { why: `it was opened for integrator ${row.opened.sender}, not ${sender}` };
	const kept = row.opened.kept, now = openingFacts(request), sorted = (a: readonly string[]) => JSON.stringify([...a].sort());
	if (!kept || !Array.isArray(kept.heads)) return { why: "its open was recorded before sb kept the manifest it opened on, so only the same request word for word is answered as that open" };
	const cars = (n: number) => `${n} car${n === 1 ? "" : "s"}`;
	// The manifest it opened on, or that manifest with the cars that joined it since (the integrator may send them along).
	if (kept.base !== now.base || (sorted(kept.heads) !== sorted(now.heads) && sorted(openHeads(kept)) !== sorted(now.heads))) return { why: `this manifest names ${now.base ? `base ${now.base}` : "no base"} and ${cars(now.heads.length)}, not the ${kept.base ? `base ${kept.base}` : "no base"} and the ${cars(kept.heads.length)} it opened on; a train runs on the manifest it opened with` };
	const main = row.opened.main, at = holders.find((h) => h.session === main);
	if (!at) return { why: `its session ${main} does not run in a pane that carries its train token (a train whose pi ended is revived with boss_revive_main, or ended with \`train end\`)` };
	return { main, tab: at.tab, pane: at.pane, kept };
}
