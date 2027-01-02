import type { Net } from "../src/contracts/snapshot.ts";
import { loanSamples } from "../tests/loan-samples.ts";
import { getLocale } from "./paraglide/runtime.js";
import { unitsOf } from "./units.ts";

// His computer lent, in the demo (`?ade&loan=<state>`, and so in every mode): a made-up loan of tests/loan-samples.ts to an agent on the demo's net, and a server's answer to `loan/seen` (src/contracts/loan.ts).

export const LOAN_STATES = ["lent", "later", "free", "next", "early", "late"] as const;

export function loanFromUrl(net: Net, change: (edit: (net: Net) => void) => void, search = location.search) {
	const asked = new URLSearchParams(search).get("loan");
	if (asked === null) return;
	const state = LOAN_STATES.find((s) => s === asked) ?? "lent", loan = structuredClone(loanSamples(Date.now())[state]);
	const say = (zh: string, en: string) => (getLocale() === "zh-TW" ? zh : en);
	const [first, other] = unitsOf(net).filter((r) => !r.sub).map((r) => r.unit);
	if (first) loan.who = { session: first.key, name: first.name };
	if ("ended" in loan) {
		if ("next" in loan.ended) loan.ended.next = { ...loan.ended.next, name: other?.name ?? say("圖紙辨識測試", "drawing-tests"), ...(other ? { session: other.key } : {}) };
		if ("left" in loan.ended) loan.ended.left = "vite";
	}
	net.loan = loan;
	const real = globalThis.fetch;
	globalThis.fetch = async (input, init) => {
		if (!/api\/loan\/seen$/.test(typeof input === "string" ? input : input instanceof URL ? input.href : input.url)) return real(input, init);
		await new Promise((done) => setTimeout(done, 500));
		setTimeout(() => change((n) => void delete n.loan), 700);
		return new Response(JSON.stringify({ done: true }), { status: 200, headers: { "content-type": "application/json" } });
	};
}
