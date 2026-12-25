import { randomBytes } from "node:crypto";
import { realpathSync } from "node:fs";
import { shortId } from "./device.ts";
import { buildEnvelope, type Header } from "./envelope.ts";
import type { HolderCore, TeamRun } from "./holdertypes.ts";
import type { HolderSend } from "./holdsend.ts";
import { encodePlaintext } from "./kinds.ts";
import { OWNER_CAP, OWNER_LIST_CAP, OWNER_MS, singleTicket, type OwnerPoint, type OwnerReports, type OwnerScope, type OwnerWire, type PeerOwner } from "./ownerwire.ts";
import { inside } from "./routing.ts";
import { restrictLabel } from "./text.ts";

// A call is four signed, addressed messages: probe → ready → ask(ticket) → yes(name, relation), listed(name) or no.
// No ticket before ready. Each side checks its own policy, including again before posting. No inbox or board.
interface Route { run: TeamRun; device: string; project: string; until: number; pool?: string }
interface Question extends Route { pool: string; ticket: string; asked: boolean; finish(answer?: PeerOwner): void }
// Pool markers name the physical checkout. Neither a replaced checkout nor a retargeted team symlink may redirect a query.
function covers(project: string, pool: string): boolean {
	try { return realpathSync.native(pool) === pool && inside(pool, project); } catch { return false; }
}
interface Row { device: string; route?: Route; why: "not asked" | "rate limited" | "pending" | "no answer"; answer?: PeerOwner }
// One device may be in several teams. A hit settles it; do not report a negative while another answer may yet arrive.
const priority = (row: Row) => row.answer?.hit ? 6 : row.why === "pending" ? 5 : row.answer ? (row.answer.listed ? 4 : 3) : row.why === "no answer" ? 2 : row.why === "rate limited" ? 1 : 0;
// A lookup may read a whole list; it leaves the other half of the minute to the starts, whose guard an unanswered call would switch off.
const PER_MINUTE = 12, LOOKUPS = PER_MINUTE / 2, COLLECT_MS = 15_000;
class Budget {
	private readonly events = new Map<string, number[]>();
	take(device: string, now: number, limit = PER_MINUTE): boolean {
		const recent = (this.events.get(device) ?? []).filter(at => now - at < 60_000);
		if (recent.length >= limit) return false;
		this.events.set(device, [...recent, now]);
		return true;
	}
}
export class HolderOwner {
	private readonly inbound = new Budget();
	private readonly outbound = new Budget();
	private readonly ready = new Map<string, Route>();
	private readonly pending = new Map<string, Question>();
	private readonly recent = new Map<string, { until: number; point: OwnerPoint }>();
	private readonly c: HolderCore;
	private readonly sender: HolderSend;
	constructor(c: HolderCore, sender: HolderSend) { this.c = c; this.sender = sender; }

	private project(run: TeamRun, device: string): string | undefined {
		if (!this.c.o.owner || run.dead || !this.c.running() || this.c.runs().get(run.team) !== run || !this.sender.capsOf(run, device).includes(OWNER_CAP)) return;
		const config = this.c.o.config(), policy = config.teams.get(run.team);
		if (policy?.share === "status" && config.trust.get(device) === "dispatch") return policy.project;
	}
	private allowed(r: Route): boolean {
		try { return this.project(r.run, r.device) === r.project && (r.pool === undefined || covers(r.project, r.pool)) && this.c.loadTeam(r.run.team).state.members.has(r.device); }
		catch { return false; }
	}
	private async send(r: Route, owner: OwnerWire): Promise<void> {
		const { run, device } = r, now = this.c.now;
		const valid = () => now() < r.until && this.c.o.isHolder() && this.allowed(r);
		if (!valid() || run.outbox.haltedBy) return;
		await run.outbox.submit((seq) => {
			const { state } = this.c.loadTeam(run.team), key = state.keys.get(state.epoch);
			if (!key || !valid()) throw new Error("owner query no longer available");
			return buildEnvelope({ team: run.teamId, epoch: state.epoch, teamKey: key, head: state.head, from: this.c.device()!.keys, seq, ts: now(), kind: "tower", to: [device],
				plaintext: encodePlaintext("tower", { fromWorkspace: "", toWorkspace: "", text: "", replyExpected: false, owner }) });
		}, () => valid() ? AbortSignal.timeout(Math.max(0, r.until - now())) : undefined);
	}

	/** A local lookup reads what has arrived without awaiting any peer; a claim makes a fresh call and awaits done. */
	lookup(ticket: string, { project: pool, freshUntil }: OwnerScope): OwnerPoint {
		if (!singleTicket(ticket)) throw new Error("expected one ticket id");
		const start = this.c.now(), key = `${pool}\0${ticket.toLowerCase()}`, until = freshUntil ?? start + OWNER_MS;
		for (const [k, v] of this.recent) if (v.until <= start) this.recent.delete(k);
		const prior = pool && freshUntil === undefined && this.recent.get(key);
		if (prior) return prior.point;
		const rows = new Map<string, Row[]>(), waits: Promise<void>[] = [];
		for (const run of this.c.runs().values()) {
			if (run.dead) continue;
			let members;
			try { members = this.c.loadTeam(run.team).state.members; } catch { continue; }
			for (const [device, member] of members) {
				if (device === this.c.device()?.keys.id) continue;
				const row: Row = { device: restrictLabel(member.label ?? shortId(device)), why: "not asked" };
				rows.set(device, [...(rows.get(device) ?? []), row]);
				const project = this.project(run, device);
				if (!project || !pool || start >= until || !covers(project, pool)) continue;
				if (!this.outbound.take(device, start, freshUntil === undefined ? LOOKUPS : PER_MINUTE)) { row.why = "rate limited"; continue; }
				const route = { run, device, project, pool, until }, id = randomBytes(16).toString("hex");
				row.route = route;
				row.why = "pending";
				waits.push(new Promise<void>(resolve => {
					const finish = (answer?: PeerOwner) => {
						if (!this.pending.delete(id)) return;
						row.why = "no answer";
						if (answer && this.c.now() < route.until) row.answer = answer;
						resolve();
					};
					this.pending.set(id, { ...route, ticket, asked: false, finish });
					void this.send(route, { op: "probe", id }).catch(() => finish());
					this.expire(route, () => finish());
				}));
			}
		}
		const read = (): OwnerReports => {
			const peers = [], unknown = [];
			for (const group of rows.values()) {
				const best = group.map((r): Row => r.route && !this.allowed(r.route) ? { device: r.device, why: "no answer" } : r)
					.reduce((a, b) => priority(a) >= priority(b) ? a : b);
				if (best.answer) peers.push({ device: best.device, ...best.answer });
				else unknown.push({ device: best.device, why: best.why });
			}
			return { ...(peers.length ? { peers } : {}), ...(unknown.length ? { unknown } : {}) };
		};
		const point = { read, done: Promise.all(waits).then(read) };
		if (waits.length) {
			this.recent.set(key, { until: start + COLLECT_MS, point });
			if (this.recent.size > 64) this.recent.delete(this.recent.keys().next().value!);
		}
		return point;
	}
	private expire(r: Route, end: () => void): void {
		const ms = Math.max(0, r.until - this.c.now()), sleep = this.c.o.owner?.sleep;
		if (sleep) void sleep(ms).then(end, end);
		else setTimeout(end, ms).unref();
	}
	/** After the receive lock and sequence update. No matching single-use probe, no lookup. */
	async take(run: TeamRun, h: Header, m: OwnerWire): Promise<void> {
		const device = h.from, now = this.c.now(), project = this.project(run, device), sink = this.c.o.owner;
		if (!project || !sink || h.to.length !== 1 || device === this.c.device()?.keys.id || Math.abs(now - h.ts) >= OWNER_MS) return;
		const { id } = m, key = `${run.team}:${device}:${id}`;
		if (m.op === "probe") {
			if (this.ready.has(key) || !this.inbound.take(device, now)) return;
			const route = { run, device, project, until: now + OWNER_MS };
			this.ready.set(key, route);
			this.expire(route, () => { if (this.ready.get(key) === route) this.ready.delete(key); });
			return this.send(route, { op: "ready", id });
		}
		if (m.op === "ask") {
			const r = this.ready.get(key);
			if (!r || r.run !== run || r.project !== project || now >= r.until) return;
			this.ready.delete(key);
			const answer = await sink.answer(m.ticket, project);
			if (answer?.hit) await this.send(r, { op: "yes", id, relation: answer.relation, name: answer.name });
			else if (answer) await this.send(r, answer.listed && this.sender.capsOf(run, device).includes(OWNER_LIST_CAP) ? { op: "listed", id, name: answer.listed } : { op: "no", id });
			return;
		}
		const q = this.pending.get(id);
		if (!q || q.run !== run || q.device !== device || q.project !== project || now >= q.until) return;
		if (m.op === "ready" && !q.asked) {
			q.asked = true;
			return this.send(q, { op: "ask", id, ticket: q.ticket });
		}
		if (!q.asked) return;
		if (m.op === "yes") q.finish({ hit: true, name: m.name, relation: m.relation });
		else if (m.op === "listed") q.finish({ hit: false, listed: m.name });
		else if (m.op === "no") q.finish({ hit: false });
	}
}
