import { createConnection } from "node:net";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { localEndpoint } from "../endpoint.ts";
import { HerdrError } from "../herdrmodel.ts";
import { generation, type Feature, type Request, type Session } from "./protocol.ts";

const needs: Feature[] = ["list", "watch", "open", "end", "restore", "label", "detail", "input", "input.text", "input.bytes", "input.keys", "read"];
export interface Listing { sessions: Session[]; pid: number; adopting: number; database?: boolean }
/** A row missing from such a list proves nothing: a holder is silent, or core runs without its records. */
export const partial = (l: Listing) => l.adopting > 0 || l.database === false;
interface Reply extends Partial<Listing> {
	error?: string; generation?: number; features?: string[]; ok?: boolean; id?: string; text?: string[];
	session?: Session; event?: string;
}
type Once = Request & (
	| { op: "hello" | "list" }
	| { op: "open"; key: string; argv: string[]; cwd: string }
	| { op: "restore" | "read" | "end"; id: string }
	| { op: "label"; id: string; set: Record<string, string | null> }
	| { op: "detail"; id: string; detail: unknown }
	| { op: "input"; id: string } & ({ keys: string[] } | { text: string } | { bytes: string })
);
export type CoreClient = ReturnType<typeof coreClient>;

// The broker and the pane router can have separate clients for the same socket.
// Share only the timeout, never the rows (a pid may already have been reused).
const gates = new Map<string, ReturnType<typeof gate>>();
export const listGate = (home: string) => gates.get(home) ?? gates.set(home, gate()).get(home)!;
function gate() {
	let retryAt = 0, reads = 0;
	function responsive() { retryAt = 0; reads++; }
	async function optional(read: () => Promise<Listing>, now = () => performance.now()) {
		if (now() < retryAt) return;
		const before = reads;
		try {
			const list = await read();
			if (reads === before) responsive();
			return list;
		} catch (e) {
			if (e instanceof HerdrError && e.code === "timeout" && reads === before) retryAt = now() + 5000;
		}
	}
	return { optional, responsive };
}

/** One connection per operation. Negotiate on that very connection: a different
 * version can take over the socket at any time. The watch acknowledgement is a list. */
export function coreClient(home: string, socket = join(home, "core.sock")) {
	function connect(q: Request, ms: number, receive: (r: Reply) => void, failed: (e: HerdrError) => void) {
		const s = createConnection(localEndpoint(socket)).setEncoding("utf8");
		let done = false, hello = false, buffer = "";
		const stop = () => { done = true; clearTimeout(timer); s.destroy(); };
		const fail = (code: string, why: string) => {
			if (done) return;
			// Neither launch can be sent before a compatible hello on this connection.
			stop(); failed(new HerdrError((q.op === "open" || q.op === "restore") && !hello ? "not_sent" : code, `sbcore ${q.op}: ${code} ${why}`));
		};
		const timer = setTimeout(() => fail("timeout", `no answer within ${ms} ms`), ms);
		if (q.op === "watch") { s.unref(); timer.unref(); }
		s.on("error", e => fail("socket_error", e.message));
		s.on("close", () => fail("closed", "connection lost"));
		s.on("connect", () => s.write('{"op":"hello"}\n'));
		s.on("data", chunk => {
			buffer += chunk;
			for (let i = buffer.indexOf("\n"); i >= 0 && !done; i = buffer.indexOf("\n")) {
				let r: Reply;
				try { r = JSON.parse(buffer.slice(0, i)); } catch { return fail("bad_frame", "invalid JSON"); }
				buffer = buffer.slice(i + 1);
				if (!r || typeof r !== "object") return fail("bad_frame", "expected object");
				if (r.error) return fail(r.error === "unknown session" ? "pane_not_found" : r.error === "session not attached" ? "detached" : "core_error", r.error);
				if (!hello) {
					if (r.generation !== generation || !Array.isArray(r.features) || needs.some(f => !r.features!.includes(f))) return fail("incompatible", "check generation and features");
					hello = true;
					if (q.op !== "hello") { s.write(JSON.stringify(q) + "\n"); continue; }
				}
				if (q.op === "read" && (!Array.isArray(r.text) || !r.text.every(line => typeof line === "string"))) return fail("bad_frame", "expected screen lines");
				if (["label", "detail", "input", "end"].includes(q.op) && r.ok !== true) return fail("bad_frame", "missing acknowledgement");
				clearTimeout(timer);
				if (q.op !== "watch") stop();
				receive(r);
			}
		});
		return stop;
	}
	async function request(q: Once, ms?: number): Promise<Reply> {
		const timeout = ms ?? (q.op === "open" || q.op === "restore" ? 12000 : 5000);
		const once = () => new Promise<Reply>((resolve, reject) => connect(q, timeout, resolve, reject));
		try { return await once(); } catch (e) {
			// Budgeted lists and keyed opens have a deadline at the router. Never replay input.
			if (!(e instanceof HerdrError) || !["closed", "socket_error", "timeout"].includes(e.code)
				|| !((q.op === "list" && ms === undefined) || q.op === "read")) throw e;
			await pause(250);
			return once();
		}
	}
	async function list(ms?: number) {
		const r = await request({ op: "list" }, ms);
		if (!Array.isArray(r.sessions)) throw new HerdrError("bad_frame", "sbcore list: missing sessions");
		return r as Listing;
	}
	function watch(receive: (rows: Session[] | Session) => void) {
		let stop: () => void, retry: NodeJS.Timeout | undefined, delay = 250;
		const reconnect = () => {
			stop(); retry = setTimeout(start, delay).unref(); delay = Math.min(2000, delay * 2);
		};
		function start() {
			let initial = true;
			stop = connect({ op: "watch" }, 5000, r => {
				if (initial) {
					if (!Array.isArray(r.sessions)) return reconnect();
					initial = false; delay = 250; receive(r.sessions);
				} else if (r.session) receive(r.session);
			}, reconnect);
		}
		start();
		return () => { clearTimeout(retry); stop(); };
	}
	return { home, request, list, watch };
}
