import type { KeptOpen } from "../train/takeback.ts";
import type { TrainDeployment } from "../train/targets.ts";
import type { BookStore } from "./carstore.ts";

export const refusal = (text: string) => new Error(text);

/** What the server knows of a session from the broker and Herdr: the pane token role, the train token, the pane and its folder, and the pids of the pane's foreground processes (pi is one). */
export interface Look { id: string; name: string; role?: string; train?: { project: string; code: string }; pane: string; workspace?: string; cwd?: string; foreground: number[] }
/** What Herdr's pane list says of one pane: its `sb_role` token and the train its `sb_train` token names. */
export interface PaneFacts { role?: string; train?: { project: string; code: string } }

export interface BookDeps {
	/** The state folder: the trainboard (the display journal) lives under it. */
	stateDir: string;
	/** The server's own folder: the mirror each `landed` check fetches into is made under it and removed after the check. */
	dir: string;
	/** The user's known_hosts as the server read it when it started: each check writes it for ssh to use (RR2-F002). Absent, ssh knows no host and an ssh remote cannot be checked. */
	knownHosts?: string;
	now(): number;
	/** When this server started, as the refusal of a forward it does not hold tells it (todo #154); the moment the book was made when absent. */
	startedAt?: number;
	look(session: string): Promise<Look | undefined>;
	/** The pane as Herdr lists it now; undefined when Herdr lists no such pane, and a rejection when the list cannot be read. */
	paneOf(pane: string): Promise<PaneFacts | undefined>;
	/** The checkout folder of the Herdr workspace a session runs in (where the open reads a project's remote); left out, or undefined, the session's own folder is used. */
	checkoutOf?(look: Look): Promise<string | undefined>;
	/** The start time of a process, in the form `register` is given; undefined when it cannot be told. The server reads it without blocking (S5): a promise. */
	startOf(pid: number): string | undefined | Promise<string | undefined>;
	/** The birth of a process (procs/birth.ts), as `register` is given it; undefined off Linux. */
	birthOf?(pid: number): string | undefined;
	/** Windows: when the start-time cache is cold, wait for the read already in flight before refusing a registered pi. */
	pendingStart?(pid: number): Promise<string | undefined>;
	/** git in a folder, with the folder's own configuration kept out of it (carops.ts `runGit`), and `env` added to the environment the server scrubbed; rejects when git exits non-zero. */
	git(cwd: string, args: string[], env?: Record<string, string>, deadline?: number): Promise<string>;
	/** `ssh` with these arguments, for `ssh -G` alone: what the user's ssh configuration says of a host (sshroute.ts). Absent, no alias or key of it is known to a check. */
	ssh?(args: string[]): Promise<string>;
	exists(path: string): boolean;
	acceptance(slip: import("../train/cars.ts").SlipFacts, cwd: string, checkout: string, git: BookDeps["git"]): Promise<string[]>;
	log?(event: string, facts: Record<string, string | number | boolean>): void;
	/** 32 random bytes in hex (tests give a fixed one). */
	secret?(): string;
	/** A train's open as the towers' opener ledgers keep it (towerstore.ts `trainOpenOf`): its session, pane, integrator, and what it went on; undefined when no ledger keeps it. */
	openOf?(project: string, code: string): KeptOpen["opened"];
	/** The panes Herdr lists now that carry a train's `sb_train` token; a rejection when the list cannot be read. */
	trainPanes?(project: string, code: string): Promise<string[]>;
	/** Adds a car that joined the train after its open (carjoin.ts) to that open's row in the towers' opener ledgers, which a take-back after a restart notes the train from; a row that keeps no manifest is left alone. */
	joinOpen?(project: string, code: string, head: string, deployment?: TrainDeployment): void;
	/** Keeps a train live while one of its cars is set, and brings it back first when it is in the archive of finished trains (trainarchive.ts `keep`); what it returns ends the use. Throws when an archived train cannot be put back whole. */
	keepTrain?(project: string, code: string): () => void;
	/** One message from the server to a train's session (boardpanel.ts `tellVia`): how it was taken, false when it was not. A car that joined the train is told this way (carjoin.ts). */
	tellTrain?(session: string, text: string): Promise<string | false>;
	/** The last session in the handover chain of a session, itself when none (peertargets.ts `successorOf`), and the project's one live integrator: together they move a receipt on when its integrator handed over. Left out, only a restart does. */
	successor?(id: string, path?: string[]): Promise<string>;
	integrator?(project: string): Promise<string | undefined>;
	/** Called when a state was added or a slip came in: the sender looks at once. */
	onChange?(): void;
	/** The saved copy of the book (carstore.ts): read when the book is made, written after each change. Left out, the book keeps everything in memory only. */
	store?: BookStore;
}

/** Where the user's ssh configuration sent a remote when it was read (sshroute.ts): what a check's own ssh, which reads no configuration, is told. `port` and `user` are absent when the URL gives them. */
export interface SshRoute { hostName: string; port?: string; user?: string; hostKeyAlias?: string; identityFiles: string[]; identityAgent?: string }
/** The route of each ssh remote of an open, by its URL. */
export type SshRoutes = Record<string, SshRoute>;

/**
 * A train the tower opened: what the server read from the manifest it was handed (the base and the heads of the cars) and from the tower's checkout (the remote), both before the train's process existed, and the open's own result.
 * `url` is absent for a train the server only learns of from a repeated open after a restart: the checkout may have been changed by the train since.
 */
export interface TrainRecord { deployment?: TrainDeployment; project: string; code: string; session: string; pane: string; integrator: string; /** The app the manifest's header named (`app:`), when it named one. */ app?: string; base?: string; /** The cars of the manifest, then any that joined before the first assemble (carjoin.ts). */ heads: string[]; url?: string; /** The remote of each app that is a repository of its own (`appRemotesOf`), read with `url`; absent when `url` would be. */ appUrls?: Record<string, string | null>; /** The names the checkout's apps.json listed at that open (R0802D-F001). */ apps?: string[]; /** Where ssh was told to go for these remotes at that open. */ routes?: SshRoutes; at: string; /** When a retry before assembly gave the train its present session. */ reopened?: string }
