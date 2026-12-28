import { once } from "node:events";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { localEndpoint } from "../src/endpoint.ts";
import type { Request, Session } from "../src/sbcore/protocol.ts";

/** Wire stand-in, including watch's initial list and the untagged session events.
 * Keep state across socket restarts, as a surviving holder does. */
export async function fakeCore(home: string) {
	const rows = new Map<string, Session>(), keys = new Map<string, string>(), screens = new Map<string, string>();
	const clients = new Set<Socket>(), watchers = new Set<Socket>();
	let pid = 100, features = ["list", "watch", "open", "end", "restore", "label", "input", "input.text", "input.bytes", "input.keys", "read"];
	const send = (s: Socket, v: unknown) => s.write(JSON.stringify(v) + "\n");
	function update(session: Session, event?: string) {
		rows.set(session.id, session);
		for (const s of watchers) send(s, { session, event });
	}
	let dropOpen = false, detached = false;
	const opened: Request[] = [];
	function handle(s: Socket, q: Request) {
		const { op, id = "" } = q;
		if (op === "hello") return send(s, { generation: 1, features });
		if (op === "list" || op === "watch") {
			if (op === "watch") watchers.add(s);
			return send(s, { sessions: [...rows.values()], pid: 1, adopting: 0 });
		}
		if (op === "open") {
			opened.push(q);
			if (keys.has(q.key!)) return send(s, { id: keys.get(q.key!) });
			if (q.resume && [...rows.values()].some(r => r.resume && r.resume.cwd === q.resume!.cwd && JSON.stringify(r.resume.argv) === JSON.stringify(q.resume!.argv))) return send(s, { error: "invalid or duplicate resume" });
			keys.set(q.key!, id);
			screens.set(id, `ready ${q.vars?.SBCORE_HOME} ${q.vars?.STRAW_BOSS_ROLE} ${q.vars?.HERDR_SOCKET_PATH}\n`);
			update({ id, argv: q.argv!, cwd: q.cwd!, state: "running", pid: ++pid, holder: ++pid, started: pid, ending: false,
				labels: q.labels ?? {}, on_loss: q.on_loss ?? "tell", life: { reopen: null, losses: [] }, resume: q.resume ?? null,
				size: [120, 40], status: null, why: null });
			if (dropOpen) { dropOpen = false; return s.destroy(); }
			return send(s, { id });
		}
		const row = rows.get(id);
		if (!row) return send(s, { error: "unknown session" });
		if (op === "end") update({ ...row, state: "ended", ending: true, resume: null, life: { ...row.life, reopen: row.resume } });
		else if (op === "label") {
			for (const [k, v] of Object.entries(q.set!)) if (v === null) delete row.labels[k]; else row.labels[k] = v;
			update(row, "label");
		} else if (row.state !== "running" || detached) return send(s, { error: "session not attached" });
		else if (op === "read") return send(s, { text: screens.get(id)!.split("\n") });
		else if (op === "input") {
			const bytes = q.bytes != null ? Buffer.from(q.bytes, "base64") : Buffer.from(q.keys ? q.keys.map(k => k === "esc" ? "\x1b" : k === "enter" ? "\r" : k).join("") : `\x1b[200~${q.text}\x1b[201~${q.enter ? "\r" : ""}`);
			screens.set(id, screens.get(id) + bytes.toString("hex"));
		} else return send(s, { error: "unexpected op" });
		send(s, { ok: true });
	}
	const server = createServer(s => {
		clients.add(s);
		s.on("close", () => { watchers.delete(s); clients.delete(s); });
		s.on("error", () => s.destroy());
		let text = "";
		s.setEncoding("utf8").on("data", chunk => {
			text += chunk;
			for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n")) {
				handle(s, JSON.parse(text.slice(0, i))); text = text.slice(i + 1);
			}
		});
	});
	async function back() { server.listen(localEndpoint(join(home, "core.sock"))); await once(server, "listening"); }
	async function away() {
		if (!server.listening) return;
		for (const s of clients) s.destroy();
		server.close(); await once(server, "close");
	}
	await back();
	return {
		away, back, close: away, opened, rows,
		loseOpen: () => { dropOpen = true; }, detach: () => { detached = true; },
		obsolete: () => { features = features.filter(f => f !== "label"); },
		async kill(row: Session) {
			update({ ...row, pid: ++pid, started: pid, life: { ...row.life, restored: false, losses: [1] } }, "restored");
		},
	};
}
