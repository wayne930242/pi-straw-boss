export { browserCommand, openBrowser } from "./openbrowser.ts";
import { createHash, randomBytes } from "node:crypto";
import { staticAssets } from "./guiassets.ts";
import { createGuiReadings } from "./server/guireadings.ts";
import { createWire } from "./server/guiwire.ts";
import { statSync } from "node:fs";
import { type JobMeter, metered } from "./server/costmeter.ts";
import { createServer, type IncomingMessage, type RequestListener, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join } from "node:path";
import { waitsForLinkRequest, waitsForSecret } from "./ask.ts";
import { type ControlDeps, createControl, type LanPanel, type Reply, SCOPES, UNPAIRED } from "./control.ts";
import type { HerdrCall } from "./herdr.ts";
import type { Hub } from "./dialogs.ts";
import { type Answered, answeredOf, createAnswered } from "./answered.ts";
import { createDocs } from "./docs.ts";
import { canonical, readers } from "./history.ts";
import { HEAD_KEY } from "./headkey.ts";
import { createGrants } from "./answerpane.ts";
import type { PlainRef } from "./plainpanes.ts";
import { createMirrors } from "./mirror.ts";
import { createOperate, type Operate } from "./operateseam.ts";
import type { OperateHost } from "./server/operatehost.ts";
import type { Found, Net, Ref } from "./net.ts";
import { qr } from "./qr.ts";
import { createEntry, zhOf } from "./appentry.ts";
import { pipeline } from "node:stream";
import { createMusic } from "./music.ts"; import { listBundle } from "./guithemes.ts";
import { type LanAt, type LanEvent, lanAppCookieFor, lanCookieFor } from "./lan/access.ts";
import type { Overlay } from "./lan/faces.ts";
import type { LanHandler } from "./lan/listener.ts";
import { APP, type Access, appCookieFor, cookieFor, createAccess, type Net as Network } from "./remote.ts";
import type { ServerView } from "./server/guiprefs.ts";
import { packageRoot, VERSION as PACKAGE_VERSION } from "./server/version.ts";
import { api, type Hub as Files, image, refreshPages, timedParts, watchSession, type Watch, watchWorkspace } from "./watch.ts";

// The browser view's server: serves the built page and one live stream of the net, read-only, on 127.0.0.1 only.
// Two loopback listeners share one handler. The local one is for this computer's browser; the remote one is the only target `tailscale serve`
// points at, and every request on it is remote whatever its Host or headers say (remote.ts), so the split never rests on a proxy's headers.
// Every URL starts with a random token (/<token>/index.html, /<token>/events) and a request without it, or with another Host
// header, is refused, so other local pages cannot read the net. The only writes are POSTs under /api/sessions and /api/remote (control.ts),
// which also need the page's origin and a second secret the page carries in <meta name="sb-csrf">; every other request must be a GET.
// A third kind of listener, the LAN's, is not made here: guihost.ts binds them (lan/listener.ts) and hands each request to `Gui.lan`, the handler of kind "lan" (docs/specs/2026-10-30-sb-gui-lan.md). A request on it is remote like one on the
// remote listener, and what lets it in is lan/access.ts: the Host allow-list, the token, and the cookie of a device the boss allowed on this computer. `lan/*` routes and the `server/*` and `remote/*` ones stay this computer's page only.
// A box this computer operates (docs/specs/2026-11-07-link-operate.md §6.4) adds bases of its own to the net the pages read, and a request for one of its units (a key that starts with `x`) goes to its operate session (server/operatehost.ts) in place of
// the local route: control.ts takes the POSTs, this file the GETs, the stream's `watch` target and the terminals' streams.
// While remote access is on (remote.ts), paired devices of this machine's Tailscale user reach the same server through `tailscale serve`. The stream sends the full snapshot on connect and on every
// change (a smaller splice instead when the page opts in), plus a `ping` event every 15 s so a client can tell a silent drop from a quiet net. It polls only while someone listens.
// The page has routes (/<token>/head, /<token>/w/<workspace>[/s/<session>] and /<token>/settings[/<section>]): any such URL answers the same index.html, which carries a <base href>
// so its assets and the stream resolve from any depth. `events?watch=<session key>` adds that session's chat history to the stream,
// `events?watch=w:<workspace id>` the last line of each session there; /api/history and /api/entry page through a session's file.

// Both come from the package folder, not from this file's place: the sb server bundles this module into dist/server, where "../dist/gui" and "../package.json" are not the package's.
export const BUNDLE = join(packageRoot(), "dist", "gui");
export const VERSION: string = PACKAGE_VERSION;
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".json": "application/json", ".woff2": "font/woff2", ".mp3": "audio/mpeg", ".png": "image/png", ".webp": "image/webp", ".webmanifest": "application/manifest+json" };
const HEADERS = {
	"cache-control": "no-store",
	"referrer-policy": "no-referrer",
	"x-content-type-options": "nosniff",
	"cross-origin-opener-policy": "same-origin", // a page a document's link opens cannot steer this tab
	"content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; media-src 'self'; manifest-src 'self'; connect-src 'self'; frame-src 'self'; base-uri 'self'; frame-ancestors 'none'",
};

/** What a page at a dead address says: the same words as the open page's banner. */
const REPLACED = "This address does not work here (the sb server may have restarted, or the link expired): on this computer open /boss gui; on a phone scan a new QR code.";
const REPLACED_ZH = "這個網址在這裡無法使用（sb server 可能重新啟動過，或連結已過期）：在這台電腦請開啟 /boss gui；在手機請重新掃描新的 QR code。";
/** `kept` says the listener runs under the `keep` secrets it was given (it got both of their ports back); otherwise its token and CSRF secret are new. `lan` is the handler of kind "lan" for the LAN listeners guihost.ts binds. */
export interface Gui { /** The box's way in for an operate session (docs/specs/2026-11-07-link-operate.md §6.1): in process, scoped, with no listener of its own (operateseam.ts). */ operate: Operate; url: string; port: number; remotePort: number; token: string; csrf: string; kept: boolean; access: Access; lan: LanHandler; stop(): Promise<void>; /** The server's default view the pages follow now. */ view(): ServerView; /** Changes it: the pages served from now on carry it, and every open stream is told with a `view` event. False when it was that already. */ setView(next: ServerView): boolean; /** How many of this computer's own pages have a stream open (a paired device's are not counted): a run's dialog waits longer while one does (runkids.ts, ZF-2). */ pages(): number }
/** What the sb server hands the GUI for Wi-Fi access: the page's panel (the `lan/*` routes), the overlay marks the writing routes look at, lan.json, and where the access reports to (events, log lines). */
export interface LanOptions { panel: LanPanel; overlay: Overlay; file?: string; notify?(event: LanEvent): void; log?(event: string, fields: Record<string, unknown>): void }
/** `net` is the registry behind the net reading (the allow list of session keys); without it no session can be watched. `call` reaches Herdr for input. */
/** `hub` carries answers to the dialogs bridges relay (dialogs.ts); it runs exactly as long as the server. */
/** `onRemote` and `onRemoteOff` turn remote access on and off from the page, in the session that runs the server. `onStop` takes another session's stop request (requestStop), so the owner also takes its remote entry down; without it the server stops itself. */
export interface GuiOptions { /** He saw that his computer is free, and the notices of his phones (server/loans.ts, server/push.ts). */ loan?: ControlDeps["loan"]; push?: import("./server/push.ts").Push; /** The unattended machines (server/remote.ts): both reads of the page 「遠端機器」. */ machines?: { read(): Reply; sent(device: string, id: string): Reply }; /** The need cards kept for him (server/autoround.ts `need`). */ need?: { read(): Reply; answer(json: Record<string, unknown>, remote: boolean): Reply }; /** The ship list (server/shippage.ts): the end of a log, and his presses. */ ship?: { log(repo: string, run: string): Reply; press: NonNullable<ControlDeps["ship"]> }; /** His rules and preferences (server/rulespage.ts). */ rules?: { read(): Promise<Reply>; write: NonNullable<ControlDeps["rules"]> }; toolbox?: ControlDeps["toolbox"]; meter?: JobMeter; /** Hears of a part of a net reading that took over 10 s (watch.ts `timedParts`). */ slow?(part: string, ms: number): void; stateDir?: string; /** `pages`: whether any page listens, this computer's or a paired device's (an operate session is none). */ read(pages: boolean): Promise<Net>; /** Auto mode (server/autoops.ts). */ auto?: ControlDeps["auto"]; /** The Asks' answer route (server/askops.ts). */ asks?: ControlDeps["asks"]; /** The work board's acts (server/boardpanel.ts): the pool's Drop. */ board?: ControlDeps["board"]; /** The boss's acts on the resource lines (server/linepanel.ts). */ line?: ControlDeps["line"]; /** The record of answered blocks (answered.ts); without one it is kept in memory only. */ answered?: Answered; net?: { lookup(key: string): Found | undefined; workspace(id: string): Ref[]; dismiss?(key: string): boolean; dismissAll?(): number; plain?(id: string): PlainRef | undefined }; call?: HerdrCall; hub?: Hub; dir?: string; paired?: string; port?: number; remotePort?: number; pollMs?: number; /** How long a request waits for the reading behind it, at most (`soon`). */ soonMs?: number; idleMs?: number; pingMs?: number; onStop?(asked: Asked): void; /** A takeover is refused with 409 (the sb server is never taken over by a session of an older build, which then leaves its GUI alone). */ refuseTake?: boolean; onRemote?(): Promise<void>; onRemoteOff?(): Promise<void>; onSaveFailed?(reason: string): void; spawn?: ControlDeps["spawn"]; close?: ControlDeps["close"]; trust?: { answer: NonNullable<ControlDeps["trust"]>; watch(poke: () => void): () => void }; link?: ControlDeps["link"]; server?: ControlDeps["server"]; tower?: ControlDeps["tower"]; /** How long a preferred port that is still held (by the server this one replaces) is retried before another is taken. */ bindWaitMs?: number; /** The token and CSRF secret of the last listener with the two ports they belong to (server/guisecrets.ts): kept only when both ports are bound again; otherwise they are drawn anew. */ keep?: { token: string; csrf: string; port: number; remotePort: number }; /** The server runs with the desk switch (STRAW_BOSS_DESK=1): the page carries `<meta name="sb-desk">` and hides GUI remote access (gui/desk.ts). */ desk?: boolean; /** Wi-Fi access (the primary slot's server only). */ lan?: LanOptions; /** The server's default view the page starts with (guiprefs.ts); `auto` when none was set. */ view?: ServerView; /** The folder of Zen's music (music.ts): its audio files are listed and streamed at /api/music; none: no tracks. */ music?: string; /** The controller's end of operate (server/operatehost.ts): an unattended box's sessions show as bases of this net, and the page's requests for their units go to it. The GUI owns it from here: it is stopped with the server. */ operateHost?: OperateHost }
export interface Asked { by: string; take: boolean }

/** Starts the server. A preferred `port` and `remotePort` are reused when free. The token and the CSRF secret are drawn anew unless `keep` names them and both of its ports are bound again (D27): a listener that had to move to another port is a new one, and a page an open tab already has, or whatever else holds the old secrets, opens nothing here. */
export async function startGui({ meter, slow, machines, rules, need, ship, loan, push: phones, stateDir, toolbox, auto, asks, board, line, read, net, call, hub, answered = createAnswered({ load: () => undefined, save: () => {} }), dir = BUNDLE, paired, port = 0, remotePort = 0, pollMs = 2000, soonMs = 2000, idleMs = 10_000, pingMs = 15_000, onStop, refuseTake, onRemote, onRemoteOff, onSaveFailed, spawn, close, trust, link, server: panel, tower, bindWaitMs = 0, keep, desk = false, lan, view: firstView = "auto", music, operateHost: host }: GuiOptions): Promise<Gui> {
	try {
		if (!statSync(join(dir, "index.html")).isFile()) throw new Error();
	} catch {
		throw new Error(`The GUI bundle is missing (${dir}); build it with npm run gui:build`);
	}
	// The bundle, themes included, is read once at start (guithemes.ts): a package update replaces dist/gui under a running server, whose page names the old assets.
	const themes = listBundle(dir), bundle = themes.bundle, asset = staticAssets(bundle);
	// `build` names this bundle in the page and in each stream's hello: a page from another build, reconnecting to this server, reloads itself.
	const html = bundle.get("index.html")!, build = createHash("sha256").update(html).digest("hex").slice(0, 16);
	// The token and the CSRF secret outlive a listener that gets both of its ports back (D27, the boss's choice: a restart keeps the address, so an open page and an installed app go on). A listener that had to move to
	// another port is a new one: another account may have bound the port in the gap, and an open page reconnects to whatever answers there with the token in its URL and the CSRF secret in its requests (RC3-F002).
	// The local listener answers while the remote one binds, and a request is refused until the routes are set.
	let routes: { local: RequestListener; remote: RequestListener } | undefined;
	const refuse: RequestListener = (_req, res) => void res.writeHead(503, { ...HEADERS, "content-type": "text/plain" }).end("starting");
	const server: Server = createServer((req, res) => (routes?.local ?? refuse)(req, res)), remoteServer: Server = createServer((req, res) => (routes?.remote ?? refuse)(req, res));
	const listen = (srv: Server, at: number) => new Promise<void>((done, fail) => {
		srv.once("error", fail);
		srv.listen(at, "127.0.0.1", () => (srv.off("error", fail), done()));
	});
	// A preferred port is kept when free; otherwise any free one. The remote listener is bound second, so it can never share the local port.
	// A restart's new server asks for the port the old one is still letting go: it is retried for `bindWaitMs` before another is taken.
	const bind = async (srv: Server, preferred: number) => {
		for (const end = Date.now() + bindWaitMs; ; ) {
			try {
				await listen(srv, preferred);
				break;
			} catch (error) {
				if (!preferred || (error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
				if (Date.now() < end) {
					await new Promise((r) => setTimeout(r, 100));
					continue;
				}
				await listen(srv, 0);
				break;
			}
		}
		return (srv.address() as AddressInfo).port;
	};
	let bound: number, boundRemote: number;
	try {
		bound = await bind(server, port);
		boundRemote = await bind(remoteServer, remotePort);
	} catch (error) {
		server.close();
		throw error;
	}
	const kept = Boolean(keep && keep.port === bound && keep.remotePort === boundRemote);
	const token = kept ? keep!.token : randomBytes(16).toString("hex"), csrf = kept ? keep!.csrf : randomBytes(16).toString("hex");
	// The server's default view rides in the page (`sb-view`, read before the first paint, so a device that follows the server shows it with no flash) and in each stream's `hello`; a change is a `view` event to the open streams.
	let view: ServerView = firstView;
	const pageOf = () => themes.page(html.toString("utf8"), view).replace("<head>", `<head>\n<base href="/${token}/">\n<meta name="sb-csrf" content="${csrf}">${desk ? '\n<meta name="sb-desk" content="1">' : ""}\n<meta name="sb-view" content="${view}">\n<meta name="sb-build" content="${build}">`);
	const remoteManifest = (() => {
		try {
			const manifest = bundle.get("manifest.webmanifest");
			return manifest && JSON.stringify({ ...JSON.parse(manifest.toString("utf8")), start_url: APP, scope: "/" });
		} catch {
			return undefined; // a manifest that is not JSON is served as it is
		}
	})();
	const library = createMusic(music);
	// A tower's or the head's key reaches its headless runs' live text and dialogs (watch.ts `RunSide`) through the tower panel; any other key has none.
	const runSide = (key: string) => {
		const f = net?.lookup(key);
		if (!tower?.liveText || (f?.role !== "tower" && f?.role !== "head")) return undefined;
		const ws = f.role === "head" ? HEAD_KEY : f.base;
		return { live: () => tower.liveText!(ws), dialogs: () => tower.dialogs?.(ws) ?? [] };
	};
	const files: Files = { lookup: (key) => net?.lookup(key), workspace: (id) => net?.workspace(id) ?? [], readers: readers(), run: runSide };
	// Turning remote access off ends the streams of remote pages, and unpairing a device ends that device's (`remotes` names each stream's device); their next request finds the cookie void.
	const clients = new Map<ServerResponse, Watch | undefined>(), remotes = new Map<ServerResponse, { device: string; net: Network }>();
	// A device's streams end with it (`device` names it), or all of a network's when only `net` is named, or every remote one when neither is (a new token).
	const access = createAccess(token, (device, net) => {
		remotes.forEach((d, c) => (!device || d.device === device) && (!net || d.net === net) && (wire.close(c), c.end()));
		if (net !== "tailnet") docs?.revoke(device); // a LAN device's document tickets and answer nonces end with it (Unpair, Unpair all, Wi-Fi access off, a new token)
	}, paired, { ...(lan ? { file: lan.file } : {}), ...(lan?.notify ? { notify: lan.notify } : {}), ...(lan?.log ? { log: lan.log } : {}) });
	const pair = (code = access.pair(), host = access.remote?.host, url = `https://${host}/${token}/pair/${code}`) => (code && host ? { url, rows: qr(url).map((row) => row.map(Number).join("")), code: access.pairCode() } : undefined);
	const entry = createEntry(access, token, HEADERS), opened = call && createGrants({ call }), grants = opened && { ...opened, get: (id: string) => opened.get(id) ?? ((p) => p && { id, session: "", ...p, at: 0 })(net?.plain?.(id)) }, mirrors = createMirrors({ call, lookup: (key) => net?.lookup(key), secret: waitsForSecret, canonical }), docs = hub && createDocs(hub, (key) => net?.lookup(key)?.name ?? key, { answered });
	const stop = (asked: Asked) => (refuseTake && asked.take ? false : (setTimeout(() => (onStop ? onStop(asked) : void halt()), 10), true)); // after the reply has gone out
	const dismissAll = async () => {
		const n = net?.dismissAll?.() ?? 0;
		if (n) await soon();
		return n;
	};
	const control = createControl({ stateDir, ...(rules ? { rules: async (key: string, action: string, json: Record<string, unknown>, remote: boolean) => { const done = await rules.write(key, action, json, remote); await soon(); return done; } } : {}), ...(need ? { need: async (json: Record<string, unknown>, remote: boolean) => { const done = need.answer(json, remote); await soon(); return done; } } : {}), ...(ship ? { ship: async (...press) => { const done = await ship.press(...press); await soon(); return done; } } : {}), ...(loan ? { loan: (json: Record<string, unknown>) => { const done = loan(json); void tick(); return done; } } : {}), ...(phones ? { push: phones } : {}), loaded: hub?.loaded, toolbox, ...(auto ? { auto } : {}), ...(asks ? { asks: { answer: async (id, json, remote) => { const done = await asks.answer(id, json, remote); await soon(); return done; } } } : {}), ...(board?.drop ? { board: { drop: async (json) => { const done = await board.drop!(json); await soon(); return done; } } } : {}), ...(line ? { line: async (op, json) => { const done = await line(op, json); await soon(); return done; } } : {}), bridge: host?.bridge, grants, ...(lan ? { lan: lan.panel, overlay: lan.overlay } : {}), link, server: panel, tower: tower?.memory ? { ...tower, memory: async (ws, json) => { const done = await tower.memory!(ws, json); await soon(); return done; } } : tower, lookup: (key) => net?.lookup(key), call, csrf, canonical, pair, remoteOn: onRemote, remoteOff: onRemoteOff, paired: { on: () => Boolean(access.remote), ...access.devices, unsaved: access.unsaved }, saveFailed: onSaveFailed, spawn, close: close && (async (kind, json) => (await tick(), close(kind, json, tick))), dismiss: async (key) => typeof key === "string" && Boolean(net?.dismiss?.(key)) && (await soon(), true), dismissAll, mirrors, stop, secret: waitsForSecret, linkRequest: waitsForLinkRequest, trust: trust?.answer, answers: hub && { has: hub.has, replay: hub.replay, ended: hub.ended, send: hub.send, probe: hub.probe, commands: hub.commands, pull: hub.pull, target: async (key, quick) => (await (quick ? soon() : tick()), hub.target(key, quick)) }, docs, answered });
	let problem: string | undefined, inflight: Promise<void> | undefined, local: Net | undefined;
	let poll: ReturnType<typeof setInterval> | undefined, stopPages: (() => void) | undefined, stopped = false;
	const wire = createWire();
	const send = (to: ServerResponse, data: string, event?: string) => to.writableEnded || wire.write(to, `${event ? `event: ${event}\n` : ""}data: ${data}\n\n`); // a reading in flight at stop ends after the streams
	const push = (data: string, event?: string) => clients.forEach((_, c) => send(c, data, event));
	const readings = createGuiReadings(send, wire.behind);
	// Every headless run's dialogs (docs/specs/2026-11-24-zen-f.md §7.3): a `run-dialogs` event to this computer's own pages only, whatever they watch, sent when they changed. A paired device's stream never gets one (`NO_RELAY`).
	const runSeen = new Map<ServerResponse, string>();
	const runDialogs = () => {
		if (!tower?.dialogs) return;
		const json = JSON.stringify(tower.dialogs(HEAD_KEY));
		clients.forEach((_, c) => remotes.has(c) || (runSeen.get(c) ?? "[]") === json || (runSeen.set(c, json), send(c, json, "run-dialogs")));
	};
	// One reading at a time; a caller that arrives meanwhile waits for the one in flight.
	const timed = timedParts(slow);
	const refresh = metered(meter, "gui-tick", async () => {
		try {
			const net = (local = await timed("read", () => read(clients.size > 0)));
			const moved = readings.publish(host ? host.merge(net) : net, problem !== undefined);
			problem = undefined;
			if (moved) operate.notify();
			runDialogs();
			refreshPages(clients.values(), timed);
			await timed("operate", () => operate.refresh());
		} catch (error) {
			// The stream stays up and says why the net is unreadable, once per distinct reason.
			const message = (error as Error).message;
			if (message !== problem) push(JSON.stringify(message), "problem");
			problem = message;
		}
	});
	const tick = () => (inflight ??= refresh().finally(() => (inflight = undefined)));
	/** The same reading for a request whose act is done, or that is checked again by what it names: it is waited for a moment, so that the reply finds the page fresh, and goes on behind the reply when it is slow (one took 730 s, and his answers hung). */
	const soon = () => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		return Promise.race([tick().catch(() => {}), new Promise<void>((done) => (timer = setTimeout(done, soonMs)).unref())]).finally(() => clearTimeout(timer));
	};
	// Operate sessions also need the poll. Only page streams need pings and the trust watch (closing an idle directory watch can stall a restart).
	const pulse = () => {
		const pages = !stopped && clients.size > 0, listening = pages || (!stopped && operate.size() > 0);
		if (listening && !poll) poll = setInterval(() => void tick(), pollMs).unref();
		if (!listening && poll) (clearInterval(poll), (poll = undefined));
		if (pages && !stopPages) {
			const beat = setInterval(() => push("", "ping"), pingMs).unref();
			let active = true, queued = false;
			const poke = async () => {
				if (!active || queued) return;
				if (inflight) { queued = true; await inflight; queued = false; }
				if (active) void tick();
			};
			const unwatch = trust?.watch(poke);
			if (unwatch && inflight) void poke(); // The pending reading may predate this watch.
			stopPages = () => { active = false; clearInterval(beat); unwatch?.(); };
		}
		if (!pages && stopPages) { stopPages(); stopPages = undefined; }
	};
	const operate = createOperate({
		control, files, mirrors, call, active: pulse, timed,
		net: async (fresh) => {
			if (fresh || readings.paired === undefined) await tick();
			if (readings.paired === undefined) throw new Error(problem ?? "The net cannot be read yet.");
			return JSON.parse(readings.paired) as Net;
		},
	});
	const events = (req: IncomingMessage, res: ServerResponse, target: string | null, delta: boolean, remote?: { device: string; net: Network }) => {
		res.writeHead(200, { ...HEADERS, "content-type": "text/event-stream", connection: "keep-alive", ...(remote ? wire.open(res, req.headers["accept-encoding"]) : {}) });
		if (remote) remotes.set(res, remote);
		// `hello` names this stream for the terminal mirrors it attaches (mirror.ts), which end with it; before the net's first reading, after it.
		const to = (event: string, data: unknown) => send(res, JSON.stringify(data), event), stream = randomBytes(16).toString("hex"), hello = () => to("hello", { stream, build, view });
		mirrors.open(stream, to);
		host?.bridge.mirrorOpen(stream, to);
		const left = host?.page();
		if (readings.paired !== undefined) hello();
		// A box's unit or base (a key of the operate host's) is watched through its session; any other target is a local one.
		const watch = (target && host?.bridge.watch(target, to)) || (target?.startsWith("w:") ? watchWorkspace(files, target.slice(2), to) : target ? watchSession(files, target, to, { local: !remote }) : undefined);
		clients.set(res, watch);
		const detach = readings.attach(res, !!remote, delta);
		pulse();
		// The registry is filled by reading the net, so a watched page starts once a reading exists, and an attach finds its session then.
		const first = readings.paired === undefined;
		if (clients.size === 1 || first) void tick().catch(() => {}).finally(() => first && hello());
		else refreshPages([watch], timed);
		req.on("close", () => {
			clients.delete(res);
			detach();
			wire.close(res);
			remotes.delete(res);
			runSeen.delete(res);
			mirrors.close(stream);
			host?.bridge.mirrorClose(stream);
			left?.();
			watch?.stop();
			pulse();
		});
	};
	// One handler per listener: `kind` is the listener a request arrived on, which alone decides whether it may count as local. A request of kind "lan" comes from a LAN listener (guihost.ts) with `at`, what that listener tells of it.
	const handler = (kind: "local" | "remote" | "lan", own: () => Server) => (req: IncomingMessage, res: ServerResponse, at?: LanAt) => {
		if (kind === "lan" && !at) return void res.writeHead(403, { ...HEADERS, "content-type": "text/plain" }).end("forbidden");
		const url = new URL(req.url ?? "/", "http://local"), pathname = url.pathname;
		const [, given, ...path] = pathname.split("/");
		const fail = (code: number) => res.writeHead(code, { ...HEADERS, "content-type": "text/plain" }).end(code === 403 ? "forbidden" : "not found");
		const answer = ({ status, body, after }: Reply) => res.writeHead(status, { ...HEADERS, "content-type": TYPES[".json"] }).end(JSON.stringify(body), after);
		// The installed app's fixed entry exists on the remote and the LAN listeners only; on the local one `sb-app` is just a wrong token.
		if (kind !== "local" && given === APP.slice(1, -1)) return void entry(req, res, path, kind === "lan" ? at : undefined);
		// A browser asks for an icon on its own: on the LAN listener the entry's pages are the only thing it loads, and an icon request must not count toward the 20 refusals that lock a waiting phone out. The pages declare an empty icon; a browser that asks anyway gets a plain 404.
		if (kind === "lan" && (req.method === "GET" || req.method === "HEAD") && /^\/(favicon\.ico|apple-touch-icon(-precomposed|-\d+x\d+)*\.png)$/.test(pathname) && access.lan.admits(req, at)) return void res.writeHead(404, { ...HEADERS, "content-type": "text/plain" }).end(req.method === "HEAD" ? undefined : "not found");
		const who = access.check(req, kind, kind === "lan" ? at!.port : (own().address() as AddressInfo).port, given, path, at);
		const wifi = kind === "lan", command = wifi ? "/boss gui lan" : "/boss gui remote";
		if ("status" in who) {
			if (who.status === 429) return void res.writeHead(429, { ...HEADERS, "content-type": "text/plain" }).end("too many requests");
			// A page load at a dead address (the token was replaced by a restart) says so, without a secret in it; a script's request gets the plain refusal. On the remote listener a document load by this machine's user goes
			// on to the fixed entry instead: an installed app's start URL is a dead address after a new token (a rotation, a lost store, a moved port), and the entry is where it pairs again.
			const document = req.method === "GET" && req.headers["sec-fetch-dest"] === "document";
			if (who.status === 403) return void (document && (kind === "lan" ? access.lan.admits(req, at) : kind === "remote" && access.admits(req)) ? res.writeHead(302, { ...HEADERS, location: APP }).end() : document ? res.writeHead(403, { ...HEADERS, "content-type": TYPES[".html"] }).end(`<!doctype html><meta charset="utf-8"><p>${zhOf(req) ? REPLACED_ZH : REPLACED}</p>`) : fail(403));
			// The SameSite=Strict cookie stays behind on a navigation from another site, and Android counts launching the installed app as one: such a
			// page load reloads itself once, a same-origin navigation that carries the cookie when this device has one. Sec-Fetch-Site decides, so the
			// reload never loops, and a browser that sends no Sec-Fetch-Site gets the plain refusal.
			const site = req.headers["sec-fetch-site"];
			if (document && typeof site === "string" && site !== "same-origin") return void res.writeHead(401, { ...HEADERS, "content-type": TYPES[".html"] }).end(`<!doctype html><meta http-equiv="refresh" content="0"><p><a href="">Open the straw net</a></p><p>If it does not open, this device is not paired: scan a new QR code from ${command}.</p>`); // the link, same-origin too, for a browser that blocks refresh
			// A same-origin page load that still has no pairing (an installed app has no address bar to go anywhere else) goes to the fixed entry, which asks for a pairing code.
			if (document && site === "same-origin") return void res.writeHead(302, { ...HEADERS, location: APP }).end();
			return void res.writeHead(401, { ...HEADERS, "content-type": "text/plain" }).end(wifi ? `This device is not paired. Run ${command} on the computer that runs Straw Boss and scan the new QR code with this device's camera, or open the installed app again and type the pairing code ${command} shows (${APP}); the computer then asks you to allow this device.` : `This device is not paired. Scan a new QR code from ${command} with this device's camera; it opens in the browser. In an installed app, open the app again and type the pairing code that ${command} shows beside the QR on the page it opens (${APP}); on iOS the app has cookies of its own, so scanning the QR in Safari does not pair it.`);
		}
		if ("reissue" in who && who.reissue) res.setHeader("set-cookie", wifi ? [lanCookieFor(token, who.reissue), lanAppCookieFor(who.reissue)] : [cookieFor(token, who.reissue), appCookieFor(who.reissue)]); // a use renewed the pairing: the browser's cookies last 90 days from now
		// A pairing code was just exchanged: the cookies are set, and the page reloads itself, so they also ride on a same-site navigation.
		if ("cookie" in who) return void res.writeHead(200, { ...HEADERS, "content-type": TYPES[".html"], "set-cookie": [cookieFor(token, who.cookie), appCookieFor(who.cookie)] }).end(`<!doctype html><meta http-equiv="refresh" content="0;url=/${token}/"><p>Paired. Opening the straw net…</p>`);
		// On a LAN listener a document needs the allowed device's cookie, and everything it fetches a ticket that load hands out (docs.ts); the listener's own verdict says whether this request carried the cookie.
		const wifiDoc = "net" in who && who.net === "lan" ? { token, cookie: Boolean("device" in who && who.device), ...("device" in who && who.device ? { device: who.device } : {}) } : undefined;
		if (path[0] === "doc") return void (docs ? docs.serve(req, res, path.slice(1), who.origin, wifiDoc).catch(() => res.destroy()) : fail(404)); // the documents sessions show (docs.ts)
		if (path[0] === "api") {
			let parts: string[];
			try {
				parts = path.slice(1).map(decodeURIComponent);
			} catch {
				return void fail(404);
			}
			// Only this machine stops, restarts, or reads the log of the server, opens it to the tailnet or closes it, and lists or unpairs devices.
			if ((parts[0] === "server" || parts[0] === "remote" || parts[0] === "lan") && who.remote) return void answer({ status: 403, body: { error: "local_only", reason: "This is done on this computer's own page." } });
			// Wi-Fi access's two reads (this computer's page only, checked above): who is waiting, and the public certificate files to share. Its writes are POSTs to control.ts.
			if (req.method === "GET" && parts[0] === "lan" && lan) {
				if (parts.length === 2 && parts[1] === "pending") return void answer(lan.panel.pending(url.searchParams.get("peek") === "1"));
				const file = parts.length === 3 && parts[1] === "ca" ? lan.panel.file(parts[2]!) : undefined;
				return void (file ? res.writeHead(200, { ...HEADERS, "content-type": file.type, "content-disposition": `attachment; filename="${parts[2]}"` }).end(file.bytes) : fail(404));
			}
			if (req.method === "GET" && parts[0] === "rules" && parts.length === 1 && rules) return void rules.read().then(answer, () => answer({ status: 500, body: { error: "internal", reason: "The request could not be handled." } }));
			if (req.method === "GET" && parts[0] === "machines" && machines) {
				if (parts.length !== 1 && !(parts.length === 4 && parts[2] === "sent")) return void fail(404);
				try { return void answer(parts.length === 1 ? machines.read() : machines.sent(parts[1]!, parts[3]!)); } catch { return void answer({ status: 500, body: { error: "internal", reason: "The request could not be handled." } }); }
			}
			if (req.method === "GET" && parts[0] === "need" && parts.length === 1) return void (need ? answer(need.read()) : fail(404));
			if (req.method === "GET" && parts[0] === "ship") return void (ship && parts.length === 4 && parts[2] === "run" ? answer(ship.log(parts[1]!, parts[3]!)) : fail(404));
			if (req.method === "GET" && parts[0] === "push" && parts.length === 1) {
				if (!phones) return void fail(404);
				if (!("device" in who && who.device)) return void answer({ status: 403, body: { error: "local_only", reason: UNPAIRED } });
				try { return void answer(phones.read(who.device)); } catch { return void answer({ status: 500, body: { error: "internal", reason: "The request could not be handled." } }); } // the first read writes the key
			}
			if (SCOPES.includes(parts[0]!) && !(req.method === "GET" && parts[0] === "doc")) return void control(req, who.origin, parts, who.remote, "device" in who ? who.device : undefined).then(answer, () => answer({ status: 500, body: { error: "internal", reason: "The request could not be handled." } }));
			// Which blocks of a unit's messages were answered (answered.ts): this computer's record, also for a box's unit, whose keys are this server's own.
			if (req.method === "GET" && parts[0] === "answered" && parts.length === 2) return void answer(answeredOf(answered, parts[1]!));
			// A box's unit: its history, an entry and an image are read through its session (a reply the sanitizer took, or the error the page gets for one it did not).
			const far = req.method === "GET" ? host?.bridge.claim("GET", parts, {}, url.searchParams) : undefined;
			if (far) return void far.send().then((r) => {
				const pic = r.status === 200 && parts[0] === "image" ? (r.body as { type: string; bytes: Buffer }) : undefined;
				if (pic) return void res.writeHead(200, { ...HEADERS, "content-type": pic.type, "cache-control": "private, max-age=86400" }).end(pic.bytes);
				answer(r);
			}, () => answer({ status: 500, body: { error: "internal", reason: "The request could not be handled." } }));
			// An entry never changes once written, so its image is cached for a day; the token in the URL keeps it to this page.
			if (req.method === "GET" && parts[0] === "image") return void image(files, parts.slice(1)).then((p) => (p ? res.writeHead(200, { ...HEADERS, "content-type": p.type, "cache-control": "private, max-age=86400" }).end(p.bytes) : fail(404)), () => fail(404));
			// Zen's music: the list, and one track with range requests (music.ts). Same token and paired-device checks as the reads around it; the folder's files are the only thing it reads.
			if (req.method === "GET" && parts[0] === "music") {
				if (parts.length > 2) return void fail(404);
				if (!parts[1]) return void library.list().then((tracks) => answer({ status: 200, body: { tracks } }), () => fail(404));
				return void library.open(parts[1], req.headers.range, [req.headers["if-range"]].flat()[0]).then((hit) => {
					if (!hit) return fail(404);
					if (res.destroyed) return void hit.body?.destroy(); // the request went away while the file was being opened: nothing would ever close it
					if (hit.headers.etag && req.headers["if-none-match"] === hit.headers.etag) return void (hit.body?.destroy(), res.writeHead(304, { ...HEADERS, "cache-control": hit.headers["cache-control"]!, etag: hit.headers.etag }).end());
					res.writeHead(hit.status, { ...HEADERS, ...hit.headers });
					if (!hit.body) return res.end();
					pipeline(hit.body, res, () => {}); // closes the file when the response ends, errors, or is aborted
				}, () => fail(404));
			}
			if (req.method === "GET") return void ((parts[0] === "doc" && docs ? docs.text(parts[1] ?? "", wifiDoc && { cookie: wifiDoc.cookie }) : api(files, parts, url.searchParams)).then(answer, () => fail(404)));
		}
		if (req.method !== "GET") return void fail(403);
		// The page loads its assets and the stream relative to its own URL, so that URL must end with a slash.
		if (path.length === 0) return void res.writeHead(308, { ...HEADERS, location: `${pathname}/` }).end();
		if (path.join("/") === "events") return events(req, res, url.searchParams.get("watch"), url.searchParams.get("delta") === "1", who.remote ? { device: who.device ?? "", net: wifi ? "lan" : "tailnet" } : undefined);
		if (path[0] === "w" || path[0] === "a" || path[0] === "settings" || /^head\/?$/.test(path.join("/"))) return void res.writeHead(200, { ...HEADERS, "content-type": TYPES[".html"] }).end(pageOf());
		let file: string;
		try {
			file = decodeURIComponent(path.join("/")) || "index.html";
		} catch {
			return void fail(404);
		}
		if (file === "index.html") return void res.writeHead(200, { ...HEADERS, "content-type": TYPES[".html"] }).end(pageOf());
		// A remote page installs with the fixed entry as its start URL: the token in its own address changes with every listener, and an installed app cannot follow it.
		if (file === "manifest.webmanifest" && who.remote && remoteManifest) return void res.writeHead(200, { ...HEADERS, "content-type": TYPES[".webmanifest"] }).end(remoteManifest);
		const hit = asset(file, req.headers["accept-encoding"]);
		if (!hit) return void fail(404);
		res.writeHead(hit.body ? 200 : 406, { ...HEADERS, ...hit.headers, "content-type": TYPES[extname(file)] ?? "application/octet-stream" }).end(hit.body);
	};
	const lanHandler = handler("lan", () => server) as LanHandler;
	routes = { local: handler("local", () => server), remote: handler("remote", () => remoteServer) };
	// A box's snapshot, a state change or a session's end moves the net the pages read, though Herdr has not: the last reading is merged again, without reading Herdr.
	const unhost = host?.onChange(() => {
		if (!local) return;
		readings.publish(host.merge(local));
	});
	hub?.start(() => void (clients.size && tick())); // a relayed dialog shows at once, not at the next poll
	// Keep reading while a phone sleeps: a gap over activity.ts GAP_MS would lose the events for the next page.
	const idle = setInterval(() => clients.size || void tick(), idleMs).unref();
	function halt() {
		return new Promise<void>((done) => {
			stopped = true;
			pulse();
			hub?.stop();
			unhost?.();
			host?.stop();
			operate.stop();
			mirrors.stop();
			clearInterval(idle);
			clients.forEach((_, c) => (wire.close(c), c.end()));
			let open = 2;
			for (const srv of [server, remoteServer]) {
				srv.close(() => --open || done());
				srv.closeAllConnections();
			}
		});
	}
	return {
		operate: operate.api, url: `http://127.0.0.1:${bound}/${token}/`, port: bound, remotePort: boundRemote, token, csrf, kept, access, lan: lanHandler, stop: halt,
		view: () => view,
		pages: () => [...clients.keys()].filter((c) => !remotes.has(c)).length,
		setView(next) {
			if (next === view) return false;
			view = next;
			push(JSON.stringify(next), "view");
			return true;
		},
	};
}
