import { isJobClaim } from "./rule.ts";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { capDir, readBudget, readDevice } from "../capacity.ts";
import { createReservations } from "../capres.ts";
import { admitPoints } from "../workercap.ts";
import { postTask } from "./post.ts";
import { everyOf, SCRIPT_LEASE_MS } from "./rule.ts";
import { claimItem, findItem, finishItem, poolKey, readItems, removeItem, returnItem, scriptClaim, updateItem } from "./store.ts";

// `cli.mjs pool …` (docs/specs/2026-12-02-todo-pool.md §3, §7 "Scripts"): a script posts work, and registers work it runs outside sb's host (`pool run`: post and claim for `script:<label>` in one step, refused with the
// admission's words on an unattended device with no room), so the device counts it until `done`, `return`, the pid's end or the lease. Exit codes: 0 done, 1 refused, 2 usage.

import {draining} from '../boxstart.ts';
import { ruleStop } from '../rules/gate.ts';
import { projectOf } from '../rules/record.ts';
const USAGE = `usage: cli.mjs pool post --project DIR (--subject TEXT [--points N] [--description TEXT] [--anchor TEXT] | --json FILE) [--every 1d] [--label L]
       cli.mjs pool run --project DIR --subject TEXT --points N --pid PID [--label L] [--lease 2h]
       cli.mjs pool claim --item ID --pid PID [--label L] [--lease 2h]
       cli.mjs pool done --item ID --claim N [--sha SHA] | return --item ID --claim N [--why TEXT] | renew --item ID --claim N [--lease 2h]
       cli.mjs pool return --item ID --claim N --nothing-running-in core:PANE
       cli.mjs pool list [--project DIR]`;
const VALUES = ["project", "subject", "points", "description", "anchor", "json", "every", "label", "pid", "lease", "item", "sha", "why", "claim", "nothing-running-in"];
class Usage extends Error {}
function parse(argv: string[]): { sub: string; f: Record<string, string> } {
	const [sub = "", ...rest] = argv, f: Record<string, string> = {};
	if (!["post", "run", "claim", "done", "return", "renew", "list"].includes(sub)) throw new Usage(USAGE);
	for (let i = 0; i < rest.length; i++) {
		const name = rest[i]!.replace(/^--/, "");
		if (!rest[i]!.startsWith("--") || !VALUES.includes(name) || rest[i + 1] === undefined) throw new Usage(`unknown or empty option ${rest[i]}\n${USAGE}`);
		f[name] = rest[++i]!;
	}
	const need = (...names: string[]) => { for (const n of names) if (f[n] === undefined) throw new Usage(`pool ${sub} needs --${n}\n${USAGE}`); };
	if (sub === "post") { need("project"); if ((f.subject === undefined) === (f.json === undefined)) throw new Usage(`pool post takes --subject or --json\n${USAGE}`); }
	if (sub === "run") need("project", "subject", "points", "pid");
	if (sub === "claim") need("item", "pid");
	if (["done", "return", "renew"].includes(sub)) need("item", "claim"); // the claim `run` and `claim` printed: a later claim of the same item is not this script's (review F010)
	if (f.claim !== undefined && !(Number.isSafeInteger(Number(f.claim)) && Number(f.claim) > 0)) throw new Usage("--claim is the claim number run or claim printed");
	if (f.pid !== undefined && !(Number.isSafeInteger(Number(f.pid)) && Number(f.pid) > 0)) throw new Usage("--pid is a process id");
	return { sub, f };
}

export interface PoolCliIo { stateDir: string; out(text: string): void; err(text: string): void; now?: () => number; live?: readonly { id: string }[] }
export function runPool(argv: string[], io: PoolCliIo): number {
	let a: ReturnType<typeof parse>;
	try { a = parse(argv); } catch (error) { io.err(`${(error as Error).message}\n`); return 2; }
	const { sub, f } = a, now = (io.now ?? Date.now)(), dir = io.stateDir, label = (f.label ?? "cli").replace(/[^\w.-]/g, "").slice(0, 40) || "cli", by = `script:${label}`;
	if (isJobClaim(by)) { io.err(`${JSON.stringify({ refused: "labels job-<8 hex> are link jobs': pick another --label" })}\n`); return 2; }
	const json = (v: unknown) => (io.out(`${JSON.stringify(v)}\n`), 0), refuse = (why: string) => (io.err(`${JSON.stringify({ refused: why })}\n`), 1);
	try {
		const blocked=(sub==='run'||sub==='claim')&&draining(dir,now);if(blocked)return refuse(blocked);
		const ruled = sub === "run" && ruleStop(dir, "work.start", { projects: [projectOf(resolve(f.project!))], path: resolve(f.project!), now }); // before it posts: a claim's own refusal would leave the item behind
		if (ruled) return refuse(ruled);
		const lease = () => now + (f.lease ? everyOf(f.lease) : SCRIPT_LEASE_MS);
		if (sub === "post" || sub === "run") {
			const task = f.json ? JSON.parse(readFileSync(resolve(f.json), "utf8")) : { subject: f.subject, ...(f.points ? { points: Number(f.points) } : {}), ...(f.description ? { description: f.description } : {}), ...(f.anchor ? { anchor: f.anchor } : {}) };
			const project = resolve(f.project!), points = Number(task.points ?? 1);
			const it = postTask(dir, task, { project, by, name: label, now, aim: project, ...(f.every ? { every: f.every } : {}) }); // --project is the target of a task that names none (§4)
			if (sub === "post") return json({ item: it.id, project: it.project });
			const got = scriptClaim(dir, it, { by, now, pid: Number(f.pid), lease: lease() });
			if ("refusal" in got) return refuse(got.refusal);
			// The admission a worker launch passes, under the claim's uid, so the row's count of the claim stands for it once it shows (review F002); no room: the item goes, nothing is left.
			const cap = capDir(join(dir, "board")), budget = readBudget(dir), device = { room: () => readDevice(cap, Date.now()), store: createReservations(cap, Date.now) };
			if (budget !== undefined && device.room()?.unattended) { const room = admitPoints(device, budget, points, { session: by, worker: `pool:${got.uid}` }); if ("refusal" in room) return (removeItem(dir, got.key, it.id), refuse(`${room.refusal}: this work needs ${points}`)); try { device.store.launched(room.id); } catch { /* it expires */ } }
			return json({ item: it.id, claim: got.n });
		}
		if (sub === "list") return json(readItems(dir, poolKey(resolve(f.project ?? process.cwd())).key).map(({ work: _w, ...it }) => it));
		const found = findItem(dir, f.item!);
		if (!found) return refuse(`no pool item ${f.item}`);
		const { key, item } = found;
		if (sub === "claim") { const got = claimItem(dir, key, item.id, { by, now, pid: Number(f.pid), lease: lease() }); return "refusal" in got ? refuse(got.refusal) : json({ item: item.id, claim: got.n }); }
		const emptyPane = f["nothing-running-in"];
		if (sub === "return" && emptyPane !== undefined) {
			if (!io.live) return refuse("cannot check the claim's session with the broker");
			if (io.live.some(s => s.id === item.claim?.by)) return refuse("the broker still lists the claim's session");
			const released = returnItem(dir, key, item.id, { n: Number(f.claim), now, emptyPane, unlessImported: true, release: true, why: `confirmed nothing running in ${emptyPane}` });
			return released ? json({ item: item.id, state: released.state }) : refuse("not a pending opening on that pane and claim");
		}
		if (item.state !== "claimed" || !(f.label === undefined ? item.claim?.by.startsWith("script:") : item.claim?.by === by)) return refuse(`pool item ${item.id} is not claimed by ${f.label === undefined ? "a script" : by}`);
		const n = Number(f.claim);
		if (item.claim!.n !== n) return refuse(`pool item ${item.id}: claim ${n} is no longer current (now ${item.claim!.n})`);
		if (sub === "done") return finishItem(dir, key, item.id, { n, now, ...(f.sha ? { sha: f.sha } : {}) }) ? json({ item: item.id, state: "done" }) : refuse("the claim moved meanwhile");
		if (sub === "return") return returnItem(dir, key, item.id, { n, now, why: f.why ?? "returned by script" }) ? json({ item: item.id, state: "open" }) : refuse("the claim moved meanwhile");
		return updateItem(dir, key, item.id, n, (x) => ({ ...x, claim: { ...x.claim!, lease: lease() } })) ? json({ item: item.id, lease: lease() }) : refuse("the claim moved meanwhile");
	} catch (error) {
		return refuse((error as Error).message.slice(0, 300));
	}
}
