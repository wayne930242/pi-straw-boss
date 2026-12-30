import type { CapTask } from "./capacity.ts";
import { isWorkOf, namesOther, namesTicket } from "./carline.ts";
import { handoffText } from './train/handoff.ts';
import { mapSlips, parseSlip, type ParsedSlip, withoutSenderKeys, withSlipTodos } from "./train/accept.ts";

// The todo a car carries (docs/specs/2026-12-23-car-settle.md, "The rule"): a sender may name it on the slip as it knows it (`todo: #12`), and sb writes the one in progress when it names none. The slip leaves with the todo's uid,
// since a list number means nothing to the train, and in the sender's own list `clear` gives it to another todo.

/** A car as its sender knows it: one head sent for two apps is two cars. */
export const rideOf = (app: string, head: string) => `${app} ${head}`;
export type SlipTodo = Pick<CapTask, "id" | "subject" | "status" | "uid" | "ticket" | "riding" | "handed">;
const isOpen = (t: SlipTodo) => t.status === "pending" || t.status === "in_progress";

/** The row a slip's `todo:` names: `#12`, `12`, `<session8>#12` of this session, or a uid. */
function rowOf(word: string, todos: readonly SlipTodo[], me: string): SlipTodo | undefined {
	const m = /^(?:([0-9a-f]{8})?#)?(\d+)$/i.exec(word);
	if (m) return m[1] && m[1].toLowerCase() !== me.slice(0, 8).toLowerCase() ? undefined : todos.find((t) => t.id === Number(m[2]));
	return todos.find((t) => t.uid === word);
}
/** The todo the slip belongs to when it names none: the only one of those in progress or riding with a car that is about its tickets, else the only one in progress, if it names no ticket and no other open todo names the car's. A wrong one is worse than none. */
function ownTodo({ tickets }: ParsedSlip, todos: readonly SlipTodo[]): SlipTodo | undefined {
	const doing = todos.filter((t) => t.status === "in_progress" && t.uid), named = [...doing.filter((t) => isWorkOf(t, tickets)), ...todos.filter((t) => t.riding && t.uid && (isWorkOf(t, tickets) || namesTicket(t.handed ?? "", tickets)))];
	if (named.length) return named.length === 1 ? named[0] : undefined;
	const [only, ...more] = doing;
	return only && !more.length && only.ticket === undefined && !namesOther(only.subject, tickets) && !todos.some((t) => t !== only && isOpen(t) && isWorkOf(t, tickets)) ? only : undefined;
}

/** How a session's slips go out. A server that has not shown it takes the sender's own lines (0.186.0, which stays while a train runs, refuses a slip for them) gets none, and what they say stays the sender's to do. `rides`: this session's cars that ride or landed (`rideOf`), from a server that takes them. */
export const slipsOf = (o: { rides(): Promise<(ReadonlySet<string> & { handoff?: boolean }) | undefined>; todos(): readonly SlipTodo[]; me(): string }) => async (message: string): Promise<{ message: string; note?: string }> => {
	const rides = await o.rides();
	if (rides?.handoff === false) {
		const legacy = slipTodos(withoutSenderKeys(message, true), o.todos(), o.me(), rides);
		return { ...legacy, note: [legacy.note, 'This server takes then: and todo: but not handoff:. Your steps stay yours after landing.'].filter(Boolean).join(' ') };
	}
	if (rides) return slipTodos(mapSlips(message, block => {
		const { fields, then } = parseSlip(block);
		handoffText(fields.handoff, then);
		return then && !then.length && fields.handoff === undefined ? `${block}\nhandoff: none` : block;
	}), o.todos(), o.me(), rides);
	const plain = withoutSenderKeys(message);
	return { message: plain, ...(plain === message ? {} : { note: "It went without its then:, handoff: and todo: lines, which this computer's sb server does not take yet: keep the todo open, and do those steps yourself after the landing." }) };
};
/** The message with the todo of each of its slips, and what the sender is told of it. A car that rides has its todo: a slip of it sent again changes that only by naming one. */
export function slipTodos(message: string, todos: readonly SlipTodo[], me: string, rides: ReadonlySet<string> = new Set()): { message: string; note?: string } {
	const notes: string[] = [];
	/** A slip that names no app goes by its head alone. */
	const isRiding = ({ car, head = "" }: ParsedSlip["fields"]) => (car ? rides.has(rideOf(car, head)) : [...rides].some((r) => r.endsWith(` ${head}`)));
	const out = withSlipTodos(message, (slip) => {
		const car = slip.tickets[0] ?? slip.fields.branch ?? "?", word = slip.fields.todo?.trim();
		if (word?.toLowerCase() === "none") return "none";
		if (!word && isRiding(slip.fields)) return undefined;
		const row = word ? rowOf(word, todos, me) : ownTodo(slip, todos);
		if (row?.uid && (isOpen(row) || row.riding)) {
			notes.push(`Car ${car} carries todo #${row.id} "${row.subject.slice(0, 80)}"${word ? "" : " (if that is wrong, send the slip again with todo: #<n> or todo: none)"}.`);
			return row.uid;
		}
		if (word) notes.push(`Car ${car} carries no todo: ${word} is no open todo of this list.`);
		else if (todos.some(isOpen)) notes.push(`Car ${car} carries no todo: sb could not tell which one is its own. To hand one over with it, send the slip again with todo: #<n>.`);
		return undefined;
	});
	return { message: out, ...(notes.length ? { note: notes.join(" ") } : {}) };
}
