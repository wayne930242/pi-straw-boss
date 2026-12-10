import { ticketField } from '../boardticket.ts';
import { isCode, isName } from '../train/spec.ts';

/** A link list is opt-in, all-of, and never partly parsed. S2's validator distinguishes invalid lists from prose. */
export function parseLinks(value: unknown): { links: string[] } | 'invalid' | undefined {
	if (typeof value !== 'string') return;
	const tokens = value.trim().split(/\s+/);
	if (!/^(car|train|item|todo|ticket|release):/.test(tokens[0] ?? '')) return;
	const links = new Set<string>();
	for (const token of tokens) {
		const i = token.indexOf(':'), kind = token.slice(0, i), ref = token.slice(i + 1);
		if (i < 1) return 'invalid';
		let valid = false;
		switch (kind) {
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
