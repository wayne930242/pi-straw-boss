import type { Net } from "../src/contracts/snapshot.ts";
import { MACHINE_STATES, type MachineState, machinesFixture, sentFixture } from "../tests/fixtures/machines.ts";
import { getLocale } from "./paraglide/runtime.js";

// The page 「遠端機器」 in the demo (`?ade&machines=<state>`): the made-up answers of tests/fixtures/machines.ts, every state by its name there (`work` with no name), and the two reads of src/contracts/machines.ts.

export function machinesFromUrl(net: Net, search = location.search) {
	const asked = new URLSearchParams(search).get("machines");
	if (asked === null) return;
	const state = (MACHINE_STATES as readonly string[]).includes(asked) ? (asked as MachineState) : "work", say = (zh: string, en: string) => (getLocale() === "zh-TW" ? zh : en);
	const view = machinesFixture(state, Date.now(), say);
	net.machines = { running: view.machines.reduce((n, x) => n + x.running, 0), stuck: 0, rev: view.rev };
	const real = globalThis.fetch;
	globalThis.fetch = async (input, init) => {
		const path = /api\/machines(\/[^?]*)?$/.exec(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
		if (!path) return real(input, init);
		const body = !path[1] ? view : path[1].endsWith("/p_handoff222") ? sentFixture(Date.now(), say) : undefined;
		return new Response(JSON.stringify(body ?? { error: "not_found" }), { status: body ? 200 : 404, headers: { "content-type": "application/json" } });
	};
}
