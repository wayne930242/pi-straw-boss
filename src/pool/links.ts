import { ticketField } from '../boardticket.ts';
import { isCode, isName } from '../train/spec.ts';

/** The first 8 digits of a session id made between 2025 and 2030 (UUIDv7, its clock first): in free text it names a main, not a commit. A link written as `car:` stays what it says. */
const isSessionStart = (t: string) => /^01(9[4-9a-f]|[ab][0-9a-f])[0-9a-f]{4}$/i.test(t);
/** Only these whole tokens are worth checking against the car book and train board. Never keep the prose. */
export function waitLinks(value: unknown) {
	const list = parseLinks(value);
	if (list !== undefined) return list === 'invalid' ? undefined : list;
	if (typeof value !== 'string') return;
	const links = [...new Set(value.split(/\s+/).flatMap(t => /^[a-f\d]{7,40}$/i.test(t) && !isSessionStart(t) ? [`car:${t.toLowerCase()}`] : isCode(t) ? [`train:${t}`] : []))];
	if (links.length) return { links, inferred: true as const };
}

/** A link list is opt-in, all-of, and never partly parsed. S2's validator distinguishes invalid lists from prose. */
export function parseLinks(value: unknown): { links: string[] } | 'invalid' | undefined {
	if (typeof value !== 'string') return;
	const tokens = value.trim().split(/\s+/);
	if (!/^(?:(?:car|train|item|todo|ticket|release):|wait:[a-f\d]{12}$)/.test(tokens[0] ?? '')) return;
	const links = new Set<string>();
	for (const token of tokens) {
		const i = token.indexOf(':'), kind = token.slice(0, i), ref = token.slice(i + 1);
		if (i < 1) return 'invalid';
		let valid = false;
		switch (kind) {
			case 'wait': valid = /^[a-f\d]{12}$/.test(ref); break;
			case 'car': valid = /^[a-f\d]{7,40}$/i.test(ref); break;
			case 'train': valid = isCode(ref); break;
			case 'item': valid = /^p_[a-z2-7]{10}$/.test(ref); break;
			case 'todo': valid = /^t_[a-z2-7]{10}$/.test(ref) || /^[\da-f]{8}#[1-9]\d*$/.test(ref) && Number.isSafeInteger(Number(ref.split('#')[1])); break;
			case 'ticket': valid = ticketField(ref).ticket === ref; break;
			case 'release': { const m = /^([^/]+)\/([^/@]+)@(\d+(?:\.\d+)*(?:[-+][\w.-]+)?)$/.exec(ref); valid = !!m && isName(m[1]) && isName(m[2]); break; }
		}
		if (!valid) return 'invalid';
		links.add(kind === 'car' ? token.toLowerCase() : token);
	}
	return { links: [...links] };
}
