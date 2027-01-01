import type { ShipNet, ShipPressed, ShipRefused } from "../contracts/ship.ts";
import type { Reply } from "../control.ts";
import type { Net } from "../net.ts";
import type { ListedApps, Ship } from "../ship/ops.ts";
import { readPress } from "../ship/press.ts";
import type { Yards } from "../train/yardview.ts";
import { UNATTENDED } from "./autoops.ts";

// 「上線清單」 for his page and his paired devices (docs/specs/2027-01-01-ship-registry.md, "What he sees"; src/contracts/ship.ts): the list in the snapshot, the end of a log, and his presses. Who came in is settled before this:
// gui.ts lets in this computer's page and a paired device, and control.ts and operateroutes.ts refuse an operate session. An unattended computer has nobody at it, so here it gets no list, no log and no press.

const STATUS: Record<ShipRefused["error"], number> = { changed: 409, refused: 422, unavailable: 503, unattended: 409, not_found: 404, bad_request: 400 };
const refuse = (error: ShipRefused["error"], reason: string, ship?: ShipNet): Reply => ({ status: STATUS[error], body: { error, reason, ...(ship ? { ship } : {}) } satisfies ShipRefused });

/** The yards without the repositories in the list; undefined once nothing is left of them. A project stays, also when it is idle, while an app of another repository goes by the merge train. */
export function withoutShip(yards: Yards, listed: readonly ListedApps[]): Yards | undefined {
	const projects = yards.projects.flatMap((p) => {
		const here = listed.filter((x) => x.project === p.project), gone = new Set(here.flatMap((x) => x.mine)), rails = here.some((x) => x.others.some((app) => !gone.has(app))), stays = (x: { app?: string }) => x.app === undefined || !gone.has(x.app);
		if (here.some((x) => x.whole)) return [];
		if (!gone.size) return [p];
		const { cars: all = [], ...rest } = p, forming = p.forming.filter(stays), trains = p.trains.filter(stays), cars = all.filter(stays), codes = new Set(trains.map((t) => t.code));
		return rails || forming.length || trains.length || cars.length ? [{ ...rest, forming, trains, waiting: p.waiting.filter((code) => codes.has(code)), ...(cars.length ? { cars } : {}) }] : [];
	});
	return projects.length || yards.problems || yards.truncated ? { ...yards, projects } : undefined;
}

export function createShipPage(ship: Pick<Ship, "net" | "apps" | "log" | "press">, { unattended }: { unattended(): boolean }) {
	const shut = () => (unattended() ? refuse("unattended", UNATTENDED) : undefined);
	return {
		/** The snapshot with the list in it. A repository in the list leaves the yards: none is in both. */
		beside(net: Net): Net {
			const shown = unattended() ? undefined : ship.net();
			if (!shown) return net;
			const { yards: all, load, ...rest } = net, yards = all && withoutShip(all, ship.apps());
			return { ...rest, ...(yards ? { yards, ...(load ? { load } : {}) } : {}), ship: shown };
		},
		log(repo: string, run: string): Reply {
			const no = shut(), body = no ? undefined : ship.log(repo, run);
			return no ?? (body ? { status: 200, body } : refuse("not_found", "No such run."));
		},
		/** `remote`: from a paired device, as its listener says. */
		async press(key: string, action: string, json: Record<string, unknown>, remote: boolean): Promise<Reply> {
			const press = shut() ?? readPress(key, action, json);
			if (press === undefined) return refuse("not_found", "No such action.");
			if (typeof press === "string") return refuse("bad_request", press);
			if ("status" in press) return press;
			const out = await ship.press(press, remote ? "phone" : "gui");
			return "error" in out ? refuse(out.error, out.reason, out.error === "changed" ? ship.net() : undefined) : { status: 200, body: { text: out.text } satisfies ShipPressed };
		},
	};
}
export type ShipPage = ReturnType<typeof createShipPage>;
