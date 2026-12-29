// Copied from pi-herdr-agents f1590cb (MIT, Copyright (c) 2026 Giuseppe Rodriguez); see NOTICE.md. sb: herdr is started by the path exe.mjs resolves.
import { spawn, execFileSync } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { join, posix, win32 } from "node:path";
import { Deadline } from "@weihung1017/maestro/core/deadline";
import { gitEnvironment } from "@weihung1017/maestro/core/git-environment";
import { where } from "../../where.ts";
import { resolveExe } from "../../exe.mjs";

/** The herdr program by its full path (`HERDR_BIN_PATH`, else PATH), as sb starts every program; a bare name is never started. */
const herdrBin = (args: string[]) => {
	const id = args.find((v, i) => (i === 2 || ["--pane", "--tab", "--target"].includes(args[i - 1]!)) && v.startsWith("core:"));
	if (id) throw new Error(`Herdr cannot address ${id}`);
	return resolveExe(process.env.HERDR_BIN_PATH || "herdr");
};

export const HERDR_RPC_TIMEOUT_MS = 10_000;
export const HERDR_PLACEMENT_TIMEOUT_MS = 30_000;
export const HERDR_WORKTREE_TIMEOUT_MS = 120_000;
export const HERDR_RECONCILE_TIMEOUT_MS = 6_000;
export const HERDR_COSMETIC_TIMEOUT_MS = 1_000;
export const HERDR_OUTPUT_BYTES = 1024 * 1024;

/**
 * Names a bare `herdr` resolves to. Without a shell, Windows resolves a bare
 * command only to `.exe` or `.com`, never to a script or an extensionless file.
 */
function herdrExecutableNames(platform: NodeJS.Platform): string[] {
	return platform === "win32" ? ["herdr.exe", "herdr.com"] : ["herdr"];
}

function pathValue(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
	if (platform !== "win32") return env.PATH ?? "";
	// Windows environment names are case-insensitive; `Path` is the usual spelling.
	const key = Object.keys(env).find((name) => name.toUpperCase() === "PATH");
	return (key && env[key]) || "";
}

/**
 * Windows PATH entries, split the way the loader reads them: `;` separates
 * entries except inside a double-quoted span, the quotes themselves are not
 * part of the directory, and empty entries are dropped. Only double quotes are
 * handled. A single quote is not treated as one, which is the safe side: it
 * can hide an entry, never invent one.
 */
function windowsPathEntries(value: string): string[] {
	const entries: string[] = [];
	let current = "";
	let quoted = false;
	for (const char of value) {
		if (char === '"') quoted = !quoted;
		else if (char === win32.delimiter && !quoted) {
			entries.push(current);
			current = "";
		} else current += char;
	}
	entries.push(current);
	return entries.filter(Boolean);
}

export function isHerdrAvailable(
	env: NodeJS.ProcessEnv = process.env,
	platform: NodeJS.Platform = process.platform,
): boolean {
	if (!where(env).herdrEnv) return false;
	const names = herdrExecutableNames(platform);
	const windows = platform === "win32";
	// An empty POSIX entry means the current directory and spawn honours it, so
	// only Windows drops empty entries (and reads the quotes it allows).
	const value = pathValue(env, platform);
	const directories = windows
		? windowsPathEntries(value)
		: value.split(posix.delimiter);
	return directories.some((directory) =>
		names.some((name) => {
			try {
				const path = join(directory, name);
				accessSync(path, constants.X_OK);
				return statSync(path).isFile();
			} catch {
				return false;
			}
		}),
	);
}

export function parseHerdrJson(value: string) {
	try {
		return JSON.parse(value);
	} catch {
		return null;
	}
}

/** Only synchronous screen diagnostics in integration harnesses use this. */
export function herdrExec(
	args: string[],
	timeout = HERDR_RPC_TIMEOUT_MS,
): string {
	Deadline.after(timeout);
	const bin = herdrBin(args);
	return execFileSync(bin, args, {
		stdio: "pipe",
		encoding: "utf8",
		timeout,
		maxBuffer: HERDR_OUTPUT_BYTES,
		killSignal: "SIGKILL",
	});
}

export class HerdrClientError extends Error {
	readonly kind: "not-spawned" | "timeout" | "overflow" | "exit";
	readonly stdout: string;
	readonly stderr: string;
	constructor(
		kind: HerdrClientError["kind"],
		message: string,
		stdout: string,
		stderr: string,
	) {
		super(message);
		this.name = "HerdrClientError";
		this.kind = kind;
		this.stdout = stdout;
		this.stderr = stderr;
	}
}

export async function herdrExecAsync(
	args: string[],
	timeout = HERDR_RPC_TIMEOUT_MS,
): Promise<string> {
	const deadline = Deadline.after(timeout);
	const remaining = deadline.remainingMs();
	let bin: string;
	try {
		bin = herdrBin(args);
	} catch (error) {
		throw new HerdrClientError("not-spawned", (error as Error).message, "", "");
	}
	return new Promise((resolve, reject) => {
		const child = spawn(bin, args, {
			stdio: ["ignore", "pipe", "pipe"],
			detached: process.platform !== "win32",
			env: args[0] === "worktree" ? gitEnvironment() : process.env,
		});
		let spawned = false,
			settled = false;
		const output: Buffer[] = [],
			errors: Buffer[] = [];
		let outputBytes = 0,
			errorBytes = 0;
		const stop = () => {
			try {
				if (process.platform !== "win32" && child.pid)
					process.kill(-child.pid, "SIGKILL");
				else child.kill("SIGKILL");
			} catch {
				/* already exited */
			}
			child.stdout.destroy();
			child.stderr.destroy();
			child.unref();
		};
		const fail = (kind: HerdrClientError["kind"], message: string) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			stop();
			reject(
				new HerdrClientError(
					kind,
					message,
					Buffer.concat(output).toString("utf8"),
					Buffer.concat(errors).toString("utf8"),
				),
			);
		};
		const timer = setTimeout(
			() =>
				fail(
					"timeout",
					`Herdr client timed out after ${timeout}ms; server cancellation is not established`,
				),
			remaining,
		);
		child.on("spawn", () => {
			spawned = true;
		});
		child.on("error", (error) =>
			fail(spawned ? "exit" : "not-spawned", error.message),
		);
		child.stdout.on("data", (chunk: Buffer) => {
			outputBytes += chunk.length;
			if (outputBytes > HERDR_OUTPUT_BYTES)
				fail("overflow", "Herdr stdout exceeded its output limit");
			else output.push(chunk);
		});
		child.stderr.on("data", (chunk: Buffer) => {
			errorBytes += chunk.length;
			if (errorBytes > HERDR_OUTPUT_BYTES)
				fail("overflow", "Herdr stderr exceeded its output limit");
			else errors.push(chunk);
		});
		child.on("close", (code, signal) => {
			if (settled) return;
			if (deadline.expired())
				return fail("timeout", "Herdr client answered after its deadline");
			if (code !== 0)
				return fail(
					"exit",
					`Herdr client exited ${code ?? signal}: ${Buffer.concat(errors).toString("utf8")}`,
				);
			settled = true;
			clearTimeout(timer);
			resolve(Buffer.concat(output).toString("utf8"));
		});
	});
}
