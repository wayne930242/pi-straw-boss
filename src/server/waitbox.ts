import { createHash } from 'node:crypto';
import type { WaitDelivery } from './waitwatch.ts';

// What one look has to say, gathered: one message for each main, with one line for each wait (docs/specs/2026-12-29-wait-links.md, section 5). A wake rereads a whole conversation, so seven landings are one wake. Every line keeps its own key and
// its own receipt: a message that did not arrive is tried again at the next look, with what is new by then.

/** One fact of a line. `quiet`: only for a main that is there, never for a tower in its place. */
export interface Note { key: string; text: string; /** The same fact as a sentence of its own, behind another one; without it the line goes on with "It". */ next?: string; quiet?: true; /** It asks nothing at once: with nothing else to say it starts no turn, and is read with the next. */ calm?: true; done(): void }
interface Line { /** Which wait it is about, and what a fact after the first calls it. */ of: string; role: string; notes: Note[] }
interface Box { send(delivery: WaitDelivery, text: string, id: string, calm: boolean): Promise<boolean>; here(delivery: WaitDelivery): boolean; lines: Map<string, Line>; /** For a main that is not there. */ tower?(delivery: WaitDelivery, text: string, id: string): Promise<boolean>; name: string }
const idOf = (notes: readonly Note[]) => `wait-${createHash('sha256').update(notes.map((n) => n.key).sort().join('\n')).digest('hex').slice(0, 32)}`;

/** `absent`: why a main is not there, in a tower's words. */
export function waitBox(towerOf: (session: string) => string | undefined, absent: (session: string) => string = () => 'is not live') {
	const boxes = new Map<string, Box>(), queued = new Map<string, number>();
	const put = (id: string, box: () => Omit<Box, 'lines'>, role: string, of: string, note: Note) => {
		if (!boxes.has(id)) boxes.set(id, { ...box(), lines: new Map() });
		const lines = boxes.get(id)!.lines, key = `${role}\0${of || note.key}`;
		if (!lines.has(key)) lines.set(key, { of, role, notes: [] });
		lines.get(key)!.notes.push(note);
	};
	return {
		/** When a key was put in a box: a wait that shows up twice in one look is said once. */
		at: (key: string) => queued.get(key),
		/** `of`: the wait, which begins its line. */
		main(session: string, role: string, of: string, note: Note, now: number, keys: string[] = [note.key]) {
			for (const key of keys) queued.set(key, now);
			put(session, () => ({ name: session, here: (d) => d.live.has(session), send: (d, text, id, calm) => d.tell(session, text, id, ...(calm ? [true as const] : [])), tower: (d, text, id) => d.tower(towerOf(session), text, `${id}-tower`) }), role, of, note);
		},
		/** What only a tower can act on. `first`: a tower that is asked before the workspace's own. */
		tower(workspace: string | undefined, note: Note, now: number, first?: { id: string; tell(text: string, id: string): Promise<boolean> | undefined }) {
			queued.set(note.key, now);
			put(`tower:${workspace ?? ''}:${first?.id ?? ''}`, () => ({ name: '', here: () => true, send: async (d, text, id) => (await first?.tell(text, id)) || d.tower(workspace, text, id) }), 'Tower', '', note);
		},
		/** Every box once. A message that did not arrive leaves its notes without a receipt, and one receiver that breaks the sending holds back no other. */
		async flush(delivery: WaitDelivery, save: () => Promise<void>, failed: (to: string, error: unknown) => void) {
			for (const box of boxes.values()) if (box.lines.size) {
				const here = box.here(delivery), rows = [...box.lines.values()].flatMap((l) => { const notes = here ? l.notes : l.notes.filter((n) => !n.quiet); return notes.length ? [{ ...l, notes }] : []; });
				for (const role of here ? [undefined] : new Set(rows.map((r) => r.role))) {
					const some = role === undefined ? rows : rows.filter((r) => r.role === role), notes = some.flatMap((r) => r.notes);
					if (!notes.length) continue;
					const lines = some.map((r) => r.of + r.notes.map((n, i) => (i && r.of ? n.next ?? ` It${n.text}` : n.text)).join('')), body = lines.length === 1 ? `sb: ${lines[0]}` : `sb: ${lines.length} notices about waits, one line each:\n${lines.map((x) => `- ${x}`).join('\n')}`;
					try {
						if (!(await (here ? box.send(delivery, body, idOf(notes), notes.every((n) => n.calm)) : box.tower!(delivery, `${role} ${box.name} ${absent(box.name)}. ${body}`, idOf(notes))))) continue;
						for (const n of notes) n.done();
						await save();
					} catch (error) { failed(box.name || 'tower', error); }
				}
			}
		},
		get empty() { return !boxes.size; },
	};
}
