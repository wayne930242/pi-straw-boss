import { basename } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { likeBuildName } from "./buildnames.ts";

// The refusal of a recursive delete by the guard (cc-safety-net) names `cli.mjs tidy` (server/tidy.ts), at the moment an agent needs it and nowhere else. A call another extension blocked raises no `tool_result`
// in pi, so the line goes onto the message of the result as it ends. Only a folder a build makes gets it: for any other the command would refuse too.

const quote = (path: string) => (/^[\w@%+=:,./-]+$/.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`);

/** Only a path from the root without a pattern or variable names the same folder in the next command. A `cd` before the `rm` is not in the refusal's words, so any other path is asked for. */
const named = (path: string) => (/^\/[^$`*?[\]{}\\]*$/.test(path) ? quote(path) : `<absolute path of ${quote(path)}>`);

/** The line for the guard's text, which has a `Segment:` only when the command has more in it; undefined when it is no such refusal. The guard prints the command without its quotes, so a path with a space comes apart here and `tidy` does not find it. */
export function tidyHint(text: string, cli: () => string): string | undefined {
	if (!/^BLOCKED by CC Safety Net\n/.test(text) || !/^Rule: rm\.recursive-force-/m.test(text)) return undefined;
	const [program, ...words] = (/^Segment: (.+)$/m.exec(text) ?? /^Command: (.+)$/m.exec(text))?.[1]?.split(/\s+/) ?? [], paths = words.filter((w) => !w.startsWith("-") && likeBuildName(basename(w)));
	return program === "rm" && paths.length ? `sb: a build folder of your own needs nobody's yes; this checks it first, which takes a minute or more, so give the call no short time limit; --look only tells: ${cli()} tidy ${paths.map(named).join(" ")}` : undefined;
}

export function registerTidyHint(pi: Pick<ExtensionAPI, "on">, cli: () => string): void {
	pi.on("message_end", ({ message }) => {
		if (message.role !== "toolResult" || message.toolName !== "bash" || !message.isError) return;
		const line = tidyHint(message.content.map((c) => (c.type === "text" ? c.text : "")).join("\n"), cli);
		return line ? { message: { ...message, content: [...message.content, { type: "text", text: line }] } } : undefined;
	});
}
