import type { Base, BossWait } from "../src/contracts/snapshot.ts";
import { waitSubject } from "../src/waitbudget.ts";
import type { Alert } from "./alerts.ts";
import { waitAlertSince, waitKey } from "./attention.ts";
export interface WaitInfo { id: string; text: string; /** A headless boss_wait_ask blocks on this card (ZF-3). */ asked?: true; entry?: BossWait }
type Holder = Pick<NonNullable<Base["tower"]>, "key" | "name" | "service"> & { control?: boolean };
/** The cards a tower holds, the head tower's too, that are still news. */
export function waitAlerts(ws: string, tower: Holder | null | undefined, at: number): Alert[] {
	if (!tower) return [];
	return (tower.service?.memory?.bossWaits ?? []).flatMap((w): Alert[] => {
		const since = waitAlertSince(w, at);
		if (since === undefined) return [];
		const text = waitSubject(w);
		return [{ key: waitKey(ws, w.id), unit: tower.key, ws, name: tower.name, role: "tower", mark: "waiting", note: text, at, since, closed: !tower.control, wait: { id: w.id, text, entry: w } }];
	});
}
