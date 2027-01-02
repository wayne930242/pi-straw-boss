import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { shipReply, startShip } from "../src/server/shiphost.ts";
import { slotOf } from "../src/server/record.ts";
import { commit, git, ShipWorld } from "./ship-world.ts";

// The ship registries in a server (docs/specs/2027-01-01-ship-registry.md, "The record"): one server of a home keeps them, whatever Herdr a session is in.

const host = (stateDir: string, env: NodeJS.ProcessEnv, over: Partial<Parameters<typeof startShip>[0]> = {}) => startShip({ slot: slotOf(stateDir, env), env: { HOME: stateDir, ...env }, now: () => 1_800_000_000_000, run: (async () => { throw new Error("no herdr"); }) as never, log: () => {}, client: () => undefined, towers: () => undefined, unattended: () => false, ...over });

test("a second Herdr's server keeps no registry and runs nothing", async () => {
	const dir = mkdtempSync(join(tmpdir(), "ship-host-"));
	assert.equal(host(dir, { HERDR_SOCKET_PATH: join(dir, "other.sock"), HERDR_SESSION: "other" }), undefined);
	const reply = await shipReply(undefined, false, { cmd: "ship", do: "ready" } as never);
	assert.match(String(reply!.error), /default Herdr/);
	assert.equal(shipReply(undefined, true, { cmd: "status" } as never), undefined);
	assert.equal(existsSync(join(dir, "ship")), false);
});

test("the server answers ship with the owners' names that are there now, and tells through its intercom", async () => {
	const w = new ShipWorld({ ship: { gate: [] } });
	try {
		const sessions = [{ id: "main-1", name: "dates", cwd: w.root }], ship = host(w.stateDir, {}, { client: () => ({ isConnected: () => true, listSessions: async () => sessions }) as never })!;
		assert.ok(ship);
		const ask = (r: object) => shipReply(ship, true, { cmd: "ship", session: "main-1", role: "main", cwd: w.root, lang: "en", ...r } as never)!;
		assert.ok((await ask({ do: "on", role: "boss" })).ok);
		assert.ok((await ask({ do: "hold", role: "boss" })).ok);
		git(w.root, "checkout", "-q", "-b", "fix/a");
		commit(w.root, { "auth.ts": "two\n" });
		assert.match(String((await ask({})).error), /needs a review/);
		assert.match(String((await ask({ do: "list" })).text), /paused/i);
		ship.close();
	} finally { w.close(); }
});
