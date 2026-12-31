import type { BookDeps, SshRoute } from "./carcontext.ts";

// Where the user's ssh configuration sends a remote (issue #29). The fetch of a check reads no ssh_config (`-F /dev/null`, carmirror.ts `sshCommand`), so a `Host` alias or a key an entry names is unknown to it. What the entry says is read
// with the remote instead, by `ssh -G` (it prints the options and connects to nothing), and given to the fetch as single options: host name, port, user, host key alias, identity files and agent. Nothing else of the configuration is taken: a proxy, a
// known_hosts file, or a relaxed host key check of the entry stays out.

/** `ssh -G`'s arguments for a remote git reaches by ssh, and which of user and port the URL gives itself; undefined for any other URL. */
function target(url: string): { args: string[]; host: string; user: boolean; port: boolean } | undefined {
	const m = /^ssh:\/\/(?:([^\s/@:]+)(?::[^\s/@]*)?@)?([A-Za-z0-9][A-Za-z0-9.-]*)(?::(\d{1,5}))?(?:\/|$)/i.exec(url) ?? (url.includes("://") ? null : /^(?:([A-Za-z0-9][A-Za-z0-9._-]*)@)?([A-Za-z0-9][A-Za-z0-9.-]*)():/.exec(url));
	if (!m) return undefined;
	const [, user, host, port] = m;
	// A `Match exec` of the user's may put the name into a shell line (`%r`), and an older ssh does not refuse such a name itself.
	if (user && !USER.test(user)) return undefined;
	return { args: ["-G", ...(port ? ["-p", port] : []), ...(user ? ["-l", user] : []), "--", host!], host: host!, user: Boolean(user), port: Boolean(port) };
}

/** What each value of a route may be, whether ssh said it or a ledger row on disk keeps it. A host key alias that is an IPv6 address is not taken: it could spell this computer, and the key is then looked up under the host's own name. A user is printable ASCII only, without what ssh refuses on its command line or would expand once more (`%`); any other is not taken. */
const HOST_NAME = /^[A-Za-z0-9][A-Za-z0-9.-]*$/, PORT = /^\d{1,5}$/, USER = /^(?!-)(?:(?!["'`;&<>|(){}%])[!-~])+(?<!\\)$/, KEY_ALIAS = /^(?:[A-Za-z0-9][A-Za-z0-9.-]*|\[[A-Za-z0-9][A-Za-z0-9.-]*\]:\d{1,5})$/, FILE = /^[^"\p{Cc}]{1,1000}$/u;
/** True for a route whose every value is one `sshRoute` would give (a row on disk may hold anything). */
export function soundRoute(r: SshRoute): boolean {
	const ok = (v: unknown, re: RegExp) => typeof v === "string" && re.test(v), may = (v: unknown, re: RegExp) => v === undefined || ok(v, re);
	return typeof r === "object" && r !== null && ok(r.hostName, HOST_NAME) && may(r.port, PORT) && may(r.user, USER) && may(r.hostKeyAlias, KEY_ALIAS) && may(r.identityAgent, FILE) && Array.isArray(r.identityFiles) && r.identityFiles.every((f) => ok(f, FILE));
}
/** The names a route goes by: the host it leads to, and the one its host key is looked up under, without brackets and port. */
export const routeHosts = (r: SshRoute): string[] => [r.hostName, ...(r.hostKeyAlias ? [r.hostKeyAlias.replace(/^\[([^\]]*)\](?::\d+)?$/, "$1")] : [])];

/** The route of a remote, or undefined when the URL is not ssh, ssh cannot say, or it names a host that is no plain name or IPv4 address (the fetch then knows the URL's own host only). */
export async function sshRoute(url: string, ssh: BookDeps["ssh"], unread?: (error: unknown) => void): Promise<SshRoute | undefined> {
	const to = target(url);
	if (!to || !ssh) return undefined;
	let text: string;
	// Asked twice: an open keeps what it read, so one slow answer would leave its train unable to land.
	try { text = await ssh(to.args).catch(() => ssh(to.args)); } catch (error) { unread?.(error); return undefined; }
	const all = (name: string) => text.split(/\r?\n/).flatMap((l) => (l.startsWith(`${name} `) ? [l.slice(name.length + 1).trim()] : []));
	const one = (name: string, ok: RegExp) => { const v = all(name)[0]; return v !== undefined && ok.test(v) ? v : undefined; };
	const hostName = one("hostname", HOST_NAME);
	if (!hostName) return undefined;
	const port = to.port ? undefined : one("port", PORT), user = to.user ? undefined : one("user", USER);
	const hostKeyAlias = one("hostkeyalias", KEY_ALIAS), agent = one("identityagent", FILE);
	// The entry's key files alone: with an agent, ssh offers the listed keys in the agent's order, so a default key added here could log in as another account before the entry's is tried.
	const identityFiles = all("identityfile").filter((f) => FILE.test(f)).slice(0, 32);
	return { hostName, ...(port ? { port } : {}), ...(user ? { user } : {}), ...(hostKeyAlias ? { hostKeyAlias } : {}), identityFiles, ...(agent ? { identityAgent: agent } : {}) };
}

/** An scp-like remote without a user (`forge:acme/web.git`), which git reads as ssh: its host, when that is more than one letter (a Windows drive) and the rest is no `://` URL, `::` helper, or option. */
export const bareHost = (url: string): string | undefined => (url.length > 500 ? undefined : /^([A-Za-z0-9][A-Za-z0-9.-]+):(?!\/\/)[^\s:-]\S*$/.exec(url)?.[1]);

/** The place a route leads to, as one text to compare: the keys may change without the repository being another one. */
export const routeTo = (r: SshRoute): string => `${r.user ? `${r.user}@` : ""}${r.hostName}${r.port ? `:${r.port}` : ""}${r.hostKeyAlias ? ` (host key of ${r.hostKeyAlias})` : ""}`;

/** The ssh options of a route, `-o` values before any shell quoting. ssh takes the first value it is given of an option, and git puts the URL's own port and user behind these, so a route leaves out what the URL gives. */
export function routeOptions(r: SshRoute): string[] {
	const quoted = (v: string) => (/[\s'#\\]/.test(v) ? `"${v.replace(/\\/g, "\\\\")}"` : v);
	return [
		`HostName=${r.hostName}`, ...(r.port ? [`Port=${r.port}`] : []), ...(r.user ? [`User=${quoted(r.user)}`] : []), ...(r.hostKeyAlias ? [`HostKeyAlias=${r.hostKeyAlias}`] : []),
		...r.identityFiles.map((f) => `IdentityFile=${quoted(f)}`), ...(r.identityAgent ? [`IdentityAgent=${quoted(r.identityAgent)}`] : []),
		// ssh notes each named key file that is not there; that line must not stand before git's reason (`firstLine`).
		"LogLevel=ERROR",
	];
}
