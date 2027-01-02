import type { Tier } from "./events.ts";
import { git, mergeTrees } from "./git.ts";

// What sb works out of an entry's diff (docs/specs/2027-01-01-ship-registry.md, "What sb fills in"): its size, its tier, whether something in it cannot be undone, its tickets and its title. No agent's word is in it.

export interface Diff { /** Every path it changes. */ paths: string[]; files: number; lines: number; tier: Tier; tierWhy: string; /** A line of a migration that nothing undoes. */ drops?: string }

const GENERATED = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|[\w.-]+\.lock|packages\.lock\.json|go\.sum|dist|generated|__generated__|__snapshots__)(\/|$)|\.(min\.(js|css)|snap|map|g\.cs|designer\.cs|pb\.go)$|_pb2?\.\w+$/i;
const MIGRATION = /(^|\/)migrations?\/|\.sql$/i;
const MANIFEST = /(^|\/)(package(-lock)?\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|yarn\.lock|bun\.lockb?|Cargo\.(toml|lock)|go\.(mod|sum)|pyproject\.toml|[\w-]*requirements[\w-]*\.txt|(poetry|uv|Pipfile|composer|Gemfile|packages)\.lock(\.json)?|Pipfile|composer\.json|Gemfile|pom\.xml|build\.gradle(\.kts)?|pubspec\.(yaml|lock)|Directory\.(Packages|Build)\.props|[^/]+\.(cs|fs|vb)proj)$/i;
const DEPLOYS = /(^|\/)(\.github|\.gitlab|\.circleci|\.buildkite|deploy(ment|ments)?|k8s|kubernetes|helm|charts|terraform|infra)\/|(^|\/)(\.gitlab-ci[^/]*|Jenkinsfile|azure-pipelines[^/]*|[^/]*Dockerfile[^/]*|(docker-)?compose[^/]*\.ya?ml|deploy(\.[^/]+)?)$|\.tf$/i;
const NAMED = /auth(?!or(?!i))|permission|policy|policies|tenant|billing|payment|invoice|security/i;
const QUIET = /(^|\/)(tests?|__tests__|specs?|docs?)\/|\.(test|spec)\.\w+$|\.(md|mdx|txt|rst|adoc)$/i;
const DROPS = /\b(DROP|RENAME|TRUNCATE)\s+\w|\bDELETE\s+FROM\b|\b(drop|rename|remove|truncate|delete)_?(column|table|index|field|model|foreign_?key|constraint|schema|enum)\b/i, DOWN = /\bdown(grade)?\b/i;
/** A repair of a reviewed head up to this size needs no second review, unless it is strict by itself. */
export const REPAIR_LINES = 200;
const STRICT_LINES = 1000, LIGHT_LINES = 200, LIGHT_FILES = 8;

/** What `head` changes since it left `base`. */
export const derive = async (root: string, base: string, head: string): Promise<Diff> => measure(root, await git(root, ["merge-base", base, head]), head);
/** What `head` changes since a commit in it was reviewed, without what came from the base. Undefined where git cannot tell the two apart. */
export async function sinceReview(root: string, base: string, reviewed: string, head: string): Promise<Diff | undefined> {
	const plain = await mergeTrees(root, reviewed, await git(root, ["merge-base", base, head]));
	return plain.conflicts ? undefined : measure(root, plain.tree, head);
}
async function measure(root: string, from: string, head: string): Promise<Diff> {
	const rows = (await git(root, ["diff", "--numstat", "-z", "--no-renames", "--no-ext-diff", "--ignore-submodules=none", from, head])).split("\0").filter(Boolean).map((row) => { const [plus, minus, ...path] = row.split("\t"); return { path: path.join("\t"), lines: (Number(plus) || 0) + (Number(minus) || 0) }; });
	const own = rows.filter((r) => !GENERATED.test(r.path)), lines = own.reduce((sum, r) => sum + r.lines, 0), paths = rows.map((r) => r.path);
	const code = own.filter((r) => !QUIET.test(r.path)), codeLines = code.reduce((sum, r) => sum + r.lines, 0);
	const strict = [MIGRATION, MANIFEST, DEPLOYS, /(^|\/)\.straw-boss\/ship\.json$/, NAMED].map((re) => paths.find((p) => re.test(p))).find(Boolean);
	const [tier, tierWhy]: [Tier, string] = strict ? ["strict", `it changes ${strict}`] : lines > STRICT_LINES ? ["strict", `${lines} changed lines`]
		: !code.length ? ["light", "only tests or documents"] : codeLines <= LIGHT_LINES && code.length <= LIGHT_FILES ? ["light", `${codeLines} lines in ${code.length} code files`] : ["normal", `${codeLines} lines in ${code.length} code files`];
	const drops = await dropped(root, from, head, paths.filter((p) => MIGRATION.test(p)));
	return { paths, files: own.length, lines, tier, tierWhy, ...(drops ? { drops } : {}) };
}
/** The first line a migration adds that drops, renames or empties something; what stands under its way back does not count. */
async function dropped(root: string, from: string, head: string, paths: string[]): Promise<string | undefined> {
	if (!paths.length) return undefined;
	let down = false;
	for (const line of (await git(root, ["diff", "-U0", "--no-renames", "--no-ext-diff", "--no-color", from, head, "--", ...paths.slice(0, 200)])).split("\n")) {
		if (line.startsWith("diff --git ")) down = /\bdown\b[^/]*$/i.test(line);
		else if (line.startsWith("+") && !line.startsWith("+++")) {
			if (DOWN.test(line)) down = true;
			else if (!down && DROPS.test(line)) return line.slice(1).trim().slice(0, 120);
		}
	}
	return undefined;
}

const TICKET = /\b(?!(?:UTF|SHA|ISO|RFC|CVE|HTTP|TLS|MD|ES|GPT)-)[A-Z][A-Z0-9]{1,9}-\d{1,6}\b/g;
export const ticketsIn = (...texts: string[]): string[] => [...new Set(texts.flatMap((t) => t.match(TICKET) ?? []))].slice(0, 20);
/** The subjects of the entry's own commits, the newest first. */
export const subjects = async (root: string, base: string, head: string): Promise<string[]> => (await git(root, ["log", "--no-merges", "--format=%s", "-n", "100", `${base}..${head}`])).split("\n").filter(Boolean);
