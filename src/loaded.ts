import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import * as sdk from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { compactPoint } from "./compactpoint.ts";
import { type LoadedGroup, type LoadedReply, type LoadedRow, TEXT_LIMIT } from "./contracts/loaded.ts";
import { digest } from "./toolbox/files.ts";

// All the source text lives on this stack, in the session, for the duration of one request.
const { estimateTokens, buildSessionContext, getAgentDir } = sdk;
const size = (content: string) => estimateTokens({ role: "user", timestamp: 0, content });
const plain = (s: string) => s.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&apos;", "'").replaceAll("&amp;", "&");
const short = (s: string) => s.startsWith(homedir() + "/") ? "~" + s.slice(homedir().length) : s;
const clip = (s: string, limit: number) => s.slice(0, limit).replace(/[\ud800-\udbff]$/, "");
interface Part extends Omit<LoadedRow, "id" | "preview"> { group: LoadedGroup["kind"]; text?: string }

/** Consume one whole outer section at a time. In particular a block of examples in AGENTS.md
 * is opaque: never run the outer matcher on it. Unrecognised prose and pi's framing stay together. */
function promptParts(prompt: string, cwd: string, add: (p: Part) => void) {
	// Prefer the closer at a real boundary. If an extension appended free prose, use the first standalone closer.
	const block = /(?:^|\n)<([a-z][a-z0-9_-]*)>\n(?:([\s\S]*?)\n<\/\1>(?=\n\n<[a-z][a-z0-9_-]*>\n|\s*$)|([\s\S]*?)\n<\/\1>(?=\n|$))/g;
	const file = /(?:^|\n)<project_instructions path="(.*)">\n(?:([\s\S]*?)\n<\/project_instructions>(?=\n\n<project_instructions |\s*$)|([\s\S]*?)\n<\/project_instructions>(?=\n|$))/g;
	for (const [, tag, section, fallback] of prompt.matchAll(block)) {
		const body = section ?? fallback;
		if (tag === "project_context") {
			for (const [, path, contents, first] of body.matchAll(file)) {
				const text = contents ?? first;
				const name = basename(path), personal = dirname(path) === getAgentDir(), project = dirname(path) === cwd;
				add({ group: "rules", kind: "rule", name, text, source: short(path), tokens: size(text),
					...((personal || project) && /^(AGENTS|CLAUDE)\.md$/.test(name) && { target: { kind: "rules", name, id: digest(["rule", path]), ...(!personal && { project: digest(cwd) }) } }) });
			}
		} else if (tag === "skills") {
			for (const [, n, d, loc] of body.matchAll(/<skill>\s*<name>([^<]+)<\/name>\s*<description>([^<]*)<\/description>\s*<location>([^<]+)<\/location>\s*<\/skill>/g)) {
				const name = plain(n), text = plain(d), path = plain(loc);
				add({ group: "skills", kind: "skill", name, source: short(path), text, tokens: size(`${name}\n${text}`),
					target: { kind: "skills", name, folder: dirname(path), ...(path.startsWith(join(cwd, "/")) && { project: digest(cwd) }) } });
			}
		} else if (!["tools", "rules", "docs", "model", "cwd"].includes(tag)) {
			// A section name identifies the text, not the package that supplied it.
			add({ group: "extensions", kind: "extension", name: tag, source: `<${tag}>`, tokens: size(body), text: body });
		}
	}
}

function toolOrigin(source: string | undefined, path: string, name: string) {
	if (source === "local" || source === "auto" || source === "cli") {
		const file = path && basename(path), dir = path && dirname(path);
		const folder = dir && (/^(src|dist)$/.test(basename(dir)) ? dirname(dir) : dir);
		return { name: (/^index\.[cm]?[jt]s$/.test(file) ? basename(folder) : file) || name, source: path && short(path) };
	}
	if (source?.startsWith("git:")) {
		const url = source.slice(4).split(/[?#]/)[0].replace(/(\/[^/@]+)@.*$/, "$1");
		const repo = basename(url).replace(/\.git$/, "");
		return { name: repo || name, source };
	}
	return { name: source ?? name, source };
}

function parts(pi: ExtensionAPI, ctx: ExtensionContext) {
	const rows = new Map<string, Part>();
	function add(p: Part) {
		const key = digest([p.kind, p.name, p.source]), prior = rows.get(key);
		if (!prior) rows.set(key, p);
		else {
			prior.tokens += p.tokens;
			if (p.text && (prior.text?.length ?? 0) <= TEXT_LIMIT) prior.text = `${prior.text}\n\n${p.text}`;
		}
	}
	const prompt = ctx.getSystemPrompt();
	promptParts(prompt, ctx.cwd, add);
	const own = Math.max(0, size(prompt) - [...rows.values()].reduce((n, p) => n + p.tokens, 0));
	const active = new Set(pi.getActiveTools());
	for (const tool of pi.getAllTools()) {
		if (!active.has(tool.name)) continue;
		const source = tool.sourceInfo?.source, npm = source?.match(/^npm:((?:@[^/]+\/)?[^@]+)(?:@.*)?$/)?.[1];
		const text = `${tool.name}\n${tool.description}\n${JSON.stringify(tool.parameters)}`;
		add({ group: "tools", kind: "package", ...(npm ? { name: npm, source } : toolOrigin(source, tool.sourceInfo?.path, tool.name)), text, tokens: size(text),
			...(npm && { target: { kind: "packages", name: npm, id: digest(`npm:${npm}`), ...(tool.sourceInfo.scope === "project" && { project: digest(ctx.cwd) }) } }) });
	}
	// pi applies the last checkpoint, its retained tail and later context edits. System entries
	// are patches to the prompt above, not a second copy. Conversation counts need no transcript.
	const { messages } = buildSessionContext(ctx.sessionManager.getBranch());
	for (const m of messages) {
		if (m.role === "system" || (m.role === "bashExecution" && m.excludeFromContext)) continue;
		const tokens = estimateTokens(m);
		if (m.role === "custom") {
			const text = typeof m.content === "string" ? m.content : m.content.map(b => b.type === "text" ? b.text : "").join("\n");
			add({ group: "extensions", kind: "extension", name: m.customType, source: m.customType, text, tokens });
		} else if (m.role === "branchSummary" || m.role === "compactionSummary") {
			add({ group: "talk", kind: "summary", name: m.role, time: m.timestamp, tokens, text: m.summary });
		} else if (tokens) {
			add({ group: "talk", kind: m.role === "user" || m.role === "assistant" ? m.role : "result", name: "", tokens });
		}
	}
	return { rows, own, empty: !messages.some(m => m.role !== "system" && m.role !== "custom") };
}

/** The same read for the local hub and the broker. Fail closed: not even an exception message
 * (which can include the prompt, tool input, a path or a piece of JSON) goes to the hub. */
export function loaded(pi: ExtensionAPI, ctx: ExtensionContext, id?: string): LoadedReply | undefined {
	try {
		const usage = ctx.getContextUsage?.();
		if (!ctx.getSystemPrompt || !ctx.getContextUsage || !pi.getAllTools || !pi.getActiveTools || !ctx.sessionManager.getBranch || !estimateTokens || !buildSessionContext) {
			return { old: "pi", ...(usage && { window: usage.contextWindow, total: usage.tokens ?? undefined, at: compactPoint(ctx) }) };
		}
		if (!usage?.contextWindow) return;
		const { rows, own, empty } = parts(pi, ctx);
		if (id !== undefined) {
			const text = rows.get(id)?.text;
			return text === undefined ? undefined : { text: clip(text, TEXT_LIMIT), cut: text.length > TEXT_LIMIT };
		}
		const opening = empty || usage.tokens === 0, estimated = opening || usage.tokens == null;
		const sum = [...rows.values()].reduce((n, p) => n + p.tokens, 0), total = estimated ? sum + own : usage.tokens!;
		const groups = new Map<LoadedGroup["kind"], LoadedGroup>();
		// Round cumulative boundaries, not independent shares, so the last one lands on total.
		let raw = 0, used = 0;
		for (const [id, { group, text, ...row }] of rows) {
			raw += row.tokens;
			const end = sum > total ? Math.round(raw * total / sum) : raw, tokens = end - used;
			used = end;
			const g = groups.get(group) ?? { kind: group, rows: [] as LoadedRow[], tokens: 0 };
			g.rows.push({ ...row, id, tokens, ...(text !== undefined && { preview: clip(text, 400) }) });
			g.tokens += tokens; groups.set(group, g);
		}
		groups.set("rest", { kind: "rest", tokens: total - used, rows: [] });
		const biggest = (a: { tokens: number }, b: { tokens: number }) => b.tokens - a.tokens;
		for (const g of groups.values()) g.rows.sort(biggest);
		return { total, window: usage.contextWindow, at: compactPoint(ctx), estimated, ...(opening && { opening: true }), groups: [...groups.values()].sort(biggest) };
	} catch { return; }
}
