import { where } from "./where.ts";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Keep this entry's released path: pi reuses the factory by path across /new, /resume and /fork.
// Keep its imported code too, until /reload replaces all the factories together.
let child: Promise<typeof import("./panesession.ts")> | undefined;
let parent: Promise<typeof import("./panefull.ts")> | undefined;

// Load by process role, not by the session's current seat. Pi awaits this factory before dispatching events.
// A chatter may become a main, tower or train even after the package on disk changes: it gets all the code
// for those seats now. There are no late imports on promotion, restore, handover, resume or fork.
export default async function strawBoss(pi: ExtensionAPI): Promise<void> {
	const { PI_SUBAGENT_ID, STRAW_BOSS_RUN_NONCE } = process.env;
	if (PI_SUBAGENT_ID && !STRAW_BOSS_RUN_NONCE) {
		const { registerChild, sessionConfig } = await (child ??= import("./panesession.ts"));
		registerChild(pi, sessionConfig());
	} else if (where(process.env).paneId || STRAW_BOSS_RUN_NONCE) {
		const { default: full } = await (parent ??= import("./panefull.ts"));
		full(pi);
	}
}
