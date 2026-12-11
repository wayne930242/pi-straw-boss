import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";
import type { Plugin } from "vite";

// After Vite and the themes plugin have written the final bytes. Only bundler outputs, never a
// copied public/ file that happens to look hashed, are eligible for year-long private caching.
export function wireAssets(): Plugin {
	return { name: "sb-wire-assets", apply: "build", async writeBundle({ dir }, bundle) {
		if (!dir) throw Error("GUI output directory missing");
		const files = Object.keys(bundle).filter(f => /^(?:assets\/|themes\/[^/]+\/)[^/]+-[\w-]{8}\.[\w]+$/.test(f));
		const wire = join(dir, ".wire");
		await mkdir(wire, { recursive: true });
		for (const name of files) {
			if (!/\.(?:css|js|svg|json)$/.test(name)) continue;
			const bytes = await readFile(join(dir, name)), to = join(wire, name);
			const [br, gz] = await Promise.all([promisify(brotliCompress)(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }), promisify(gzip)(bytes)]);
			await mkdir(dirname(to), { recursive: true });
			if (br.length < bytes.length) await writeFile(to + ".br", br);
			if (gz.length < bytes.length) await writeFile(to + ".gz", gz);
		}
		await writeFile(join(wire, "list.json"), JSON.stringify(files));
	} };
}
