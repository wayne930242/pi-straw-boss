import { hostname } from "node:os";
import { isAbsolute } from "node:path";
import { appLinkPaths, appRepos, gitmodulesPaths, readApps } from "../train/appsconfig.ts";
import { departedBase } from "../train/departure.ts";
import { boardPath, endOf as boardEnd, readBoard, readEnd } from "../train/board.ts";
import { type CarState, endedWord, endOf, landedWord, type Setter, type StateEntry } from "../train/cars.ts";
import { isObject } from "../train/spec.ts";
import { TRAIN_KEEP_MS } from "./carkeep.ts";
import type { Departure } from "./cartodos.ts";
import { holderOf, type ReceiptLife } from "./carretake.ts";
import { type BookDeps, type Look, type PaneFacts, type SshRoute, type SshRoutes, type TrainRecord, refusal } from "./carcontext.ts";
import { blankUser, firstLine, withBase } from "./carmirror.ts";
import { iso } from "./phrase.ts";
import { bareHost, routeHosts, routeTo, soundRoute, sshRoute } from "./sshroute.ts";
import { relativeSubmoduleUrl, submoduleUrls } from "./submoduleurls.ts";

const BASE_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
/**
 * What the server fetches from: an `https://host/...` or `ssh://host/...` URL, or an scp-like `user@host:path` (no slash before the colon, so git reads it as ssh and never as a path). Anything git could read on this computer (an absolute or relative path, `~`,
 * `file://`, `x:y`), any other transport (`http`, `git`, `ext::`, `fd::`), an option, a host that begins with a dash, a user or scp path that begins with a dash, and white space are no remote: a train that reaches the checkout's configuration can point it at a
 * repository on this computer that it controls (RR-F002). So is a host that is this computer (RR2-F002): `localhost`, `*.localhost`, a loopback or `0.` address in any spelling, `0.0.0.0`, this machine's own host name and its `.local` name; an ssh to
 * those reaches a repository the train can write.
 */
const HOST = "(?<host>[A-Za-z0-9][A-Za-z0-9.-]*)", USER = "(?:[^\\s/@:-][^\\s/@:]*@)?";
const URL_OK = [new RegExp(`^https://${USER}${HOST}(?::\\d{1,5})?(?:/[^\\s]*)?$`, "i"), new RegExp(`^ssh://${USER}${HOST}(?::\\d{1,5})?(?:/[^\\s]*)?$`, "i"), new RegExp(`^[A-Za-z0-9][A-Za-z0-9._-]*@${HOST}:[^\\s-][^\\s]*$`)];
/** True for a host that is this computer, or spelled so that a resolver could read it as such (a number that is not a plain dotted quad, a quad that starts with 127 or 0). */
function localHost(host: string): boolean {
	const h = host.toLowerCase().replace(/\.+$/, "");
	if (h === "localhost" || h.endsWith(".localhost") || h === "localhost.localdomain" || h === "ip6-localhost" || h === "ip6-loopback") return true;
	const labels = h.split(".");
	if (labels.every((l) => /^(?:0x[0-9a-f]+|[0-9]+)$/.test(l))) {
		const quad = labels.length === 4 && labels.every((l) => /^(?:0|[1-9][0-9]{0,2})$/.test(l) && Number(l) <= 255);
		return !quad || labels[0] === "127" || labels[0] === "0";
	}
	const mine = hostname().toLowerCase().replace(/\.+$/, ""), short = mine.split(".")[0]!;
	return [mine, short, `${short}.local`, `${mine}.local`].includes(h);
}
export const safeUrl = (url: string): string | undefined => {
	if (url.length > 500 || url.startsWith("-") || /\/\/[^/@]*@-/.test(url)) return undefined;
	for (const re of URL_OK) {
		const host = re.exec(url)?.groups?.host;
		if (host !== undefined) return localHost(host) ? undefined : url;
	}
	return undefined;
};
/** The host of a remote `safeUrl` accepts, and nothing else of it: no userinfo, port, or path (the unchecked notice names it, U1). */
export const hostOf = (url: string): string | undefined => {
	for (const re of URL_OK) { const host = re.exec(url)?.groups?.host; if (host !== undefined) return host.toLowerCase(); }
	return undefined;
};
/** The remote a check fetches from, in the refusals' words: the project's, or that of an app that is a repository of its own (a submodule of the project, 0.80.2). */
const remoteWord = (own: string | undefined) => (own === undefined ? "the project's remote" : `the remote of app ${own.slice(0, 64)}'s repository`);
/** Failed `landed` checks of one car on one train that close it (RR2-F001), within this window; the failures older than it are forgotten. */
const FAIL_LIMIT = 3, FAIL_WINDOW_MS = 10 * 60_000;

interface AppRemoteCache {
	modules?: Awaited<ReturnType<typeof submoduleUrls>>;
	project?: Promise<string | undefined>;
}

export class CarLanding {
	private readonly d: BookDeps;
	private readonly trains = new Map<string, TrainRecord>();
	/** The remote the first train of each project was opened on in this server's life: a later open that read another one is not trusted for `landed`. An app that is a repository of its own has a remote of its own, kept under `<project>/<app>` (a project's name holds no slash), so the two are never compared with each other. */
	private readonly remotes = new Map<string, string>();
	/** The first kind of each app (`<project>/<app>`) at the first open of this server's life that listed it, with the remote read then (R0802-F001, R0802D-F001): own repository (with its remote or null) or the project's. An app that changes kind later is not trusted for `landed`: its remote has no first value to differ from. An app no open listed yet holds none. */
	private readonly kinds = new Map<string, { own: boolean; url: string | null }>();
	/** Where ssh went for each remote at the first open of this server's life that read it: a later open whose ssh configuration sends the same URL elsewhere is a remote that moved. */
	private readonly routes = new Map<string, string>();
	/** When each failed `landed` check of a car (project/train/head) happened, within the window. */
	private readonly failures = new Map<string, number[]>();

	constructor(deps: BookDeps) { this.d = deps; }

	reclaimTrains(now: number, rode: Set<string>): void {
		for (const [key, t] of this.trains) if (now - Date.parse(t.at) >= TRAIN_KEEP_MS && !rode.has(key)) this.trains.delete(key);
	}
	reclaimFailures(now: number): void {
		for (const [key, times] of this.failures) if (times.every((t) => now - t >= FAIL_WINDOW_MS)) this.failures.delete(key);
	}

	/** The remote of the project whose checkout is `checkout`, read the way `landed` will fetch it; undefined when there is none or it is no safe URL. Read at the open, before the train exists. Where ssh goes for it is added to the caller's `routes`, so an open keeps what it read itself. */
	async remoteOf(checkout: string | undefined, routes?: SshRoutes): Promise<string | undefined> {
		if (!checkout || !isAbsolute(checkout)) return undefined;
		try { return await this.usable((await this.d.git(checkout, ["config", "--get", "remote.origin.url"])).trim(), routes); } catch { return undefined; }
	}
	/**
	 * The remote when the server may fetch from it: a `safeUrl`, or an scp-like `host:path` with no user whose host the user's ssh configuration sends to another name, or which has a dot (issue #29; any other `x:y` stays no remote). Neither when ssh would go to this
	 * computer for it: an alias of `localhost` is `localhost`.
	 */
	private async usable(url: string, routes?: SshRoutes): Promise<string | undefined> {
		const safe = safeUrl(url), bare = safe === undefined ? bareHost(url) : undefined;
		if (safe === undefined && (bare === undefined || localHost(bare))) return undefined;
		const route = await sshRoute(url, this.d.ssh, (error) => this.d.log?.("cars-ssh-route-unread", { remote: blankUser(url).slice(0, 120), error: firstLine(error) }));
		if (route && routeHosts(route).some(localHost)) return undefined;
		// ssh gives the host in lower case, so `Forge` alone is no alias.
		const found = safe ?? (route && (route.hostName.toLowerCase() !== bare!.toLowerCase() || bare!.includes(".")) ? url : undefined);
		if (found && route && routes) routes[found] = route;
		return found;
	}
	/** The route an open read for a remote; refused when it leads to this computer or is not of a route's shape: it may come from a ledger row on disk. */
	private routeOf(routes: SshRoutes | undefined, url: string): { route?: SshRoute } {
		const route = routes && Object.hasOwn(routes, url) ? routes[url] : undefined;
		if (route && !soundRoute(route)) throw refusal(`sb: the ssh route kept for the remote ${blankUser(url).slice(0, 120)} is not one the server wrote, so the remote cannot be checked`);
		const here = route && routeHosts(route).find(localHost);
		if (here) throw refusal(`sb: ssh goes to this computer (${here}) for the remote ${blankUser(url).slice(0, 120)}, and a repository here is no remote`);
		return route ? { route } : {};
	}
	/** Undefined: the app shares the project's repository. Null: the app has its own repository but no safe remote. Only apps at the same open share a cache. */
	private async appRemote(checkout: string, name: string, cache: AppRemoteCache = {}, routes?: SshRoutes): Promise<string | null | undefined> {
		const repos = appRepos(checkout, name);
		if (!repos.length && !(await this.gitlink(checkout, name))) return undefined;
		for (const repo of repos) { const url = await this.remoteOf(repo, routes); if (url) return url; }
		const { root, paths: [path] } = appLinkPaths(checkout, name);
		cache.modules ??= await submoduleUrls(root, this.d.git);
		const named = path && cache.modules.get(path);
		if (!named) return null;
		if (!named.startsWith("./") && !named.startsWith("../")) return (await this.usable(named, routes)) ?? null;
		cache.project ??= this.remoteOf(root);
		return (await this.usable(relativeSubmoduleUrl(await cache.project, named) ?? "", routes)) ?? null;
	}
	/**
	 * Whether the project's own git says `app` is a submodule though no checkout of it is found (R0802-F002: `git submodule deinit`, a clone without `--recurse-submodules`): the app's `dir`, or a folder above it below the root, is a gitlink in the index of `checkout` (mode 160000) or a
	 * `path` of its `.gitmodules`. Such an app's commits are not the project's, even without a checkout, and the project's remote does not stand in.
	 */
	private async gitlink(checkout: string, app: string): Promise<boolean> {
		const { root, paths } = appLinkPaths(checkout, app);
		if (!paths.length) return false;
		const named = new Set(gitmodulesPaths(root));
		if (paths.some((p) => named.has(p))) return true;
		for (const path of paths) {
			// An entry of the index at exactly this path (a folder of the project has none), then its mode: one line, whatever the folder holds.
			try {
				await this.d.git(root, ["rev-parse", "--verify", "-q", `:0:${path}`]);
				if ((await this.d.git(root, ["--literal-pathspecs", "ls-files", "-s", "-z", "--", path])).split("\0").some((line) => line.startsWith("160000 ") && line.split("\t")[1] === path)) return true;
			} catch { /* no entry at this path */ }
		}
		return false;
	}
	/**
	 * The remote of each app of the checkout's apps.json that is a repository of its own (`appRepos`: a git submodule of the project, whose commits are not on the project's remote; R0801-F004): `remote.origin.url` of the app's checkout inside the project's, read the way
	 * `remoteOf` reads the project's, else the safe URL of the matching submodule path in the project's `.gitmodules`, else null. An app that is not listed has the project's commits and the project's remote. Read at the open with `remoteOf`, before the train exists.
	 */
	async appRemotesOf(checkout: string | undefined, routes?: SshRoutes): Promise<Record<string, string | null>> {
		if (!checkout || !isAbsolute(checkout)) return {};
		const apps = readApps(checkout), out: [string, string | null][] = [];
		const cache: AppRemoteCache = {};
		// One git at a time: a project of many submodule apps starts no burst of processes at an open.
		for (const name of new Set(apps.ok ? apps.apps.flatMap((a) => (typeof a.name === "string" ? [a.name] : [])) : [])) {
			const url = await this.appRemote(checkout, name, cache, routes);
			if (url !== undefined) out.push([name, url]);
		}
		return Object.fromEntries(out);
	}
	/** The names the checkout's apps.json lists (none when it is missing or unreadable). */
	async appNamesOf(checkout: string | undefined): Promise<string[]> {
		if (!checkout || !isAbsolute(checkout)) return [];
		const apps = readApps(checkout);
		return [...new Set(apps.ok ? apps.apps.flatMap((a) => (typeof a.name === "string" ? [a.name] : [])) : [])];
	}
	/** A train the tower opened. The first note of a code is kept: a repeated open (the opener's ledger answers it) does not change what was read at the first. */
	noteTrain(t: Omit<TrainRecord, "at">, replaces?: string): void {
		const key = `${t.project}/${t.code}`, original = this.trains.get(key);
		if (original) { if (replaces === original.session && original.integrator === t.integrator) Object.assign(original, { session: t.session, pane: t.pane, reopened: iso(this.d.now()) }); return; }
		this.trains.set(key, { ...t, heads: [...new Set(t.heads)].slice(0, 64), at: iso(this.d.now()) });
		if (t.url && !this.remotes.has(t.project)) this.remotes.set(t.project, t.url);
		for (const [url, route] of Object.entries(t.routes ?? {})) if (soundRoute(route) && !this.routes.has(url)) this.routes.set(url, routeTo(route));
		for (const app of new Set([...(t.apps ?? []), ...Object.keys(t.appUrls ?? {})])) {
			const k = `${t.project}/${app}`;
			if (!this.kinds.has(k)) this.kinds.set(k, t.appUrls && Object.hasOwn(t.appUrls, app) ? { own: true, url: t.appUrls[app] ?? null } : { own: false, url: null });
		}
		for (const [app, url] of Object.entries(t.appUrls ?? {})) if (url && !this.remotes.has(`${t.project}/${app}`)) this.remotes.set(`${t.project}/${app}`, url);
	}
	trainOf(project: string, code: string): TrainRecord | undefined { return this.trains.get(`${project}/${code}`); }
	/** The trains as their integrators' departures (cartodos.ts). */
	departures(): Departure[] { return [...this.trains.values()].map((t) => ({ project: t.project, code: t.code, session: t.session, integrator: t.integrator, at: t.reopened ?? t.at })); }

	private trainEnd(project: string, code: string, landing: boolean) {
		try {
			const file = boardPath(this.d.stateDir, project, code), board = readBoard(file);
			if (!board.ok) return;
			const end = boardEnd(board.board, readEnd(file).end);
			if (end || !landing) return end?.outcome;
			const land = board.board.steps.filter(s => s.kind === 'land' && s.status === 'completed' && s.outcome !== 'void').sort((a, b) => b.id - a.id)[0];
			return land && (land.outcome === 'passed' ? 'landed' : 'none');
		} catch { return undefined; }
	}
	/**
	 * The check of a `landed` commit (`landed`): against the base and remote the open read, when this server holds the open; else, for a train `train end` ended, against the base and remotes its open's row in the tower's opener ledger keeps, which the
	 * server read before the train existed (boss 2026-12-03, review trainrestart-F002). Nothing the checkout names now is read: the train could have rewritten it. A row of another integrator or without a remote is refused; git says whether the commit holds the car's head.
	 */
	private async landedNow(project: string, record: TrainRecord | undefined, integrator: string, path: readonly string[], head: string, commit: string, label: string, app: string, code: string): Promise<void> {
		if (record) return this.landed(project, record, head, commit, label, app);
		const open = this.d.openOf?.(project, code), kept = open?.kept, none = (why: string) => refusal(`sb: the open of train ${code} ${why}, so ${label}'s commit cannot be checked against the base and remote read before the train existed`);
		if (!open || !kept) throw none("is not in any tower's opener ledger with what it went on (it was opened before sb 0.136.0 kept that, or its row is gone)");
		if (open.sender !== integrator && !path.includes(open.sender)) throw none(`was for integrator ${open.sender}, not ${integrator}`);
		if (!kept.url && !(kept.appUrls && Object.hasOwn(kept.appUrls, app) && kept.appUrls[app])) throw none("keeps no remote it was read from");
		await this.landed(project, { project, code, session: open.main, pane: open.pane ?? "", integrator: open.sender, ...(kept.base ? { base: kept.base } : {}), heads: kept.heads, ...(kept.url ? { url: kept.url } : {}), ...(kept.appUrls ? { appUrls: kept.appUrls } : {}), ...(kept.apps ? { apps: kept.apps } : {}), ...(kept.routes ? { routes: kept.routes } : {}), at: iso(this.d.now()) }, head, commit, label, app);
	}
	/**
	 * Whether `head` is on the base of train `code` on the remote (stacked trains §3 check 1), answered with the base checked: that train's open record (its base, and its remote or its app's), else its open's `kept` row in the opener
	 * ledger, else a refusal. The mirror check of `landed` (`withBase`), off the main thread; no failure limit, so a retry while the head is not on the base yet never touches `landed`'s.
	 */
	async onBase(project: string, code: string, head: string, asker?: string): Promise<{ on: boolean; base: string }> {
		const record = this.trainOf(project, code), open = record ? undefined : this.d.openOf?.(project, code), kept = open?.kept;
		// The app is the server's own word (RV-F003): the asking train's open record, else the base train's; never the request's.
		const base = record ? record.base : kept?.base, app = (asker ? this.trainOf(project, asker)?.app : undefined) ?? record?.app;
		if (!record && !kept) throw refusal(`sb: this server holds no open of train ${code} and no tower's opener ledger keeps what it went on, so its base cannot be checked`);
		if (!base || !BASE_RE.test(base) || base.includes("..")) throw refusal(`sb: the open of train ${code} names no usable base`);
		const urls = record ? record.appUrls : kept?.appUrls, own = app && urls && Object.hasOwn(urls, app) ? urls[app] : undefined;
		if (!app && urls && Object.keys(urls).length) throw refusal(`sb: the open of train ${code} names apps with remotes of their own, and this server cannot tell which app asks (it holds no open record of the asking train, as after a restart), so its base cannot be checked; reopen the train for the server to note it again`);
		if (app && urls && Object.hasOwn(urls, app) && !own) throw refusal(`sb: app ${app.slice(0, 64)} is a repository of its own with no safe remote read at the open of train ${code}, so its base cannot be checked`);
		const url = own ?? (record ? record.url : kept?.url);
		if (!url) throw refusal(`sb: the open of train ${code} keeps no remote it was read from, so its base cannot be checked`);
		return withBase(this.d, { project, url, base, key: code, state: "landed", remote: remoteWord(own ? app : undefined), ...this.routeOf((record ?? kept)?.routes, url) }, async (git, tip) => {
			try { await git("merge-base", "--is-ancestor", head, tip); return { on: true, base }; } catch { return { on: false, base }; }
		});
	}
	/**
	 * The integrator ends a car it received (boss W45): only once the train it was received for is gone, since a live train sets its cars' fates itself (`trainLive`); with no
	 * record of the open, `landed` needs the ended train's ledger row and a sender on the verified handover path. The same git check as a train's applies.
	 */
	async endsReceived(project: string, life: ReceiptLife, receipt: StateEntry, setter: Setter, state: CarState, fields: Record<string, unknown>, head: string, label: string): Promise<void> {
		const { file } = life, integrator = holderOf(life), ended = endOf(file);
		if (ended) throw refusal(endedWord(label, ended));
		if (integrator !== setter.session) throw refusal(`sb: car ${label} was received by ${receipt.by.name}, not this session: the integrator that received a car ends it`);
		const booked = this.trainOf(project, String(receipt.train)), code = String(fields.carrier ?? receipt.train);
		const record = fields.carrier === undefined ? booked : this.trainOf(project, code);
		const landing = state === 'landed', outcome = !record || landing && fields.carrier !== undefined ? this.trainEnd(project, code, landing) : undefined;
		if (landing && fields.carrier !== undefined && outcome === 'none') throw refusal(`sb: carrier ${code} did not land`);
		const byEnd = !record && !!outcome && (landing || code === receipt.train);
		const check = new Set<string>();
		if (byEnd || (state === 'received' && !booked && this.d.openOf?.(project, String(receipt.train)))) check.add(code);
		if (landing && !booked && code !== receipt.train) check.add(String(receipt.train));
		for (const code of check) {
			// Neither end.json nor an open awaiting take-back proves the train is gone: check its panes (trainrestart-F001).
			let held: string[];
			try { held = this.d.trainPanes ? await this.d.trainPanes(project, code) : ["(no pane list)"]; } catch (error) { throw refusal(`sb: cannot tell whether train ${code} is live (Herdr's pane list could not be read: ${String((error as Error)?.message ?? error).slice(0, 200)}): try again`); }
			if (held.length) throw refusal(`sb: pane ${held.join(", ")} carries train ${code}, so it runs whatever its end.json says: the train sets its cars' fates; once its pane is closed, its integrator sets them`);
		}
		if (!record && !byEnd && (fields.carrier !== undefined || state === "landed")) throw refusal(`sb: this server holds no open of train ${code} (it was never opened here, or the server started again since): a train whose session is gone is ended with cli.mjs train end, and then its integrator sets its cars' fates; if the car rode another train, give its code in carrier`);
		if (fields.carrier !== undefined && record) {
			// A ticket can land at a newer head that holds this one: whether it did is git's word (`landed`), not the manifest's.
			if (state !== "landed" && !record.heads.includes(head)) throw refusal(`sb: car ${label}'s head ${head} is not in the manifest of carrier ${code}`);
			if (record.integrator !== setter.session) throw refusal(`sb: carrier ${code} was opened for another integrator`);
		}
		for (const t of new Set([booked, record])) if (t) { const live = await this.trainLive(t); if (live) throw refusal(live); }
		if (state === "dropped" && (!isAbsolute(String(fields.evidence)) || !this.d.exists(String(fields.evidence)))) throw refusal(`sb: dropped.evidence ${String(fields.evidence).slice(0, 200)} is not a file that exists (give its absolute path)`);
		if (state === "landed") await this.landedNow(project, record, integrator, life.handover?.path ?? [], head, String(fields.commit), label, file.app, code);
	}

	/**
	 * Why the integrator may not end a car of this train yet, or undefined once the train is gone (TCR-F001). The broker's session list alone is no answer: a train's pi that reloads, or a broker that restarts, is missing from it for a while, so a miss there
	 * would read a live train as gone. The pane the server opened the train in is the fact that stays: Herdr lists it with `sb_role=train` and this train's `sb_train` while the train's pi runs, and over its /reload too (presence.ts keeps those tokens), and
	 * its pi clears them when it ends. The train is gone only when that pane is gone or carries something else, and its session does not look up as a train either; a list that cannot be read is no answer, and refuses.
	 */
	async trainLive(record: TrainRecord): Promise<string | undefined> {
		const code = record.code, unsure = (what: string, error: unknown) => `sb: cannot tell whether train ${code} is live (${what} could not be read: ${String((error as Error)?.message ?? error).slice(0, 200)}): try again; while the train runs, it sets its cars' fates`;
		const live = `sb: train ${code} is live (session ${record.session}, pane ${record.pane}): the train sets its cars' fates; the integrator ends a car it received only once that train is gone (a train whose pi crashed keeps its pane's train tokens until they lapse: close its pane to free its cars)`;
		let pane: PaneFacts | undefined;
		try { pane = await this.d.paneOf(record.pane); } catch (error) { return unsure("Herdr's pane list", error); }
		if (pane?.role === "train" && (!pane.train || (pane.train.project === record.project && pane.train.code === code))) return live;
		let seen: Look | undefined;
		try { seen = await this.d.look(record.session); } catch (error) { return unsure(`session ${record.session}`, error); }
		return seen?.role === "train" ? live : undefined;
	}

	/**
	 * A commit is landed when git, run here, finds it on the real remote's branch of the base. The remote is the one the server read from the tower's checkout at the open, and for a car of an app that is a repository of its own (a submodule of the project) the one it read
	 * for that app there (`appRemotesOf`): the app's commits are on no branch of the project's remote. The base is the one the manifest named. The tip of that branch is read by `git ls-remote` run
	 * with no repository (cwd the file system's root, no GIT_DIR, a ceiling there), so no repository configuration is read. The fetch goes into a bare repository the server makes for this check alone under its folder (mode 700), with an empty template, and the folder is
	 * removed after it, so nothing a train wrote there earlier decides the answer (RR-F001, RR-F004). The fetch must bring exactly that tip, every object is checked as it comes in, and the mirror must hold nothing but what init and fetch wrote: the same config, no alternates,
	 * no loose object, packs git wrote (RR2-F001). Not proof against a train that wins a race inside the few seconds of a check, and a refusal does not say it did not: it is the bar, and the refusals are logged. A push the train makes itself to the base counts: the train runs
	 * the merge (§3.3). Failed checks of one car are limited (RR2-F001): three in ten minutes close it until the window passes.
	 */
	async landed(project: string, record: TrainRecord, head: string, commit: string, label: string, app: string): Promise<void> {
		const key = `${project}/${record.code}/${head}`, now = this.d.now();
		const failed = (this.failures.get(key) ?? []).filter((t) => now - t < FAIL_WINDOW_MS);
		this.failures.set(key, failed);
		const log = (reason: string, shut: boolean) => this.d.log?.("cars-landed-refused", { project, train: record.code, car: label.slice(0, 40), shut, reason: reason.slice(0, 200) });
		if (failed.length >= FAIL_LIMIT) {
			const minutes = Math.max(1, Math.ceil((failed[0]! + FAIL_WINDOW_MS - now) / 60_000));
			const word = `sb: too many failed landed checks of ${label} on train ${record.code} (${FAIL_LIMIT} in ${FAIL_WINDOW_MS / 60_000} minutes); retry in ${minutes} minute${minutes === 1 ? "" : "s"}`;
			log(word, true);
			throw refusal(word);
		}
		try { await this.checkLanded(project, record, head, commit, label, app); } catch (error) {
			failed.push(now);
			log((error as Error).message, false);
			throw error;
		}
	}
	private async checkLanded(project: string, record: TrainRecord, head: string, commit: string, label: string, app: string): Promise<void> {
		const code = record.code, base = record.base;
		if (!base || !BASE_RE.test(base) || base.includes("..")) throw refusal(`sb: the manifest of train ${code} names no usable base (base: <branch>)`);
		// The app was a repository of its own when the train opened: its remote is the one read then, and the project's remote is never asked in its place.
		const own = record.appUrls && Object.hasOwn(record.appUrls, app) ? record.appUrls[app] : undefined, mine = own !== undefined, of = mine ? `app ${app.slice(0, 64)} of project ${project}` : `project ${project}`;
		const url = mine ? own ?? undefined : record.url, remote = remoteWord(mine ? app : undefined);
		if (!url) throw refusal(`sb: the remote of ${of} was not read when train ${code} opened (the open names none or none that is safe to fetch from, as an ssh alias that leads to this computer is not, or this server learned of the train after a restart), so ${label}'s commit cannot be checked`);
		// R0802-F001: the app was the project's at the first open of this server's life and is a repository of its own now, or the other way round: neither remote has a first value of its kind to differ from, so the change itself is the refusal.
		const then = this.kinds.get(`${project}/${app}`);
		if (then && then.own !== mine) {
			const was = mine ? this.remotes.get(project) : then.url, word = (u: string | null | undefined, its: boolean) => `${its ? "its own repository's" : "the project's"}${u ? `, ${blankUser(u).slice(0, 120)}` : ""}`;
			throw refusal(`sb: the remote of app ${app.slice(0, 64)} of project ${project} changed between two opens of this server (${word(was, !mine)}, then ${word(url, mine)}); landed is not checked against a remote that moved`);
		}
		const first = this.remotes.get(mine ? `${project}/${app}` : project);
		if (first !== undefined && first !== url) throw refusal(`sb: the remote of ${of} changed between two opens of this server (${blankUser(first).slice(0, 120)}, then ${blankUser(url).slice(0, 120)}); landed is not checked against a remote that moved`);
		const via = this.routeOf(record.routes, url), firstTo = this.routes.get(url);
		if (via.route && firstTo !== undefined && firstTo !== routeTo(via.route)) throw refusal(`sb: the ssh configuration sent the remote of ${of} to another place at two opens of this server (${firstTo.slice(0, 120)}, then ${routeTo(via.route).slice(0, 120)}); landed is not checked against a remote that moved`);
		const contains = await withBase(this.d, { project, url, base, key: code, state: "landed", remote, ...via }, async (git, tip) => {
			try { await git("merge-base", "--is-ancestor", commit, tip); } catch { throw refusal(`sb: landed.commit ${commit.slice(0, 12)} is not on ${base} of ${remote}: a car has landed only when its commit is on the base's branch there`); }
			try { await git("merge-base", "--is-ancestor", head, commit); return true; } catch { return false; }
		});
		if (!contains) throw refusal(`sb: ${label}'s received head ${head.slice(0, 12)} is not an ancestor of landed.commit ${commit.slice(0, 12)} on ${base}`);
	}
	/**
	 * A car lands once (#15): `received` is refused for a head that git, run here, finds on the base's branch of the project's remote already. Nothing the book remembers is asked, so it holds after a restart, when the book no longer knows that the car landed, and
	 * for a head somebody pushed to the base by hand. The remote and the base are read now: the remote of the checkout of the integrator's workspace (where an open reads it), or the remote read by `appRemote` when the app is a repository of its own (a submodule of the
	 * project: its commits are on its own remote, and on the project's remote this check found none of them, so it let a landed car in; R0801-F004, 0.80.2), and the app's `integration.base` in that checkout's apps.json. The fetch is the one of
	 * `landed`, into a mirror of its own. When the checkout's remote cannot be read nothing is checked (`cars-received-unchecked` is logged, and the integrator's tool says so). When the remote is read but the app names no usable `integration.base`, `received` is refused (car-forward-F003; the boss's rule that a car is never landed twice wins), and so it is when git fails for any reason but reaching the remote. When
	 * `ls-remote` or the fetch fails because the remote cannot be reached or authenticated (the server's git has no credential helper, RR3-F002; repository not found counts), the car is received unchecked with that class as the reason (0.77.2). A head that is not in the base's history is the usual car. A car merged by squash or rebase has no head on the base and is not found here.
	 */
	async unlanded(project: string, app: string, head: string, label: string, look: Look, code?: string): Promise<{ unchecked?: string }> {
		const where = await this.baseOf(look, app, project, code), remote = remoteWord(where.own ? app : undefined);
		if ("unread" in where) {
			this.d.log?.("cars-received-unchecked", { project, car: label.slice(0, 40), reason: "unread" });
			return { unchecked: `the remote of ${where.own ? `app ${app.slice(0, 64)}'s own repository in ` : ""}the integrator's workspace checkout could not be read, so whether head ${head.slice(0, 12)} is on the base already was not checked` };
		}
		if ("refused" in where) {
			const word = `sb: car ${label} is not received: ${where.refused}, so whether its head ${head.slice(0, 12)} is on the base already cannot be checked. A car that is on the base is never received again: the boss sets integration.base of app ${app}`;
			this.d.log?.("cars-received-refused", { project, car: label.slice(0, 40), reason: word.slice(0, 200) });
			throw refusal(word);
		}
		const { url, base, routes } = where;
		let on: boolean;
		try {
			on = await withBase(this.d, { project, url, base, key: "receipt", state: "received", remote, ...this.routeOf(routes, url) }, async (git, tip) => {
				if (tip === head) return true;
				try { await git("cat-file", "-e", `${head}^{commit}`); } catch { return false; }
				try { await git("merge-base", "--is-ancestor", head, tip); return true; } catch (error) {
					if ((error as { code?: unknown }).code === 1) return false;
					throw refusal(`sb: git could not compare ${head.slice(0, 12)} with the tip of ${base}: ${firstLine(error)}`);
				}
			});
		} catch (error) {
			// The remote could not be reached or would not let the server in (its git has no credential helper, RR3-F002): the boss's 0.77.2 rule receives the car unchecked and says why.
			const reach = (error as { reach?: string }).reach;
			if (reach) {
				this.d.log?.("cars-received-unchecked", { project, car: label.slice(0, 40), reason: reach });
				return { unchecked: `the server could not reach ${remote}${hostOf(url) ? ` at ${hostOf(url)}` : ""} (${reach}: ${(error as Error).message.replace(/^sb: /, "").slice(0, 200)}), so whether head ${head.slice(0, 12)} is on ${base} already was not checked` };
			}
			const word = `sb: car ${label} is not received: whether its head ${head.slice(0, 12)} is on ${base} of ${remote} already could not be checked (${(error as Error).message.replace(/^sb: /, "").slice(0, 300)}). A car that is on the base is never received again, so the check has to run: try again`;
			this.d.log?.("cars-received-refused", { project, car: label.slice(0, 40), reason: word.slice(0, 200) });
			throw refusal(word);
		}
		if (on) throw refusal(landedWord(label, head, `is on ${base} of ${remote} already`));
		return {};
	}
	/**
	 * Where a car of `app` lands, read now and from nothing the book holds: the remote of the checkout of the session's workspace (its own folder when the workspace has none) and the app's `integration.base` in that checkout's apps.json. `own` says the app is a repository of its
	 * own there (`appRepos`, or a submodule with no checkout: `gitlink`): the remote is then read by `appRemote`, never replaced by the project's. `unread` when the remote cannot be read, `refused` (why) when the remote is read and the base is not there or not usable.
	 * A car received for train `code` that has departed is checked against the base that train departed with (train/departure.ts, B.5), not the file's now.
	 */
	private async baseOf(look: Look, app: string, project?: string, code?: string): Promise<{ own: boolean } & ({ url: string; base: string; routes: SshRoutes } | { unread: true } | { refused: string })> {
		let checkout: string | undefined;
		try { checkout = await this.d.checkoutOf?.(look); } catch { checkout = undefined; }
		checkout ??= look.cwd;
		if (!checkout || !isAbsolute(checkout)) return { own: false, unread: true };
		const routes: SshRoutes = {}, appUrl = await this.appRemote(checkout, app, {}, routes), own = appUrl !== undefined;
		const url = own ? appUrl : await this.remoteOf(checkout, routes);
		if (!url) return { own, unread: true };
		const departed = project !== undefined && code !== undefined ? departedBase(this.d.stateDir, project, code, app) : undefined;
		if (departed && "refusal" in departed) return { own, refused: departed.refusal.replace(/^sb: /, "") };
		let base: unknown, where = "the apps.json of the integrator's workspace checkout";
		if (departed) (base = departed.base), (where = `the settings train ${code} departed with`);
		else {
			const apps = readApps(checkout), entry = apps.ok ? apps.apps.find((a) => a.name === app) : undefined;
			if (!apps.ok) return { own, refused: "the apps.json of the integrator's workspace checkout cannot be read" };
			if (!entry) return { own, refused: `the apps.json of the integrator's workspace checkout names no app ${app}` };
			base = isObject(entry.integration) ? entry.integration.base : undefined;
		}
		if (typeof base !== "string" || !BASE_RE.test(base) || base.includes("..")) return { own, refused: `app ${app} names no usable integration.base in ${where}` };
		return { own, url, base, routes };
	}
}
