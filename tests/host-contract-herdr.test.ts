import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { HerdrError, type HerdrRun } from "../src/herdr.ts";
import { FakeHerdr } from "./fakes.ts";
import { contract, type Fixture, type Host } from "./host-contract.ts";

// FakeHerdr models CLI calls rather than the socket. Bridge the socket forms to the
// same panes and command log, as gui-world does for pane.get.
export async function herdrFixture(): Promise<Fixture> {
	const h = new FakeHerdr();
	function client(self = ""): Host {
		const run: HerdrRun = async args => {
			if (h.failReads) throw new Error("not answering");
			const result = await h.runFor(self)(args);
			if (args[0] === "pane" && args[1] === "report-metadata") h.emit("pane.updated", "pane_updated", { pane: h.pane(args[2]!) });
			return result;
		};
		return { run, events: h.events, async call(method, p) {
			const id = String(p.pane_id ?? p.target);
			if (h.failReads) throw new Error("not answering");
			if (!h.panes.some(x => x.pane_id === id)) throw new HerdrError("pane_not_found", "pane_not_found");
			if (method === "pane.get") return { pane: h.pane(id) };
			if (method === "agent.prompt") return run(["agent", "prompt", id, String(p.text)]);
			if (p.text) await run(["pane", "send-text", id, String(p.text)]);
			if (Array.isArray(p.keys)) await run(["pane", "send-keys", id, ...p.keys]);
		} };
	}
	return {
		client, cwd: tmpdir(), missing: "wA:p404",
		async kill() { h.restart(); }, async away() { h.failReads = true; }, async back() { h.failReads = false; h.restart(); },
		async lostAnswer(id) {
			h.failPrompt = () => "closed";
			await assert.rejects(client().call("agent.prompt", { target: id, text: "once" }), /closed/);
			return h.promptTries.length;
		},
		async received(id, bytes) {
			const input = h.keys.filter(a => a[2] === id).flatMap(a => a[1] === "send-text" ? a.slice(3) : a.slice(3).map(k => k === "esc" ? "\x1b" : k === "enter" ? "\r" : k));
			for (const p of h.prompts) if (p.pane === id) input.push(`\x1b[200~${p.text}\x1b[201~\r`);
			assert.equal(input.join(""), bytes);
		},
	};
}
contract(herdrFixture);
