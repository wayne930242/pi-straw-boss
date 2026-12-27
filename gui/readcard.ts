import type { Item, Tool } from "../src/items.ts";
import { h, nodes } from "./dom.ts";
import { m } from "./sentences.ts";

// What an agent read, as the log shows it (chat.ts): the file's name and place, the first lines of a text under its line, and all of it once the card is opened. The pictures it read stand together at the message's end (chat.ts `gallery`).
// Everything here comes from the session's own entries: nothing is read from the disk again.

/** Lines shown under a closed card; a phone shows fewer (style.css). */
const PEEK = 8;
/** Over this many lines a file is one block without numbers: a node for each would stall the page. */
const NUMBERED = 4000;
/** Files that usually hold a secret, by their name or their folder: only their name shows until he opens them. */
const SECRETS = [
	/\.env(rc)?([.-]|$)/i, /^\.(netrc|npmrc|pgpass|pypirc|git-credentials|dev\.vars)/i, /^id_(rsa|dsa|ecdsa|ed25519)/i, /^auth\.json$/i, /\.(pem|key|p12|pfx|jks|keystore|kdbx|tfvars|tfvars\.json)$/i,
	/(^|[._-])(credentials?|secrets?|tokens?|passwords?|passwd|api[_-]?keys?|service[_-]?account)([._-].*)?\.(json|ya?ml|toml|txt|ini)$/i, /^(credentials?|secrets?|tokens?|passwords?|passwd|api[_-]?keys?)$/i,
];
const SECRET_DIR = /(^|[\\/])(\.ssh|\.aws|\.docker|\.kube|\.gnupg|\.config[\\/]gh|\.?secrets)[\\/]/i;
/** Files nobody reads by their first lines. */
const BULK = /\.(log|jsonl|ndjson|csv|tsv|map|lock)$|\.min\.(js|css)$|^(package-lock\.json|pnpm-lock\.yaml)$/i;
/** A file sent from the page keeps its own name behind the time and id the server put before it. */
const UPLOAD = /pi-straw-boss-uploads\/\d+-[0-9a-f]+-([^/]+)$/;
/** What pi's read says under a file it did not read to the end: no line of the file. */
const TAIL = /\n\n\[[^\]\n]*\b(?:offset=|more lines? in file)[^\]\n]*\]\s*$/;
/** What pi's read says instead of a file: a picture it could not take, or a first line over its limit. */
const NOTE = /^(?:Read image file \[[^\]\n]*\]\s*\[Image omitted: [^\]]*\]|\[Line \d+ is [^\]\n]*, exceeds [^\n]*\])\s*$/;

export interface Read { path: string; name: string; /** The end of its folder's path: the end is what tells files apart. */ dir: string; from?: number; to?: number; /** It may hold a secret, or its path is not whole. */ shut: boolean }
export function readOf(t: Tool): Read {
	let a: { path?: unknown; file_path?: unknown; offset?: unknown; limit?: unknown } = {};
	try { a = (t.cut ? undefined : JSON.parse(t.args ?? "{}")) ?? {}; } catch {} // arguments that are no JSON: the line has the path
	const said = a.path ?? a.file_path, path = typeof said === "string" && said ? said : t.summary, parts = path.replace(/^@/, "").split(/[\\/]/).filter(Boolean), up = UPLOAD.exec(path)?.[1];
	const num = (v: unknown) => (typeof v === "number" && v >= 1 ? Math.floor(v) : undefined), limit = num(a.limit), from = num(a.offset) ?? (limit ? 1 : undefined), dirs = parts.slice(0, -1);
	const name = up ?? parts.at(-1) ?? path, shut = Boolean(t.cut) || SECRET_DIR.test(path) || SECRETS.some((s) => s.test(name));
	return { path, name, shut, dir: up ? "" : dirs.length > 2 ? `…/${dirs.slice(-2).join("/")}` : dirs.join("/"), ...(from && { from }), ...(from && limit && { to: from + limit - 1 }) };
}

/** The file's own text in a result: without pi's words under it, and without the empty line after its last one. */
const own = (r: Item) => ((text) => (r.more ? text : text.replace(/\n$/, "")))((r.text ?? "").replace(TAIL, ""));
/** Lines of a file with their numbers, which the style sheet writes: what he copies is the file's text alone, its empty lines too. */
function numbered(text: string, from: number, cls = "lines"): HTMLElement {
	const all = text.split("\n");
	if (all.length > NUMBERED) return h("pre", { class: "out" }, text);
	const box = h("pre", { class: cls }, ...all.map((line, i) => h("span", null, i < all.length - 1 ? `${line}\n` : line)));
	box.style.setProperty("--from", String(from - 1));
	return box;
}

/** The line's words: the name, its folder, and the lines asked for. */
export function readLine(f: Read): HTMLElement {
	const range = f.from === undefined ? "" : f.to === undefined ? m.read_from({ from: String(f.from) }) : m.read_lines({ from: String(f.from), to: String(f.to) });
	return h("span", { class: "sum", title: f.path }, f.name, f.dir && h("small", null, ` ${f.dir}`), range && h("small", null, ` ${range}`));
}

/** What an opened card holds: the whole path, then the text (a picture's words are pi's to the model, not his), and a button for what the page does not have yet. The text is one node until `number` is called, when the card first opens: a long log would build a node for every line of every file. */
export function readBody(f: Read, r: Item | undefined, whole: () => Promise<Item | undefined>, size: (n: number) => string): { body: HTMLElement; number(): void } {
	const body = h("div", { class: "result" }, h("p", { class: "read-path" }, f.path));
	if (!r || (r.images && !r.isError)) return { body, number() {} };
	if (!r.isError && NOTE.test(r.text ?? "")) return body.append(h("p", { class: "read-path" }, r.text!.startsWith("[Line") ? m.read_long_line() : m.image_unavailable())), { body, number() {} };
	const draw = (it: Item) => (r.isError ? h("pre", { class: "out" }, it.text ?? "") : numbered(own(it), f.from ?? 1));
	let text: HTMLElement = h("pre", { class: "out" }, r.isError ? (r.text ?? "") : own(r)), done = r.isError;
	const show = (it: Item) => { const next = draw(it); text.replaceWith(next); text = next; done = true; };
	const more = r.more ? h("button", { class: "more", type: "button" }, m.show_all({ size: size(r.bytes ?? 0) })) : null;
	more?.addEventListener("click", () => {
		more.disabled = true;
		void whole().then((it) => (it ? (show(it), more.remove()) : (more.textContent = m.unavailable())), () => (more.textContent = m.unavailable()));
	});
	body.append(...nodes(text, more));
	return { body, number: () => void (done || show(r)) };
}

/** The first lines under a closed card, or nothing for what stays closed. A press opens the card. */
export function peek(f: Read, r: Item | undefined, card: HTMLElement): HTMLElement | null {
	if (!r?.text?.trim() || r.isError || r.images || f.shut || BULK.test(f.name) || NOTE.test(r.text)) return null;
	const all = own(r).split("\n"), cut = r.more && all.length <= PEEK; // the page's own cut falls in the last line shown
	const box = numbered(all.slice(0, PEEK).join("\n") + (cut ? "…" : ""), f.from ?? 1, "lines peek");
	box.onclick = () => void (globalThis.getSelection?.()?.isCollapsed !== false && card.setAttribute("open", ""));
	return box;
}
