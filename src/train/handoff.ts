import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { isAbsolute } from 'node:path';

const LIMIT = 64 * 1024;
const template = `sb: Give one then: line per step and handoff: <absolute path to a readable, nonempty text file, at most 64 KiB>. Write for a stranger:
Change and audience:
URL, screen, account kind and test data (never a password):
Each step and expected result:
Not tested:
How to undo it (rollback):
Boss approvals verbatim and their scope; permissions still missing:
Which ticket to close or leave open:
Author session id:`;

/** Read from the descriptor checked, without blocking on a pipe or trusting a size that may change. */
export function handoffText(path: string | undefined, steps?: readonly string[]): string | undefined {
	if ((!path || path === 'none') && !steps?.length && path !== '') return;
	if (!steps?.length || !path || !isAbsolute(path) || /[\p{Cc}\p{Cf}]/u.test(path)) throw new Error(template);
	try {
		const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
		try {
			const stat = fstatSync(fd);
			if (!stat.isFile() || stat.size > LIMIT || !stat.size) throw new Error();
			const bytes = Buffer.alloc(stat.size + 1);
			let at = 0;
			while (at < bytes.length) {
				const n = readSync(fd, bytes, at, bytes.length - at, null);
				if (!n) break;
				at += n;
			}
			const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, at));
			if (at !== stat.size || text.includes('\0') || !text.trim()) throw new Error();
			return text;
		} finally { closeSync(fd); }
	} catch { throw new Error(template); }
}
