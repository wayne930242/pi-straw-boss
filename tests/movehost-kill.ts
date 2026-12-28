// Child server process for sbcore-real.large. Let the parent kill it exactly
// after the real core has acknowledged end, before any Herdr start is possible.
import { hostFor } from "../src/hostpick.ts";
import { moveHost } from "../src/server/movehost.ts";
import { FakeHerdr } from "./fakes.ts";

const [dir, id, pane, pid] = process.argv.slice(2) as [string, string, string, string];
const h = new FakeHerdr(); h.workspace("wA").worktree = { checkout_path: dir };
const { run } = hostFor({ stateDir: dir, run: h.runFor("") }), core = run.core!, request = core.request;
core.request = async (q, ms) => {
	const reply = await request(q, ms);
	if (q.op === "end") {
		process.send!({ ended: q.id });
		await new Promise<void>(resolve => process.once("disconnect", resolve));
		process.exit(3);
	}
	return reply;
};
await moveHost({ stateDir: dir, root: dir, run, now: Date.now, sleep: async () => {}, alive: () => true,
	sessions: async () => [{ id, pid: Number(pid), status: "idle", herdrLocation: { status: "current", paneId: pane } }],
	served: () => true, check: async () => ({ accepted: true }), signal() { throw new Error("unexpected signal"); } }, id);
throw new Error("no end");
