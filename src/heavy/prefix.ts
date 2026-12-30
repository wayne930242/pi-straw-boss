export const nameOf = (word: string) => word.replace(/^.*[\\/]/, "").replace(/\.(?:exe|cmd|bat)$/i, "");
const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;
/** Drop options before a wrapped program, consuming separate option values and the end-of-options marker. */
export function dropFlags(w: string[], valued: readonly string[] = []) {
	while (w[0]?.startsWith("-") && w[0] !== "-") {
		const flag = w.shift()!;
		if (flag === "--") break;
		if (valued.includes(flag)) w.shift();
	}
	return w;
}
export function core(segment: readonly string[]): string[] {
	const w = [...segment];
	for (;;) {
		while (w.length && (ASSIGN.test(w[0]!) || w[0] === "{" || w[0] === "}" || w[0] === "!")) w.shift();
		const head = nameOf(w[0] ?? "");
		if (head === "env") (w.shift(), dropFlags(w, ["-u", "--unset", "-C", "--chdir", "-S", "--split-string"]));
		else if (head === "command") {
			w.shift();
			while (w[0]?.startsWith("-")) { const flag = w.shift()!; if (flag === "--") break; if (/[vV]/.test(flag)) return []; } // name lookup
		}
		else if (head === "time" || head === "nohup" || head === "builtin") (w.shift(), dropFlags(w));
		else if (head === "exec") (w.shift(), dropFlags(w, ["-a"]));
		else if (head === "nice") (w.shift(), dropFlags(w, ["-n", "--adjustment"]));
		else if (head === "sudo") (w.shift(), dropFlags(w, ["-u", "--user", "-g", "--group", "-D", "--chdir", "-h", "--host", "-p", "--prompt", "-C", "--close-from", "-T", "--command-timeout"]));
		else if (head === "timeout" || head === "gtimeout") (w.shift(), dropFlags(w, ["-k", "--kill-after", "-s", "--signal"]), w.shift());
		else if (head === "xargs") (w.shift(), dropFlags(w, ["-I", "-n", "-P", "-L", "-s", "-a", "-d", "-E", "--arg-file", "--delimiter", "--max-args", "--max-procs", "--max-chars"]));
		else if (head === "npx" || head === "bunx") (w.shift(), dropFlags(w, ["-p", "--package", "-c", "--call"]));
		else if ((head === "pnpm" && (w[1] === "exec" || w[1] === "dlx")) || (head === "yarn" && w[1] === "dlx")) (w.splice(0, 2), dropFlags(w, ["--package", "-p"]));
		else if (head === "uv" && w[1] === "run") (w.splice(0, 2), dropFlags(w, ["--with", "--python", "-p", "--project", "--directory", "--package", "--extra", "--group", "--env-file"]));
		else if (head === "still-green" || (head === "node" && /(?:^|[\\/])still-green[\\/]dist[\\/]cli\.js$/.test(w[1] ?? ""))) {
			w.splice(0, head === "node" ? 2 : 1);
			if (w[0] === "why" || w[0] === "report") return []; // they run nothing
			dropFlags(w, ["--fresh", "--tier"]);
		}
		else return w;
	}
}
