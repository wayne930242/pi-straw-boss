import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { addEntry } from '../server/logbook.ts';
import { parseLinks } from './links.ts';

/** `workspace`: of the main that recorded it, for its tower's logbook; missing where the ship list did (src/ship/deploy.ts), whose own record it is. */
interface Receipt { link: string; at: number; workspace?: string; from: { id: string; name: string }; slot?: string }
const root = (dir: string) => join(dir, 'pool', '_releases');
/** Beside the versions of a target, whose folder is named by a hash: `<app>/<env>` in words. No version is spelled so. */
const TARGET = '_target';
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const parts = (s: string) => s.split('@') as [string, string];
const valid = (s: string) => s.length <= 256 && s.startsWith('release:') && typeof parseLinks(s) === 'object' && !/\s/.test(s);
export async function recordRelease(dir: string, r: Receipt) {
	if (!valid(r.link)) throw new Error('done needs release:<app>/<env>@<version>');
	const pending = join(root(dir), 'pending'); await mkdir(pending, { recursive: true, mode: 0o700 });
	const id = randomUUID(), file = join(pending, id); await writeFile(file + '.tmp', JSON.stringify(r), { mode: 0o600 }); await rename(file + '.tmp', file);
}
/** Only the server writes its logbook. A crash after logging but before publishing the proof retries the same message id. */
export async function settleReleases(dir: string, now: number) {
	const base = root(dir), pending = join(base, 'pending');
	for (const id of await readdir(pending).catch(() => [])) {
		if (!/^[a-f0-9-]{36}$/.test(id)) continue;
		const file = join(pending,id); let r: Receipt;
		try { r=JSON.parse(await readFile(file,'utf8')); if(!r || typeof r.link!=='string' || !valid(r.link) || !Number.isFinite(r.at) || (r.workspace!==undefined && typeof r.workspace!=='string') || typeof r.from?.id!=='string' || typeof r.from.name!=='string') throw new Error('invalid release receipt'); }
		catch { // Preserve the unreadable receipt, but never let it hold other releases or unrelated wakes.
			await rename(file,file+'.bad').catch(()=>{}); continue;
		}
		const [target, version] = parts(r.link), store = join(base, hash(target));
		if (r.workspace !== undefined) addEntry(r.slot && /^[0-9a-f]{16}$/.test(r.slot) ? join(dir,'servers',r.slot) : dir, { at: r.at, kind: 'milestone', workspace: r.workspace, label: r.workspace, from: r.from, text: r.link, msg: `release:${id}` }, now);
		await mkdir(store, { recursive: true, mode: 0o700 }); await writeFile(join(store, version), '', { mode: 0o600 }); await writeFile(join(store, TARGET), target.slice('release:'.length), { mode: 0o600 }); await unlink(file);
	}
}
/** Dotted numeric components (missing components are zero); prereleases sort before stable, build labels have no precedence. */
function order(a: string, b: string) {
	const split = (s: string) => /^(\d+(?:\.\d+)*)(?:-([^+]+))?/.exec(s)!;
	const x = split(a), y = split(b), left = x[1]!.split('.'), right = y[1]!.split('.');
	for (let i = 0; i < Math.max(left.length,right.length); i++) { const n = BigInt(left[i] ?? 0) - BigInt(right[i] ?? 0); if (n) return n > 0 ? 1 : -1; }
	if (!x[2] || !y[2]) return Number(!x[2]) - Number(!y[2]);
	const p = x[2].split('.'), q = y[2].split('.');
	for (let i = 0; i < Math.min(p.length,q.length); i++) { const l = p[i]!, r = q[i]!; if (/^\d+$/.test(l) && /^\d+$/.test(r)) { const d = BigInt(l)-BigInt(r); if (d) return d > 0 ? 1 : -1; } else if (l !== r) return /^\d+$/.test(l) ? -1 : /^\d+$/.test(r) || l > r ? 1 : -1; }
	return p.length-q.length;
}
/** Every `<app>/<env>` with a release on record. */
export async function releaseTargets(dir: string): Promise<string[]> {
	const found = await Promise.all((await readdir(root(dir)).catch(() => [])).map(d => readFile(join(root(dir), d, TARGET), 'utf8').catch(() => '')));
	return found.filter(t => valid(`release:${t}@0`));
}
/** A previous receipt for this exact app and environment witnesses a tracked target. */
export async function tracksRelease(dir: string, link: string) {
	if (!valid(link)) return false;
	const [target] = parts(link);
	return (await readdir(join(root(dir), hash(target))).catch(() => [])).some(v => valid(`${target}@${v}`));
}
export async function releaseReached(dir: string, link: string) {
	if (!valid(link)) return false;
	const [target, wanted] = parts(link); return (await readdir(join(root(dir), hash(target))).catch(() => [])).some(v => valid(`${target}@${v}`) && order(v,wanted) >= 0);
}
/** Whether a main recorded that this release, or a later one, is reached: its receipt counts before the server has filed it. */
export async function releaseRecorded(dir: string, link: string) {
	if (await releaseReached(dir, link)) return true;
	const pending = join(root(dir), 'pending');
	for (const id of await readdir(pending).catch(() => [])) if (!/\.(?:tmp|bad)$/.test(id)) try { if ((JSON.parse(await readFile(join(pending, id), 'utf8')) as Receipt).link === link) return true; } catch { /* filed meanwhile, or unreadable */ }
	return false;
}
