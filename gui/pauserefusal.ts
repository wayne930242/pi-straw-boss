import { cut } from "./pausewords.ts";
import type { Answer } from "./post.ts";
import { m } from "./sentences.ts";
import { refusalText } from "./termwords.ts";

const NO: Record<string, () => string> = { gone: () => m.pu_no_gone(), running: () => m.pu_no_running(), busy: () => m.pu_no_busy(), closed: () => m.pu_no_closed(), open: () => m.pu_no_open() };
/** Why a press did not go: sb's `why` in the page's words, else its reason. `pausing`: he pressed 掛起; any other press on one that runs finds it open. An answer that never came leaves it unsure, and he may press again. */
export function pauseRefusal(r: Answer, pausing = false): string {
	if (!r.status) return m.pu_unsure();
	const why = r.body.why;
	if (why === "running" && !pausing) return m.pu_no_awake();
	if (typeof why === "string" && Object.hasOwn(NO, why)) return NO[why]!();
	return r.body.reason ? cut(r.body.reason, 400) : refusalText(r);
}
