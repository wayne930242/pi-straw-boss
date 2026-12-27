import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Agent, settle, World } from "./fakes.ts";

export const MIN = 60_000;
export const text = (r: Awaited<ReturnType<Agent["tool"]>>) => r.content.map(c => c.type === "text" ? c.text : "").join("");
export const entry = (tasks: object[]) => ({ customType: "todo/v1", data: { v: 1, tasks, nextId: tasks.length + 1 } });
export const ready = { id: 1, subject: "one", status: "pending" };
export const confirm = (a: Agent) => a.dialogs.filter(d => d.kind === "confirm");
export const duty = (a: Agent, params = {}) => a.tool("boss_duty", { duty: "standing", reason: "coordinate", lead: false, ...params });
export const request = (a: Agent, main = "main") => a.tool("boss_close_wrapped", { main, request: true });
export const wrap = (a: Agent) => a.tool("boss_wrap", { summary: "Finished." });
export class Factory extends World {
	now = Date.now();
	looks = new Map<string, () => Promise<void>>();
	carReply?: (request: Record<string, unknown>) => Promise<{ ok: boolean; [key: string]: unknown }>;
	async tab(id: string, n: number, kind = "coordinator", tasks: object[] = [], project = "acme") {
		const cwd = join(this.stateDir, id), tab = `wA:t${n}`, pane = `wA:p${n}`;
		mkdirSync(join(cwd, ".straw-boss"), { recursive: true });
		writeFileSync(join(cwd, ".straw-boss", "apps.json"), JSON.stringify({ integration: { project } }));
		if (n > 2) this.herdr.addTab(tab, id);
		const a = this.agent({ id, name: id, pane, tab, ui: true, entries: kind === "chat" ? [] : [{ customType: "straw-boss", data: { duty: kind, dutyAt: 1, ...(id === "lead" && { lead: { at: 1, project } }) } }, entry(tasks)],
			deps: { now: () => this.now, cwd: () => cwd, idleLook: fn => (this.looks.set(id, fn), () => {}), ask: async r => r.cmd === "watch-list" ? { ok: true, watches: [] } : this.carReply ? this.carReply(r) : { ok: false, error: "unavailable" } } });
		a.cwd = cwd;
		a.file = join(this.stateDir, `time_${id}.jsonl`);
		Object.assign(this.herdr.pane(pane), { cwd, agent_session: { value: a.file } });
		await a.start();
		await a.promote();
		await settle();
		a.bus.set("todo:branches", [r => Object.assign(r as object, { out: Promise.resolve({ branches: [] }) })]);
		return a;
	}
	async pair(tasks: object[] = [], held: object[] = []) {
		await this.tower("tower-wA", "wA:t9", "wA:p9").start();
		return { lead: await this.tab("lead", 1, "standing", held), main: await this.tab("main", 2, "coordinator", tasks) };
	}
	async look(minutes: number, id = "main") {
		this.now += minutes * MIN;
		await this.looks.get(id)!();
		await settle();
	}
}
