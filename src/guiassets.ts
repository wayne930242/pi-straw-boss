// Serve only representations built from that same Vite output (scripts/vite-wire.ts).
// Both the original and the sidecars are held at start, never reopened by request path.
export function staticAssets(bundle: ReadonlyMap<string, Buffer>) {
	const hashed = new Set<string>(JSON.parse(bundle.get(".wire/list.json")?.toString() ?? "[]"));
	return (file: string, accept: string | undefined) => {
		const original = !file.startsWith(".wire/") && bundle.get(file);
		if (!original) return undefined;
		const headers: Record<string, string> = {};
		if (!hashed.has(file)) return { body: original, headers };
		headers["cache-control"] = "private, max-age=31536000, immutable";
		const br = bundle.get(`.wire/${file}.br`), gz = bundle.get(`.wire/${file}.gz`);
		if (!br && !gz) return { body: original, headers };
		headers.vary = "Accept-Encoding";
		const weights = new Map<string, number>();
		for (const entry of (accept ?? "").toLowerCase().split(",")) {
			const m = /^\s*(br|gzip|identity|\*)\s*(?:;\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?\s*$/.exec(entry);
			if (m) weights.set(m[1]!, Number(m[2] ?? 1));
		}
		const weight = (name: string) => weights.get(name) ?? weights.get("*") ?? 0;
		const coding = br && weight("br") >= (gz ? weight("gzip") : 0) ? "br" : "gzip";
		const encoded = coding === "br" ? br : gz;
		if (encoded && weight(coding) > 0 && weight(coding) >= (weights.get("identity") ?? 0)) {
			headers["content-encoding"] = coding;
			return { headers, body: encoded };
		}
		if ((weights.get("identity") ?? (weights.get("*") === 0 ? 0 : 1)) === 0) return { headers: { vary: headers.vary }, body: undefined };
		return { headers, body: original };
	};
}
