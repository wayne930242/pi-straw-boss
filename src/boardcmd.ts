import { commandOwner } from "./seat.ts";
import { clean } from "./board.ts";
import { lineEntries } from "./boardline.ts";
import { capDir, readCaps, readDevice } from "./capacity.ts";
import { holdLines } from "./hold.ts";
import { queueActivities } from "./queued.ts";
import { boardHeavy } from "./heavyslots.ts";
import { type BoardReadInput, liveMains } from "./boardread.ts";
import { boardRows, boardText } from "./boardview.ts";
import { foldLine, showParked } from './parkboard.ts';
import { dirname } from "node:path";
import { poolRows, poolText } from "./pool/view.ts";
import { jobLines } from "./jobs/view.ts";

// `/boss board` (docs/specs/2026-11-09-board-view.md): the same rows as the head page's work board, as text, for this computer only. No clear and no ask from pi in this change.

export function boardCommand(o: { dir: string; now: number; net: BoardReadInput["net"] }): string {
	// A main that commands work shows the mark the head page shows (`commanding`), not the session's own `idle`; every session of the net is open.
	const caps = readCaps(capDir(o.dir), o.now), mains = liveMains(o.net, o.now, (text) => clean(text, 40), caps, queueActivities(dirname(o.dir), o.now)).map((m) => (m.commanding ? { ...m, state: "commanding" } : m));
	const dev = readDevice(capDir(o.dir), o.now); // the capacity row the sb server writes (docs/specs/2026-11-24-capacity.md)
	const pool = poolRows(dirname(o.dir)); // the work pool's open and claimed items (docs/specs/2026-12-02-todo-pool.md)
	const command = commandOwner(dirname(o.dir), o.now);
	const open = new Set(o.net.sessions.map(s => s.id)), rows = boardRows(lineEntries(o.dir, o.now, caps), mains, o.now, open, dev);
	const fold = foldLine(showParked(dirname(o.dir), rows, open, o.now), o.now);
	return [...(command === undefined ? [] : [command ? `Command center: ${clean(o.net.sessions.find(s => s.id === command)?.name ?? command, 80)}` : "Command center vacant. Appoint a local main with boss_duty command: true."]), boardText(rows, o.now, dev, [...boardHeavy(dirname(o.dir), o.now), ...holdLines(capDir(o.dir), o.now), ...jobLines(dirname(o.dir), o.now)]), ...(fold ? [`${fold} · /boss board away`] : []), ...(pool.length ? [`Pool: ${pool.length} item${pool.length === 1 ? "" : "s"}`, ...poolText(pool, o.now)] : [])].join("\n");
}
