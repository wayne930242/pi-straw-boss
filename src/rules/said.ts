import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { isAbsolute, join, resolve } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { BASE64_RUN, SECRET } from "../boardauto.ts";

// The witness of the boss's words (docs/specs/2026-12-29-rules.md, His words): `<state dir>/said/<session>.jsonl`, one row for what he typed in the pane, answered in a dialog, or sent from a shown page, with what he
// was answering. It is written when it happens, by the hooks below and never by a tool call's words: the server takes a rule only on a row of it. A page an agent wrote runs its own script, so its sends are no row.

export interface SaidRow { id: string; at: number; via: "typed" | "answer" | "form"; text: string; /** What he was answering. */ about?: string }
export const SAID_KEEP_MS = 90 * 86_400_000;
const TEXT_MAX = 20_000, ABOUT_MAX = 600;
export const saidDir = (stateDir: string) => join(stateDir, "said");
const ID = /^[\w-]{1,128}$/;
type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

const PEM = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gu, BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/giu, IN_URL = /(\b[a-z][\w+.-]{0,31}:\/\/[^\s:/@]*):[^\s@/]+@/giu;
/** A name that says a secret follows, as the end of a longer one too (`CLIENT_SECRET`), and the value. No open-ended prefix: it made a long unbroken run cost its square. */
const NAMED = /((?:password|passwd|passphrase|pwd|secret|token|(?:api|access|private|secret)[ _-]?key|[_-]pass|\bpass(?!\s*[=:]\s*\d+\b)|密碼|口令|金鑰|密鑰)["']?\s*[=:：]\s*)(?:"[^"\n]+"|'[^'\n]+'|[^\s;,"'&，。；]+)/giu;
/** The board's token shapes, without its plain hash and its loose name and value, which are judged here. */
const TOKENS = SECRET.filter((re) => !/^\\b(?:\[0-9a-fA-F\]|\(\?:pass)/.test(re.source));
const mixed = (t: string) => /[a-z]/.test(t) && /[A-Z]/.test(t) && /\d/.test(t);
/** A long run of letters of both cases and digits is a key. A time and a session id are none, and a path is judged by each of its names. */
const unkey = (run: string): string => {
	const bare = (t: string) => t.replace(/\d{4}-\d\d-\d\dT[\d-]+Z|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, "");
	if (/^\/|^[a-z][a-z0-9_-]*\//.test(run)) return run.split("/").map((name) => (bare(name).length >= 20 && mixed(bare(name)) ? "…" : name)).join("/");
	return mixed(bare(run)) ? "…" : run;
};
/** A text with what looks like a secret masked: his words stay, and no rule quotes the rest. */
export function mask(text: string): string {
	let out = text.replace(PEM, "…").replace(IN_URL, "$1:…@").replace(BEARER, "…").replace(NAMED, "$1…");
	for (const re of TOKENS) out = out.replace(re, "…");
	out = out.replace(/\b[0-9a-f]{32,}\b/giu, (hex) => (/^[0-9a-f]{40}$/.test(hex) ? hex : "…")); // a commit's hash names his work
	return out.replace(BASE64_RUN, unkey);
}
/** Takes the rows past their time out of a session's file, whose oldest row is its first. */
function prune(file: string, now: number): void {
	const lines = readFileSync(file, "utf8").split("\n").filter(Boolean), old = (line: string | undefined) => { try { return now - (JSON.parse(line ?? "{}") as SaidRow).at > SAID_KEEP_MS; } catch { return true; } };
	if (!lines.length || !old(lines[0])) return;
	try { writeFileSync(`${file}.tmp`, lines.filter((l) => !old(l)).map((l) => `${l}\n`).join(""), { mode: 0o600 });
	renameSync(`${file}.tmp`, file); } catch { /* the next row tries again */ }
}
/** A row that cannot be written is no witness; it never stops what he did. */
export function noteSaid(stateDir: string, session: string, row: Omit<SaidRow, "id">): void {
	if (!ID.test(session)) return;
	const dir = saidDir(stateDir), file = join(dir, `${session}.jsonl`), { about: asked, ...rest } = row, text = mask(row.text) /* before the cut: half a secret has no shape */, about = asked && mask(asked);
	if (!text.trim()) return;
	try {
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		if (!existsSync(file)) for (const name of readdirSync(dir)) try { const f = join(dir, name); if (row.at - statSync(f).mtimeMs > SAID_KEEP_MS) unlinkSync(f); } catch { /* another session took it */ }
		else prune(file, row.at);
		appendFileSync(file, `${JSON.stringify({ id: randomBytes(8).toString("hex"), ...rest, text: text.slice(0, TEXT_MAX), ...(about?.trim() ? { about: tail(about.trim()) } : {}) })}\n`, { mode: 0o600 });
	} catch { /* no row, no rule on these words */ }
}
/** The end of a long paragraph is where its question stands. */
const tail = (text: string) => { const c = Array.from(text); return c.length > ABOUT_MAX ? `…${c.slice(1 - ABOUT_MAX).join("")}` : text; };
export function readSaid(stateDir: string, session: string): SaidRow[] {
	if (!ID.test(session)) return [];
	let text: string;
	try { text = readFileSync(join(saidDir(stateDir), `${session}.jsonl`), "utf8"); } catch { return []; }
	return text.split("\n").flatMap((line) => { try { const r = JSON.parse(line) as SaidRow; return typeof r?.id === "string" && typeof r.at === "number" && typeof r.text === "string" ? [r] : []; } catch { return []; } });
}

/** The last paragraph the agent wrote before his message. */
export function lastParagraph(branch: readonly unknown[]): string | undefined {
	for (let i = branch.length - 1; i >= 0; i--) {
		const e = branch[i] as { type?: string; message?: { role?: string; content?: unknown } } | undefined;
		if (e?.type !== "message" || e.message?.role !== "assistant") continue;
		const c = e.message.content, text = typeof c === "string" ? c : Array.isArray(c) ? c.flatMap((p) => (isObject(p) && p.type === "text" && typeof p.text === "string" ? [p.text] : [])).join("\n\n") : "";
		const last = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean).at(-1);
		if (last) return last;
	}
	return undefined;
}

/** His answers in a result of ask_user_question: the choice or his own words, and the note he wrote beside it. */
export function dialogAnswers(details: unknown): { text: string; about?: string }[] {
	if (!isObject(details) || details.cancelled || !Array.isArray(details.answers)) return [];
	const out = details.answers.filter(isObject).flatMap((a) => {
		const about = str(a.question) ? { about: a.question } : {}, texts = [...(Array.isArray(a.selected) ? a.selected : []), a.answer, a.notes].filter(str);
		return [...new Set(texts)].map((text) => ({ text, ...about }));
	});
	return str(details.globalNote) ? [...out, { text: details.globalNote, ...(out[0]?.about ? { about: out[0].about } : {}) }] : out;
}

interface Question { label: string; choices: Map<string, string> }
/** The questions of the forms in the documents an agent showed, by field name. */
function formQuestions(docs: readonly string[]): Map<string, Question> {
	const found = new Map<string, Question>();
	for (const doc of docs) for (const [, body] of doc.matchAll(/^```form[^\n]*\n([\s\S]*?)^```/gm)) try {
		const form = JSON.parse(body!) as Json;
		for (const q of Array.isArray(form.questions) ? form.questions : []) if (isObject(q) && str(q.name)) found.set(q.name, { label: str(q.label) ? q.label : q.name, choices: new Map((Array.isArray(q.choices) ? q.choices : []).filter(isObject).flatMap((c) => (str(c.value) && str(c.label) ? [[c.value, c.label] as const] : []))) });
	} catch { /* another form language: the field's name stands */ }
	return found;
}
/** His answers in a message of pi-better-show (its core/answer.ts): a form, a pick, a review, or feedback. The passages he commented on are the agent's words, so they are `about`. */
export function formAnswers(message: string, docs: readonly string[] = []): { text: string; about?: string }[] {
	const [body = "", other] = message.split("\n\nOther comments: "), [head = "", ...rest] = body.split("\n");
	const out: { text: string; about?: string }[] = [];
	const fields = () => rest.join("\n").split(/^- /m).slice(1).flatMap((part) => ((m) => (m ? [[m[1]!, m[2]!.trim()] as const] : []))(/^([^\n]*?): ([\s\S]*)$/.exec(part)));
	const pick = /^User picked "([\s\S]*?)"(?: for "([\s\S]*)")?\.$/.exec(body), review = /^User reviewed "(.*)":$/.exec(head), page = /^User feedback on the page "(.*)":$/.exec(head);
	if (head === "User submitted a form in the HTML review pane:") {
		const asked = formQuestions(docs);
		for (const [name, value] of fields()) if (value) out.push({ text: asked.get(name)?.choices.get(value) ?? value, about: asked.get(name)?.label ?? name });
	} else if (pick) out.push({ text: pick[1]!, ...(pick[2] ? { about: pick[2] } : {}) });
	else if (review) {
		for (const [, group, value] of body.matchAll(/^Picked(?: \((.*?)\))?: (.*)$/gm)) out.push({ text: value!, about: group ?? review[1]! });
		for (const [item, comment] of fields()) if (comment) out.push({ text: comment, about: item });
	} else if (page) for (const part of rest.join("\n").trim().split(/\n\n(?=> |Overall: )/)) {
		const lines = part.split("\n"), at = lines.findIndex((l) => !l.startsWith("> ")), text = lines.slice(at).join("\n").replace(/^Overall: /, "").trim();
		if (at >= 0 && text) out.push({ text, about: at ? lines.slice(0, at).map((l) => l.slice(2)).join("\n") : page[1]! });
	} else return [];
	return other?.trim() ? [...out, { text: other.trim(), ...(out[0]?.about ? { about: out[0].about } : {}) }] : out;
}
/** The documents this session showed, newest last, for the words of a form's questions. */
function shownDocs(branch: readonly unknown[], cwd: string): string[] {
	const paths = branch.flatMap((e) => {
		const c = isObject(e) && isObject(e.message) && e.message.role === "assistant" ? e.message.content : undefined;
		return Array.isArray(c) ? c.filter(isObject).flatMap((p) => (p.type === "toolCall" && p.name === "show_doc" && isObject(p.arguments) && Array.isArray(p.arguments.paths) ? p.arguments.paths.filter(str) : [])) : [];
	});
	return [...new Set(paths.map((p) => (isAbsolute(p) ? p : resolve(cwd, p))))].slice(-4).flatMap((p) => { try { return statSync(p).size < 1 << 20 ? [readFileSync(p, "utf8")] : []; } catch { return []; } });
}

/** The hooks for dialogs and shown pages; typed words come from recordTopicInput (topicinput.ts). */
export function registerSaid(pi: ExtensionAPI, stateDir: string, now: () => number): void {
	pi.on("tool_result", (event, ctx) => {
		if (event.toolName !== "ask_user_question" || event.isError) return;
		for (const a of dialogAnswers(event.details)) noteSaid(stateDir, ctx.sessionManager.getSessionId(), { at: now(), via: "answer", ...a });
	});
	pi.on("message_end", ({ message }, ctx) => {
		if (message.role !== "custom" || message.customType !== "better-show") return;
		const text = typeof message.content === "string" ? message.content : message.content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n");
		for (const a of formAnswers(text, /^User submitted a form/.test(text) ? shownDocs(ctx.sessionManager.getBranch(), ctx.cwd) : [])) noteSaid(stateDir, ctx.sessionManager.getSessionId(), { at: now(), via: "form", ...a });
	});
}
