// One splice between two serialized nets. Offsets count JS string code units, not UTF-8 bytes.
// JSON.stringify escapes a lone surrogate in the middle; joining the old ends restores the pair.
export function netSplice(before: string, after: string): string | undefined {
	const limit = Math.min(before.length, after.length);
	let start = 0, tail = 0;
	while (start < limit && before.charCodeAt(start) === after.charCodeAt(start)) start++;
	while (tail < limit - start && before.charCodeAt(before.length - 1 - tail) === after.charCodeAt(after.length - 1 - tail)) tail++;
	const patch = JSON.stringify([start, before.length - tail, after.slice(start, after.length - tail)]);
	return Buffer.byteLength(patch) + 13 < Buffer.byteLength(after) ? patch : undefined; // include the named event line
}
