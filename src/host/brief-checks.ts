import { newestOf } from "../branchscan.ts";
import { itemKey } from "../peertargets.ts";
import { v1Of } from "../todoledger.ts";

interface Row { id: number; uid?: string; subject: string; status: string; anchor?: string; metadata?: { anchor?: unknown }; blockedBy?: number[] }
interface Branch { getBranch(): readonly unknown[]; getSessionId(): string }
const rule = "Run only what covers your diff, once after your last edit; full suites and whole-project type-checks or builds are the parent's unless your check names them.";
const parent = "Parent runs these; do not run them:";
const clip = (s: string, max: number) => s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`;
function anchor(row: Row): string {
	const value = row.anchor ?? row.metadata?.anchor;
	return typeof value === "string" ? value.trim() : "";
}

/** Keep room for both owners, the omitted-row count, and the rule even if one subject or command is very long. */
/** `withOwn` false: the parent item's header (parentlink.ts) carries the todo's own check, as the ledger renders it, so only the joins are listed. */
function render(item: Row, joins: Row[], withOwn = true): string | undefined {
	const own = anchor(item);
	if ((!own || !withOwn) && !joins.length) return undefined;
	const lines: string[] = [];
	let room = 600 - 2 - rule.length; // includes the two newlines separating the block from the task
	const line = (text: string) => { lines.push(text); room -= text.length + 1; };
	if (withOwn) line(`Your check: ${clip(own || "Not set on this todo.", joins.length ? 175 : room - parent.length - "Your check: \n\n".length)}`);
	line(parent);
	for (const [i, row] of joins.entries()) {
		const remaining = joins.length - i, omitted = `… +${remaining} more`;
		const limit = room - 1 - (remaining > 1 ? omitted.length + 1 : 0);
		const check = anchor(row), subject = row.subject.trim() || `#${row.id}`;
		const full = `- ${subject}${check ? `: ${check}` : ""}`;
		if (full.length <= limit) line(full);
		else if (i > 0) { line(omitted); break; }
		else {
			const name = clip(subject, check ? Math.floor(limit / 2) : limit - 2);
			line(`- ${name}${check ? `: ${clip(check, limit - name.length - 4)}` : ""}`);
		}
	}
	return [...lines, rule].join("\n");
}

/** Each call reads the launcher's current ledger branch; never look in a child's old session or match another session's local todo number. */
export function createBriefChecks() {
	const latest = newestOf(v1Of);
	const find = (item: string, branch: Branch): { row: Row; tasks: Row[] } | undefined => {
		const key = itemKey(item);
		if (!key) return undefined;
		if ("session" in key && key.session.toLowerCase() !== branch.getSessionId().slice(0, 8).toLowerCase()) return undefined;
		const ledger = latest(branch.getBranch()) as { tasks: Row[] } | undefined; // v1Of checked every row
		const row = ledger?.tasks.find(t => "uid" in key ? t.uid === key.uid : t.id === key.id);
		return ledger && row && row.status !== "deleted" ? { row, tasks: ledger.tasks } : undefined;
	};
	const block = (item: string, branch: Branch, withOwn = true): string | undefined => {
		const found = find(item, branch);
		return found && render(found.row, found.tasks.filter(t => t.status !== "deleted" && t.blockedBy?.includes(found.row.id)), withOwn);
	};
	/** The launcher's own open todo `item` names, for the parent item's header. */
	return Object.assign(block, { row: (item: string, branch: Branch): Pick<Row, "id" | "uid" | "subject"> | undefined => find(item, branch)?.row });
}
