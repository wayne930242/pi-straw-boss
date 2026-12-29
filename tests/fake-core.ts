import { once } from "node:events";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { localEndpoint } from "../src/endpoint.ts";
import type { Request, Session } from "../src/sbcore/protocol.ts";
import type { fakeClock } from "./fake-clock.ts";

/** Wire stand-in, including watch's initial list and the untagged session events.
 * Keep state across socket restarts, as a surviving holder does. */
export async function fakeCore(home: string) {
	const rows = new Map<string, Session>(), keys = new Map<string, string>(), screens = new Map<string, string>();
	const clients = new Set<Socket>(), watchers = new Set<Socket>();
	let pid = 100, features = ["list", "watch", "open", "end", "restore", "label", "detail", "input", "input.text", "input.bytes", "input.keys", "read"];
	const send = (s: Socket, v: unknown) => s.write(JSON.stringify(v) + "\n");
	function update(session: Session, event?: string) {
		rows.set(session.id, session);
		for (const s of watchers) send(s, { session, event });
	}
	let broken = false, dropOpen = false, detached = false, silent = "", delay: ReturnType<typeof fakeClock> | undefined;
	const opened: Request[] = [];
	function handle(s: Socket, q: Request) {
		const { op, id = "" } = q;
		if (op === "hello") return send(s, { generation: 1, features });
		if (op === "list" || op === "watch") {
			if (op === "watch") watchers.add(s);
			return send(s, { sessions: [...rows.values()], pid: 1, adopting: silent ? 1 : 0 });
		}
		if (op === "open") {
			opened.push(q);
			if (keys.has(q.key!)) return send(s, { id: keys.get(q.key!) });
			if (q.resume && [...rows.values()].some(r => r.resume && r.resume.cwd === q.resume!.cwd && JSON.stringify(r.resume.argv) === JSON.stringify(q.resume!.argv))) return send(s, { error: "invalid or duplicate resume" });
			keys.set(q.key!, id);
			screens.set(id, `ready ${q.vars?.SBCORE_HOME} ${q.vars?.STRAW_BOSS_ROLE} ${q.vars?.HERDR_SOCKET_PATH}\n`);
			const row: Session = { id, argv: q.argv!, cwd: q.cwd!, state: "starting", pid: 0, holder: 0, started: 0, ending: false,
				labels: q.labels ?? {}, on_loss: q.on_loss ?? "tell", life: { reopen: null, losses: [] }, resume: q.resume ?? null,
				size: [120, 40], status: null, why: null };
			update(row);
			if (broken) {
				const why = "exec: No such file or directory";
				update({ ...row, state: "lost", why }); return send(s, { error: why });
			}
			const name = q.argv!.at(-1);
			update({ ...row, state: "running", pid: ++pid, holder: ++pid, started: pid, status: name === "working" || name === "blocked" ? name : null });
			if (dropOpen) { dropOpen = false; return s.destroy(); }
			return send(s, { id });
		}
		const row = rows.get(id);
		if (!row) return send(s, { error: "unknown session" });
		if (op === "restore" && row.state === "stuck" && row.resume) {
			update({ ...row, state: "running", pid: ++pid, started: pid, life: { restored: true, reopen: null, losses: [] } }, "restored");
			return send(s, { id });
		}
		if (op === "end") {
			const ending = { ...row, ending: true, resume: null, life: { ...row.life, reopen: row.resume } };
			const finish = () => update({ ...ending, state: "ended" });
			if (delay) { update(ending); delay.at(5500, finish); } else finish();
		} else if (op === "detail") update({ ...row, detail: q.detail }, "detail");
		else if (op === "label") {
			for (const [k, v] of Object.entries(q.set!)) if (v === null) delete row.labels[k]; else row.labels[k] = v;
			update(row, "label");
		} else if (row.state !== "running" || detached || silent === id) return send(s, { error: "session not attached" });
		else if (op === "read") return send(s, { text: screens.get(id)!.split("\n") });
		else if (op === "input") {
			const bytes = q.bytes != null ? Buffer.from(q.bytes, "base64") : Buffer.from(q.keys ? q.keys.map(k => k === "esc" ? "\x1b" : k === "enter" ? "\r" : k === "alt+enter" ? "\x1b\r" : k).join("") : `\x1b[200~${q.text}\x1b[201~${q.enter ? "\r" : ""}`);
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
		for (const row of rows.values()) delete row.detail;
		server.close(); await once(server, "close");
	}
	await back();
	return {
		away, back, close: away, opened, rows,
		breakExec() { broken = true; return () => { broken = false; }; },
		loseOpen: () => { dropOpen = true; }, detach: () => { detached = true; },
		obsolete: () => { features = features.filter(f => f !== "label"); },
		async silence(row: Session) { silent = row.id; return async () => { silent = ""; }; },
		delayEnd(clock: ReturnType<typeof fakeClock>) { delay = clock; },
		async kill(row: Session) {
			update({ ...row, state: row.resume ? "lost" : "stuck" });
			if (row.on_loss === "restore" && row.resume) update({ ...row, pid: ++pid, started: pid, life: { ...row.life, restored: false, losses: [1] } }, "restored");
		},
	};
}
