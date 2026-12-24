import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { createGrid } from "./ansigrid.ts";
import { resolveExe } from "./exe.mjs";
import type { HerdrCall } from "./herdr.ts";

// Where the terminal mirror (mirror.ts) gets a pane's screen. One interface, two ways: Herdr's own live stream (`observe`), decoded into rows, and asking for the screen each time (`pane.read`).
// Another host of terminals is one more of these.

/** `changed`: there is something new to take; `resized`: the pane has another size now, and what is taken until it is opened again is cut to the old one; `broken`: this way does not work here, use the other. */
export type Heard = (what: "changed" | "resized" | "broken") => void;
export interface Screen { /** The rows as they are at this moment (undefined: nothing has come yet), which later changes do not touch. */ take(): string[] | undefined | Promise<string[]>; stop(): void }
export type OpenScreen = (pane: string, size: { rows: number; cols: number }, heard: Heard) => Screen;

export const polled = (call: HerdrCall): OpenScreen => (pane) => ({
	take: async () => String(((await call("pane.read", { pane_id: pane, source: "visible", format: "ansi", strip_ansi: false })) as { read: { text: string } }).read.text).split("\n"),
	stop() {},
});

// An observer notices that nobody reads it only when it writes the next frame, which a quiet pane may never bring. So a shell holds it: when the server closes the shell's input, or is gone (a crash too), it ends the observer.
const SH = "/bin/sh", HOLD = '"$@" </dev/null & p=$!; exec >&-; read -r _; kill $p 2>/dev/null';
export const observed = (socket: string, env = process.env): OpenScreen => (pane, { rows, cols }, heard) => {
	const grid = createGrid(rows, cols);
	let frames = 0, over = false, stop = () => {};
	const broken = () => over || ((over = true), stop(), heard("broken"));
	try {
		const args = ["terminal", "session", "observe", pane, "--cols", String(cols), "--rows", String(rows)];
		const child = spawn(SH, ["-c", HOLD, "sh", resolveExe(env.HERDR_BIN_PATH || "herdr"), ...args], { env: { ...env, HERDR_SOCKET_PATH: socket }, stdio: ["pipe", "pipe", "ignore"] });
		stop = () => (child.stdin.destroy(), child.stdout.destroy());
		for (const from of [child, child.stdin, child.stdout]) from.on("error", broken);
		createInterface({ input: child.stdout }).on("line", (text) => {
			if (over) return;
			let frame: { type?: string; width?: number; height?: number; full?: boolean; bytes?: string } = {};
			try { frame = JSON.parse(text); } catch { /* no frame */ }
			if (frame.type !== "terminal.frame" || frame.width !== cols || frame.height !== rows || !grid.write(Buffer.from(String(frame.bytes), "base64").toString("utf8"))) return broken();
			heard(frame.full && frames++ ? "resized" : (frames ||= 1, "changed")); // Herdr repaints everything at the start and when the pane's size changed
		}).on("close", broken);
	} catch { queueMicrotask(broken); }
	return { take: () => (frames ? grid.lines() : undefined), stop: () => void ((over = true), stop()) };
};
