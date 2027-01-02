import { join } from "node:path";
import { where } from "./where.ts";
import { boardCommand } from "./boardcmd.ts"; import { awayCommand, awayText } from "./parkboard.ts";
import { waitingForBoss } from './parkboss.ts';
import { changePark } from './roles.ts';
import { line } from './safetext.ts';
import { bookText } from "./server/logbook.ts";
import { runHeadCommand, parseHeadArgs } from "./headcmd.ts";
import { focusTower } from "./towerview.ts";
import { herdrOperations, type TabFocus } from "./terminal/herdr.ts";
import { tabs, workspaces } from "./herdr.ts";
import { bossCore, coreArguments } from "./bosscore.ts";
import { hereOnlyOpts } from "./intercept.ts";
import { localeCommand, localeOf } from "./locale.ts";
import { runMemoryCommand } from "./memorycmd.ts";
import { runRuleCommand } from "./rules/cmd.ts";
import { runShipCommand, shipCall } from "./shiptool.ts";
import { runWaitCommand, waitUi } from "./waitcmd.ts";
import { headAlias, parseTowerArgs, parseTowerLine, runTowerCommand, sayToTower, type TowerCmdDeps, towerUsage } from "./towercmd.ts";
import { towerRunsEnabled } from "./server/towerruns.ts";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { createHost } from "./host.ts";
import type { Membership } from "./membership.ts";
import type { Reach } from "./reach.ts";
import type { ServerLook } from "./server-look.ts";
import type { Kit } from "./state.ts";
import type { createBossPaths } from "./bosspaths.ts";
import { parseAnswer } from "./bossanswer.ts";
import { runWrapCommand, WRAP_ARGUMENTS, type WrapCommand } from "./pool/wrapcmd.ts";
import { LINK_ARGUMENTS } from "./bosslink.ts"; import { VIEW_ARGUMENTS } from "./bossviews.ts"; import { HOLD_ARGUMENTS } from "./bosshold.ts";
import { parseSend, parseStop } from "./bosssend.ts";
import { createBossAuto } from "./bossauto.ts";
import { asBoss } from "./autoscope.ts";
import { runRolesCheck } from "./rolescheck.ts";
import { renderDoctor } from "./doctor.ts";
import type { Doctor } from "./doctorlive.ts"; import type { CarRows } from "./carrows.ts";
import type { AskRows } from "./askrows.ts";
import { bossOwner } from "./boardowner.ts";
import { bossPool } from "./pool/boss.ts"; import { attendedOf, bossHooks, HOOKS_ARGUMENTS } from "./hookgrants.ts"; import { PARK_ARGUMENTS, runPark } from "./bosspark.ts"; import { PAUSE_ARGUMENTS, runPause } from "./bosspause.ts"; import { ASKED_IN_WAIT } from "./waitparking.ts";
import { RELOAD_ARGUMENTS, runBossReload } from "./bossreload.ts"; import type { Parking } from "./park.ts";
/** What Tab completes after /boss; a bare /boss (take over as the main agent) has nothing to complete. */
const BOSS_ARGUMENTS = Object.entries({ status: "Show the coordinators", releaser: "Become this project's release main", remote: "Show what runs on your unattended machines and what you sent there (view only): remote [machine]", auto: "Show auto mode (the boss is away: nothing may wait for them)", "auto alert": "Collect tonight's plans and questions here; add your instructions after alert", "auto ask": "Answer open cards together in this terminal", "auto on": "Ask to start auto mode; you confirm in this terminal", "auto confirm": "Confirm a request the head tower staged", "auto off": "End auto mode and see what was parked", asks: "Show the questions waiting on you: the asker, where, how long, and the todo each blocks (this computer)", board: "Show the work board: each main's line, its done count and age, and the lines left behind (this computer only)", "board away": "List the paused work, what waits for you first: board away [project | closed]", "board show": "Look into a paused conversation without opening it: board show <name or id>", "board wake": "The same as resume: board wake <name or id> [-- what to do there]", "board log": "Show the logbook: the milestones and heads-ups sb recorded for the towers in the last day, and which ones woke a tower", pool: "Show this project's work pool (pool list --project DIR: another's)", "pool post": "Post work to a project's pool as the boss: pool post <subject> [--points N] [--every 1d] [--project DIR]", "pool drop": "Drop a pool item: pool drop <item>", "pool promote": "Request a ticket for a pool item: pool promote <item>", cars: "Show where this session's cars are: each under its todo, sent, waiting, on its train's stage, or ended in the last 30 minutes", owner: "Show local owners and trusted peers' replies for one ticket: owner <id>", close: "Quit this session and close its pane", "close all": "Quit this base's tower, mains, and chatters and close it", tower: "Open and focus the workspace tower (tower <prompt> writes to it as the boss, with no focus change)", "tower -w": "Act on another workspace's tower: tower -w <workspace id | label | head> [--answers W3] <message | status | retry | parked | deliver <id> | drop <id> | leave | new>", "tower --answers": "Write to the tower and mark a wait for you answered once it took the message: tower --answers W3 <message>", "tower status": "Show the tower's service, boss conversation, notices, and parked events", "tower parked": "List the events parked after two crashes", "tower retry": "Wake the tower again after a crash loop", "tower leave": "Leave the boss conversation (it ends with a note)", "tower new": "Start over: the next boss conversation is a new session", head: "Open and focus the head tower (head <message> writes to it as the boss, with no focus change)", "head status": "Show the head tower's service and notices", "head retry": "Wake the head tower again after a crash loop", "head parked": "List the events parked after two crashes", "head deliver": "Deliver a parked event again: head deliver <id>", "head drop": "Drop a parked event: head drop <id>", "head --answers": "Write to the head tower and mark a wait for you answered once it took the message: head --answers W3 <message>", "head leave": "Leave the head tower's boss conversation (it ends with a note)", "head new": "Start over: the head tower's next conversation is a new chapter", "head close": "Close the head tower (its conversation and memory are kept)", send: "Write to a session as the boss: send <name|key|#todo> [--after] <text> (#63 or a todo uid: that todo's owner; --after queues it for when the session is idle; quote a name with spaces)", stop: "Press Esc in a session after you confirm, as the page's Stop does: stop <name|key>", answer: "List the dialogs other sessions wait on, or answer one after you confirm: answer <name|key> <choice number | text> | --cancel (never a secret)", gui: "Open the net in the browser", "gui stop": "Close the browser GUI", "gui rotate": "Give the GUI a new address and unpair every phone", "gui remote": "Open the GUI to your phone over Tailscale", "gui remote off": "Close the Tailscale entry", "gui lan": "Open the GUI to your phone on the same Wi-Fi", "gui lan off": "Close the Wi-Fi entry", "gui lan reset": "Make a new Wi-Fi certificate (renew, or unpair every Wi-Fi device)", "gui view": "Show the GUI's default view", ...VIEW_ARGUMENTS, "gui devices": "List the paired phones (id, label, when paired and last seen, Tailscale or Wi-Fi)", "gui unpair all": "Unpair every phone (the address does not change; asks first)", server: "Show the sb server, and start it when it is down", "server stop": "Stop the sb server on purpose", "server restart": "Restart the sb server", "server logs": "Show the last lines of the sb server log (server logs 50: at most 200)", wait: "Pick an open wait card from a list and press it: done, an option, skip, reply, or start entering a secret (wait -w <workspace id | label | head> lists one tower's)", memory: "Show the tower's memory (standing instructions, decisions, waits) and what the tower proposes", "memory confirm": "Confirm a proposal of the tower: memory confirm P1", "memory reject": "Reject a proposal of the tower: memory reject P1", "memory add standing": "Keep a standing instruction in your words", "memory add decision": "Keep a decision in your words", rule: "Show your rules and preferences in force", "rule lift": "End a rule in every session: rule lift R1", "rule undo": "Take back a rule you never stated: rule undo R1", ship: "Show this repository's ship list: what waits, is joined, came back", "ship on": "Let sb join and merge what this repository's agents ship", "ship off": "Take this repository off ship", "ship hold lane": "Pause merging: ship hold lane [until 14:00|2h]", "ship go lane": "Let merging go on", dismiss: "Hide every finished subagent (dismiss <name> hides one)", "dismiss all": "Hide every finished subagent", "open base": "Open a new base with one chatter: open base <dir> [label]", "open chatter": "Add a chatter beside this session, or in a tab of its own in <dir>: open chatter [dir]", "open main": "Open a main in a new tab of this base: open main <dir> [prompt]", link: "Show this device's teams and the join requests waiting", "link status": "Show this device's teams and the join requests waiting", "link decide": "Approve or refuse a join request: link decide <id> approve|refuse", doctor: "Check this session's tools and loads: what an expected tool's absence means (not loaded, inactive, stale) and what to do", "doctor fix": "Make the expected tools that are registered but inactive active again (the doctor's H2)", "roles-check": "Check each role's tools: names against this session's tools (roles-check [folder]; default: sb's own roles/)", locale: "Show sb's language and where it comes from", "locale zh-TW": "Set sb's language to Traditional Chinese (config.json locale)", "locale en": "Set sb's language to English (config.json locale)", "locale auto": "Take sb's language from the environment again (LC_ALL, LC_MESSAGES, LANG)", ...PAUSE_ARGUMENTS, ...PARK_ARGUMENTS, ...RELOAD_ARGUMENTS }).map(([value, description]) => ({ value, label: value, description }));
export function registerBoss(kit: Kit, { collect, mainDuty, leaveFactory, runMode, host, membership, reach, closeSelf, server, paths, doctor, cars, asks, parking, wrap, terminal }: { collect?: import("./autocollect.ts").AutoCollect; mainDuty?: import("./mainduty.ts").MainDuty; leaveFactory?: (why: string) => Promise<string>; terminal?: TabFocus; wrap?: WrapCommand; /** `/boss park` and `/boss unpark` (park.ts). */ parking?: Parking; cars?: Pick<CarRows, "text">; /** The open questions to the boss (askrows.ts): `/boss asks`. */ asks?: Pick<AskRows, "text">; runMode?: { active(): boolean; /** `/boss wait` in a tower run's own pane: the one command a run takes (runmode.ts). */ waits?(args: string, ctx: ExtensionContext): Promise<void> }; host: ReturnType<typeof createHost>; membership: Membership; reach: Reach; closeSelf(keepPane: boolean): string | undefined; server?: ServerLook; paths: ReturnType<typeof createBossPaths>; doctor?: Doctor }) {
	const { pi, cfg, s, guiDir, tell } = kit;
	const auto = createBossAuto(kit, server, collect), focus = async (tab: string) => void (await (terminal ?? herdrOperations(cfg)).focusTab(tab));
	// A boss event sent from here records who sent it (auto mode lists the requester of what it acted on; §2).
	const sender = () => ({ session: kit.me?.(), pane: where(cfg.env ?? {}).sbPane, pid: process.pid });
	// D15: `/boss tower <prompt>` ensures the tower as a bare `/boss tower` does, then posts the prompt as a `boss` event, the way the GUI's composer does. Nothing is typed anywhere and focus stays.
	const handToTower = async (prompt: string, answers?: string) => {
		if (!server || !towerRunsEnabled(guiDir)) return tell("/boss tower <prompt> needs the tower runs (towerRuns.enabled in the state directory's config.json): the tower is a resident session now, so open it with /boss tower and write to it there.", "warning");
		if (prompt.length > 16_384) return tell("The prompt is longer than 16,384 characters; hand the tower a shorter one and name a file for the rest.", "error");
		await membership.joinNet();
		const tower = await reach.openTower(undefined, true, true);
		const answer = await server.ask({ cmd: "tower-event", workspace: tower.target.workspace_id, text: prompt, present: true, ...sender(), ...(answers ? { answers } : {}) }, { start: "boss" });
		if (!answer.ok) return tell(`The tower did not take the prompt: ${String(answer.error ?? "no answer")}`, "error");
		tell(`Handed to the tower${tower.opened ? " (it was opened for this)" : ""}: it reads the prompt as the boss's instruction in the boss conversation, which stays open while you write (/boss tower leave ends it).${answers ? (answer.answered === answers ? ` ${answers} is marked answered.` : ` ${answers} was not marked answered: the memory no longer has it as a wait for you.`) : ""}`);
	};
	// `/boss memory`: the boss's own interface to the tower's memory (memorycmd.ts); the GUI's panel is the same server op. It is the boss's typed input only: a tower run takes no /boss command.
	const memoryAsk = async (workspace: string, json: Record<string, unknown>) => {
		if (!server) throw new Error("The sb server is not available in this session.");
		const r = await server.ask({ cmd: "tower-memory", workspace, json }, { start: "never" });
		return { ok: r.ok, ...(typeof r.error === "string" ? { error: r.error } : {}), ...(typeof r.status === "number" ? { status: r.status } : {}), ...(typeof r.body === "object" && r.body !== null ? { body: Object.fromEntries(Object.entries(r.body)) } : {}) };
	};
	const memory = (args: string, interactive: boolean) => server
		? runMemoryCommand(args, { lang: localeOf(cfg.env, guiDir), interactive, own: s.at?.workspaceId, workspaces: () => workspaces(cfg.run), tell, ask: memoryAsk })
		: Promise.resolve(tell("The sb server is not available in this session.", "warning"));
	// `/boss wait` (waitcmd.ts): the picker of the same presses, over the cards `boss-waits` lists. Its dialogs are terminal-only, under the boss mark and the here mark; an event it sends names this pane as its sender.
	const waitCommand = (args: string, ctx: ExtensionContext) => server
		? runWaitCommand(args, {
			parked: only => waitingForBoss(guiDir).filter(r => !only || r.workspace === only).map(r => ({
				text: line([r.park.name, r.park.boss!.card, r.park.boss!.need].filter(Boolean).join(' · ')),
				wake: () => changePark(guiDir, r.file, r.ended.at, p => p.wake ? p : { ...p, wake: ASKED_IN_WAIT }),
			})),
			lang: localeOf(cfg.env, guiDir), interactive: ctx.hasUI, own: s.at?.workspaceId, tell, memory: memoryAsk, workspaces: () => workspaces(cfg.run), ui: waitUi(pi, ctx), here: host.here, now: cfg.now,
			ask: async (request) => server.ask(request.cmd === "tower-event" || request.cmd === "head-event" ? { ...request, ...sender() } : request, { start: "never" }),
			tabs: (workspace) => tabs(cfg.run, workspace), focus,
		})
		: Promise.resolve(tell("The sb server is not available in this session.", "warning"));
	// `/boss tower status | retry | parked | deliver <id> | drop <id> | leave | new` (towercmd.ts): the pi twins of the tower card's and composer's buttons, one control command each.
	// `-w <workspace | head>` names another tower (G4): the confirm names it, and the server keeps every check.
	const towerDeps = (server: ServerLook, interactive: boolean): TowerCmdDeps => ({
		lang: localeOf(cfg.env, guiDir), interactive, own: s.at?.workspaceId, tell, ask: async (request) => ({ ...(await server.ask(request, { start: "never" })) }),
		workspaces: () => workspaces(cfg.run), confirm: async (title, body) => (await s.ui?.confirm(title, body)) === true,
	});
	const towerCommand = (parsed: NonNullable<ReturnType<typeof parseTowerArgs>>, interactive: boolean, at?: string) => server
		? runTowerCommand(parsed, towerDeps(server, interactive), at)
		: Promise.resolve(tell("The sb server is not available in this session.", "warning"));
	// `/boss tower -w <workspace> <message>`: the boss's words to another tower, with no opening and no focus change.
	const sayAt = async (text: string, at: string, answers: string | undefined, interactive: boolean) => {
		if (!server || !towerRunsEnabled(guiDir)) return tell("/boss tower -w <workspace> <message> needs the tower runs (towerRuns.enabled in the state directory's config.json).", "warning");
		if (text.length > 16_384) return tell("The message is longer than 16,384 characters; hand the tower a shorter one and name a file for the rest.", "error");
		return sayToTower(text, at, answers, towerDeps(server, interactive));
	};
	// `/boss head [status | leave | new | close | <message>]` (headcmd.ts): the pi twins of the head page's composer and buttons, one control command each; a bare one makes the head workspace and focuses its tab.
	const headCommand = (args: string, interactive: boolean) => server
		? runHeadCommand(parseHeadArgs(args), { lang: localeOf(cfg.env, guiDir), interactive, tell, ask: async (request, start) => ({ ...(await server.ask(request.cmd === "head-event" ? { ...request, ...sender() } : request, { start })) }), focus })
		: Promise.resolve(tell("The sb server is not available in this session.", "warning"));
	pi.registerCommand("boss", {
		description: "Take over as this tab's main agent (every session already joins as a chatter). /boss status shows the coordinators; /boss auto alert [words] collects plans and questions here; /boss auto ask opens the decision sheet; /boss auto on [words] asks to start auto mode, /boss auto confirm confirms a request, /boss auto off ends it; /boss asks shows the questions waiting on you; /boss board shows the work board (every main's line, its done count and age, the stale and the ended ones; this computer only), and /boss board log the logbook (the milestones and heads-ups sb recorded for the towers in the last day, and which ones woke a tower); /boss pool [list | post <subject> [--points N] [--every 1d] [--project DIR] | drop <item> | promote <item>] lists, posts, drops or requests a ticket for pool work as the boss; /boss hooks [grant <repo|.> <hours> <reason> | revoke <id>] lists or sets the grants that let agents skip git hooks on an unattended box; /boss cars shows where this session's cars are (under their todos, sent, waiting, on their train's stage, ended in the last 30 minutes); /boss owner <id> shows local owners and mutually dispatch-trusted peers' replies for one ticket; /boss tower focuses the workspace tower (a main opens it when there is none); /boss tower <prompt> hands the prompt to the tower as the boss, starting or continuing the boss conversation, with no change of focus (/boss tower status, retry, parked, deliver <id>, drop <id>, leave, new; /boss tower -w <workspace id | label | head> acts on, or writes to, another workspace's tower or the head tower after you confirm; /boss tower --answers W<n> <message> marks a wait for you answered once the tower took the message); /boss head [status | retry | parked | deliver <id> | drop <id> | leave | new | close | [--answers W<n>] <message>] is the head tower's own; /boss send <name|key|#todo> [--after] <text> writes to another session as the boss (#63 or a todo uid: that todo's owner) and /boss stop <name|key> presses its Esc, after you confirm (quote a name with spaces); /boss answer lists the dialogs other sessions wait on and /boss answer <name|key> [<choice number | text> | --cancel] answers one as the page does, after you confirm (never a secret: that is entered in its terminal); /boss close quits this session and closes its pane (/boss close all: this whole base, its tower, mains, and chatters); /boss gui opens the net in the browser (/boss gui stop closes it; /boss gui remote opens it to your phone over Tailscale, /boss gui remote off closes that; /boss gui lan opens it to your phone on the same Wi-Fi with a certificate this computer makes, /boss gui lan off closes that, /boss gui lan reset makes a new certificate; /boss gui view <auto|standard|geek|raven> sets the view a device gets when it follows the server, and /boss gui view alone shows it; Zen is a mode entered from the page's header); /boss close <name|key> quits another unit, squad, or base after you confirm (/boss close all <workspace>: that whole base); /boss dismiss [all|<name>] hides finished subagents; /boss park parks this main's running subagents to relieve the machine's load (recorded, then cancelled; their worktrees and commits stay) and /boss unpark resumes them, each told its monitors and loops are gone (/boss park all, /boss unpark all: every main on this computer); /boss reload [--except ID,…] [--stale] [--include-armed] [<name|id>…] reloads idle local sessions, this session last; name trains, integrators and acceptance mains explicitly (/boss reload status, /boss reload cancel <pass>); /boss gui devices lists the paired phones and /boss gui unpair <id|all> unpairs them; /boss server logs [n] shows the server log; /boss server shows the sb server and starts it when it is down (/boss server stop, /boss server restart [reason]); /boss wait lists the wait cards that wait for you (every tower's and the head's, or one with -w) and presses one: done, an option, skip, reply, or the start of a secret; /boss locale [zh-TW | en | auto] shows or sets sb's language (the server, the tower prompt, tower runs, and these commands; config.json `locale`, else the environment); /boss roles-check [folder] checks each role's tools: names against this session's tools (sb's own roles/ by default); /boss memory shows the tower's memory and what it proposes, and confirms or rejects a proposal (/boss memory confirm P1, reject P1), adds, edits, or deletes a standing instruction or decision, and resolves a wait (the GUI mirrors it); /boss rule shows the rules and preferences you stated, and rule lift R1 ends one in every session, rule undo R1 takes back one you never stated.",
		// pi passes the whole argument text and replaces it with the chosen value, so each value is a full argument line.
		getArgumentCompletions: (prefix) => {
			const items = [...BOSS_ARGUMENTS, ...coreArguments(localeOf(cfg.env, guiDir)), ...LINK_ARGUMENTS, ...HOLD_ARGUMENTS, ...HOOKS_ARGUMENTS, ...WRAP_ARGUMENTS].filter((item) => item.value.startsWith(prefix.trimStart()));
			return items.length ? items : null;
		},
		// Under the boss's own mark (autoscope.ts): auto mode answers a dialog opened inside a running tool call as Escape, but never one of these commands' confirms, mid-turn too.
		handler: (args, ctx) => asBoss(async () => {
			s.ui = ctx.ui;
			const done = wrap?.commandStarted();
			try {
				if (s.fence && !/^stop(?:\s|$)/.test(args.trim())) return tell(s.fence.reason, 'error');
				// The one command a run takes is `/boss wait` in its own pane (runmode.ts): the boss's keyboard presses a card there, with the run's token never attached.
				if (runMode?.active()) return /^wait(?:\s|$)/.test(args.trim()) && runMode.waits ? await runMode.waits(args.trim().slice(4), ctx) : tell("A tower run takes no /boss command: it is the server's, and it ends with tower_done.", "warning");
				const line = args.trim(), unpair = /^gui\s+unpair\s+(\S+)$/.exec(line), logs = /^server\s+logs(?:\s+(\S+))?$/.exec(line), sub = /^close\s+all\s+(.+)$/.exec(line), other = /^close\s+(.+)$/.exec(line), dismiss = /^dismiss(?:\s+(.+))?$/.exec(line), open = /^open(?:\s+([\s\S]*))?$/.exec(line), link = /^link(?:\s+([\s\S]*))?$/.exec(line);
				const send = /^send(?=\s|$)([\s\S]*)$/.exec(line), stop = /^stop(?=\s|$)([\s\S]*)$/.exec(line), answer = /^answer(?=\s|$)([\s\S]*)$/.exec(line);
				if (/^core(?:\s|$)/.test(line)) return await bossCore(kit, line.slice(4), async (title, body) => ctx.hasUI && host.here(() => ctx.ui.confirm(title, body, hereOnlyOpts())), server);
				if (wrap && /^wrap(?:\s|$)/.test(line)) { done?.(); return await runWrapCommand(kit, ctx, line, wrap, host.here); }
				const remote = /^remote(?:\s+(.*))?$/.exec(line);
				if (remote) return await paths.remote(remote[1] ?? "");
				if (send) return await ((words) => (words ? paths.send(words.query, words.after, words.text) : paths.send("", false, "")))(parseSend(send[1]));
				if (stop) return await paths.stop(parseStop(stop[1]) ?? "");
				if (answer) return await ((a) => paths.answer(a.query, a.cancel, a.text))(parseAnswer(answer[1]));
				if (await runPark(line, { parking, ...(server ? { server } : {}), session: ctx.sessionManager, tell }) || await runBossReload(line, { ...(server ? { server } : {}), lang: localeOf(cfg.env, guiDir), me: kit.me, tell })) return;
				// `/boss doctor [fix]` (doctorlive.ts): the report, and H2's fix.
				if (doctor && line === "doctor") return ((r) => tell(renderDoctor(r), r.verdict === "healthy" ? "info" : "warning"))(doctor.report(ctx));
				if (doctor && line === "doctor fix") return ((added) => tell(added.length ? `Active again: ${added.join(", ")}.` : "Nothing to fix: no expected tool is registered and inactive.", "info"))(doctor.fix());
				const roles = /^roles-check(?:\s+([\s\S]*))?$/.exec(line);
				if (roles) return ((r) => tell(r.text, r.ok ? "info" : "error"))(runRolesCheck(roles[1] ?? "", { tools: () => pi.getAllTools().map((t) => t.name) }));
				const locale = /^locale(?:\s+([\s\S]*))?$/.exec(line);
				if (locale) return ((r) => tell(r.text, r.warn ? "warning" : "info"))(localeCommand(locale[1] ?? "", cfg.env, guiDir));
				const autoLine = /^auto(?:\s+([\s\S]*))?$/.exec(line);
				if (autoLine) return await auto(autoLine[1] ?? "", ctx);
				if (line === "releaser") {
					if (!mainDuty?.integrationOn()) return tell("Integration is off on this computer: no releaser", "warning");
					const main = await membership.promote(false);
					if (!main.promoted) return tell(main.text, "warning");
					const exit = s.lead && await leaveFactory?.("/boss releaser");
					mainDuty.change("releaser", "/boss releaser");
					return tell(`This tab's main is now the project releaser.${exit ? ` ${exit}` : ""}`);
				}
				if (line === "asks") return tell(asks ? await asks.text() : "The open questions are kept by the sb server, which this session has none of.");
				if (line === "board" || line === "board log") return tell(line === "board" ? boardCommand({ dir: join(guiDir, "board"), now: cfg.now(), net: await reach.read() }) : bookText(guiDir, cfg.now()));
				// The request is already durable; the minute sweep remains the fallback during a server restart.
				const sweep = () => void server?.ask({ cmd: 'sweep-parked' }, { start: 'never' }).catch(() => {});
				const paused = /^(?:pause|resume)(?:\s|$)/.test(line) ? await runPause(line, { dir: guiDir, lang: localeOf(cfg.env, guiDir), now: cfg.now(), me: kit.me(), open: async () => (await reach.read()).sessions, sweep }) : undefined;
				if (paused !== undefined) return tell(paused);
				const put = /^board (away|show|wake)(?:\s+(.*))?$/s.exec(line);
				if (put && (put[1] === "away" || put[2])) return tell(put[1] === "away" ? awayText(guiDir, cfg.now(), new Set((await reach.read()).sessions.map((x) => x.id)), put[2]) : awayCommand(guiDir, put[1] as "show" | "wake", put[2]!, cfg.now(), sweep));
				if (/^pool(?:\s|$)/.test(line)) return tell(bossPool(line.slice(4), guiDir, ctx.cwd ?? process.cwd(), cfg.now())); // the work pool as the boss (pool/boss.ts)
				if (/^hooks(?:\s|$)/.test(line)) return tell(bossHooks(line.slice(5), { stateDir: cfg.stateDir ?? guiDir, cwd: ctx.cwd ?? process.cwd(), now: cfg.now(), attended: attendedOf(kit)() })); // hook grants on an unattended box (hookgrants.ts)
				if (/^rule(?:\s|$)/.test(line)) return await runRuleCommand(line.slice(4), { stateDir: guiDir, lang: localeOf(cfg.env, guiDir), now: cfg.now, interactive: ctx.hasUI, session: kit.me(), name: pi.getSessionName() || s.ownName, ask: cfg.ask ?? server?.ask, tell });
				if (/^ship(?:\s|$)/.test(line)) return await runShipCommand(line.slice(4), { call: shipCall(cfg.env, cfg.stateDir ?? guiDir, cfg.ask), stateDir: guiDir, env: cfg.env, cwd: ctx.cwd ?? process.cwd(), session: kit.me(), interactive: ctx.hasUI, tell }); // the ship list (src/ship/)
				if (line === "cars") return tell(cars ? await cars.text() : "The car rows are not available in this session.");
				if (/^owner(?:\s|$)/.test(line)) return tell(await bossOwner(line.slice(5), { ask: cfg.ask ?? server?.ask, stateDir: guiDir, now: cfg.now(), net: () => reach.read() })); // who owns a ticket now (boardowner.ts)
				if (/^gui\s+devices$/.test(line)) return await paths.devices();
				if (unpair) return await paths.unpair(unpair[1]!);
				if (logs) return await paths.logs(logs[1]);
				if (sub) return await paths.close(sub[1]!, true);
				if (other && other[1]!.trim() !== "all") return await paths.close(other[1]!);
				if (dismiss) return await paths.dismiss(dismiss[1]);
				if (open) return await paths.open(open[1], ctx.cwd ?? process.cwd());
				if (link) return await paths.link(link[1], ctx.cwd ?? process.cwd());
				if (/^gui( stop| rotate| remote( off)?| lan( off| reset)?| view( \S+)?)?$/.test(args.trim())) return await host.command(args.trim().slice(4));
				const sb = /^server(?:\s+(stop|restart)(?:\s+(.*))?)?$/.exec(args.trim());
				if (sb) return await (server ? server.command((sb[1] ?? "") as "" | "stop" | "restart", sb[2] ?? "", host.here) : tell("The sb server is not available in this session.", "warning"));
				const why = args.trim() === "close" ? (closeSelf(false) ?? "") : undefined;
				if (why !== undefined) return void (why && tell(why, "error"));
				if (args.trim() === "status") return tell(s.joined || s.isTower ? JSON.stringify(await reach.status(), null, 2) : "Not in the net: still joining, or this session cannot join.");
				if (args.trim() === "close all") return await paths.closeAll();
				const head = /^head(?:\s+([\s\S]*))?$/.exec(args.trim());
				if (head) return await headCommand(head[1] ?? "", ctx.hasUI);
				const wait = /^wait(?:\s+([\s\S]*))?$/.exec(args.trim());
				if (wait) return await waitCommand(wait[1] ?? "", ctx);
				const mem = /^memory(?:\s+([\s\S]*))?$/.exec(args.trim());
				if (mem) return await memory(mem[1] ?? "", ctx.hasUI);
				const words = /^tower\s+([\s\S]+)$/.exec(args.trim())?.[1];
				if (words !== undefined) {
					const line = parseTowerLine(words);
					if ("usage" in line) return tell(towerUsage(localeOf(cfg.env, guiDir)), "warning");
					// The head's own Herdr workspace, named by id or label, is the head tower, as on the page.
					const at = line.workspace && server ? await headAlias(line.workspace, { workspaces: () => workspaces(cfg.run) }) : line.workspace;
					const found = line.answers ? undefined : parseTowerArgs(line.rest);
					if (found) return await towerCommand(found, ctx.hasUI, at);
					if (at === "head") {
						// The head tower's words are `/boss head`'s: a message that is one of its command words alone is no message here.
						if (parseHeadArgs(line.rest).op !== "say") return tell("Write the message to the head tower with more words (or use /boss head): that one word is a command of its own.", "error");
						return await headCommand(`${line.answers ? `--answers ${line.answers} ` : ""}${line.rest}`, ctx.hasUI);
					}
					if (at) return await sayAt(line.rest, at, line.answers, ctx.hasUI);
					return await handToTower(line.rest, line.answers);
				}
				if (line && line !== "tower") return tell(`Unknown /boss command: ${line}`, "error");
				if (s.isTower) throw new Error("This session is the tower, not a main agent");
				if (args.trim() !== "tower") return tell((await membership.promote(true)).text);
				await focusTower(kit, membership.joinNet, reach, req => { if (!server) throw new Error("No tower server"); return server.ask(req, { start: "never" }); }, terminal);
			} catch (error) {
				tell((error as Error).message, "error");
			} finally { done?.(); }
		}),
	});
}
