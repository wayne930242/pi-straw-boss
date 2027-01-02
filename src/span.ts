// A length of time as a person writes it. Pure and free of Node.

const UNIT: Readonly<Record<string, number>> = { s: 1000, m: 60_000, min: 60_000, h: 3600_000 }, MAX_MS = 7 * 24 * 3600_000;
/** `45s`, `10m`, `1h30m`, `1.5h` in ms. */
export function parseSpan(text: string): number | undefined {
	const parts = [...text.trim().matchAll(/(\d+(?:\.\d+)?)\s*(h|min|m|s)/g)], ms = parts.reduce((n, [, v, u]) => n + Number(v) * UNIT[u!]!, 0);
	return parts.length && parts.map((p) => p[0]).join("") === text.trim() && ms > 0 && ms <= MAX_MS ? Math.round(ms) : undefined;
}
/** `45 s`, `22 min`, `1 h 40 min`. */
export function spanText(ms: number): string {
	const s = Math.round(ms / 1000), m = Math.round(s / 60), h = Math.floor(m / 60);
	return s < 100 ? `${s} s` : m < 100 ? `${m} min` : m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}
