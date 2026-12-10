import { createHash } from "node:crypto";
import { lstat, mkdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

// Unlike the role claim (removed on close) or wrap milestone (sent before close), this empty
// marker is written only at the wrap's quit. The lookup needs no scan of roles or session files.
export const wrapPath = (dir: string, id: string) => join(dir, "roles", `${createHash("sha256").update(id).digest("hex")}.wrap`);
export const endedByWrap = async (dir: string, id: string) => !!id && lstat(wrapPath(dir, id)).then(s => s.isFile() && s.size === 0, () => false);
export async function setWrapEnd(dir: string, id: string, ended: boolean): Promise<void> {
	if (!id) return;
	const path = wrapPath(dir, id);
	if (ended) await mkdir(join(dir, "roles"), { recursive: true, mode: 0o700 });
	try {
		if (ended) await writeFile(path, "", { mode: 0o600, flag: "wx" });
		else await unlink(path);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== (ended ? "EEXIST" : "ENOENT")) throw error;
	}
}
