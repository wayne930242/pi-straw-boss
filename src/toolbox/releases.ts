import { join } from "node:path";
import { newer } from "../semver.ts";
import { conflict, digest, record, replace, text } from "./files.ts";
import type { Inventory, PackageData } from "./inventory.ts";
import { exact } from "./registry.ts";

const skipFile = (dir: string, file: string, id: string) => join(dir, `skip-${digest([file, id])}.txt`);
export const skipped = (dir: string, file: string, id: string, version: string) => text(skipFile(dir, file, id)) === version;
export function skip(dir: string, inv: Inventory, id: string, version: string) {
	const p = inv.packages.get(id)?.row;
	if (!p?.updatable || p.newer !== version || !exact.test(version)) conflict("Check for updates again.");
	const path = skipFile(dir, inv.file, id);
	replace(path, text(path), version);
}

// A repository is an owner and a name, never a URL to follow. In particular a package
// cannot direct the server to a local service, supply credentials, or follow a redirect.
function github(repository: unknown) {
	const value = record(repository) ? repository.url : repository;
	if (typeof value !== "string") return;
	const match = /^(?:(?:git\+)?(?:https?|git|ssh):\/\/(?:git@)?github\.com\/|git@github\.com:|github:)?([\w-]+)\/([\w-][\w.-]*?)(?:\.git)?\/?$/i.exec(value);
	if (match) return `${match[1]}/${match[2]}`;
}
async function get(url: string) {
	const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(5000) });
	if (!response.ok || !response.body) { await response.body?.cancel(); return ""; }
	const chunks: Uint8Array[] = [], reader = response.body.getReader(); let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		if ((size += value.length) > 512 * 1024) { await reader.cancel(); return ""; }
		chunks.push(value);
	}
	return Buffer.concat(chunks).toString("utf8");
}
export async function releaseNotes(repository: unknown, from: string, to: string, read = get) {
	const repo = github(repository);
	if (!repo || !exact.test(from) || !exact.test(to)) return "";
	const include = (v: string) => exact.test(v) && newer(v, from) && !newer(v, to) && (!v.includes("-") || v === to);
	try {
		const rows: unknown = JSON.parse(await read(`https://api.github.com/repos/${repo}/releases?per_page=50`));
		if (Array.isArray(rows)) {
			const notes = rows.flatMap(r => !record(r) || r.draft || typeof r.tag_name !== "string" || !include(r.tag_name.replace(/^v/, "")) || typeof r.body !== "string" ? [] : [r.body.trim()]).filter(Boolean);
			if (notes.length) return notes.join("\n\n").slice(0, 6000);
		}
	} catch { /* Also try a versioned changelog. */ }
	try {
		const folder = record(repository) && typeof repository.directory === "string" && /^[\w-]+(?:\/[\w-]+)*$/.test(repository.directory) ? repository.directory + "/" : "";
		const raw = await read(`https://raw.githubusercontent.com/${repo}/HEAD/${folder}CHANGELOG.md`);
		const sections = raw.replace(/\r/g, "").split(/(?=^#{1,3}\s+\[?v?(?:\d+\.\d+\.\d+|unreleased))/gim);
		return sections.flatMap(s => {
			const m = /^#{1,3}[ \t]+\[?v?([\w.+-]+)[^\n]*\n/.exec(s);
			return m && include(m[1]!) ? [s.slice(m[0].length).trim()] : [];
		}).join("\n\n").slice(0, 6000);
	} catch { return ""; }
}
export const noteKey = (p: PackageData) => digest([p.repository, p.row.name, p.row.version, p.row.newer]);
