import { localChannel } from "./sbcore/location.ts";
import { where } from "./where.ts";
import { isHead, isSub, panes, type Place, place, waitFor, type Workspace } from "./herdr.ts";
import type { Location } from "./intercom/session.ts";
import { type Channel, type Kit, REGISTER } from "./state.ts";
const NAMESPACE = /^[a-z0-9][a-z0-9._/-]{0,63}$/;
export const CONNECT_MS = 15_000, CLAIM_MS = 5000;
export const fatal = (message: string) => Object.assign(new Error(message), { final: true });
interface TabEvent { type: string; fromSessionId?: string; owner?: { sessionId: string }; payload?: { type?: string; force?: boolean; id?: unknown; for?: unknown } }

/** Intercom has no unregister. Reuse each tab's channel across join retries and moves back. */
export function tabChannels({ pi, cfg, s }: Kit, onEvent: (channel: Channel, event: TabEvent) => void) {
	const { run, sleep } = cfg, channels = new Map<string, Channel>();
	const channelFor = (tab: string, eligible: boolean) => {
		const namespace = `straw-boss/tab/${Buffer.from(tab).toString("hex")}`;
		let mine = channels.get(namespace);
		if (mine) return mine;
		if (!NAMESPACE.test(namespace)) throw fatal(`Tab id ${tab} is too long for an intercom namespace (limit 24 characters)`);
		pi.events.emit(REGISTER, { namespace, ownerEligible: eligible, onReady: (channel: Channel) => { mine = localChannel(channel, run.core); channels.set(namespace, mine); }, onEvent: (event: TabEvent) => mine && onEvent(mine, event) });
		if (!mine) throw fatal("pi-intercom is not loaded (Straw Boss needs pi-intercom >= 0.17.1)");
		return mine;
	};
	const use = (channel: Channel) => {
		if (channel !== s.c) s.pinned = undefined;
		return (s.c = channel);
	};
	const connect = (eligible: boolean) => use(channelFor(s.at.tabId, eligible));
	const connected = async (channel = s.c) => {
		if (await waitFor(sleep, () => channel.snapshot().connected && channel.snapshot().supported, CONNECT_MS)) return;
		throw channel.snapshot().connected ? fatal("The intercom broker lacks extension-bus-v1") : new Error("pi-intercom is not connected");
	};
	const ready = async (channel: Channel) => {
		await connected(channel);
		if (!(await waitFor(sleep, () => channel.snapshot().owner, CLAIM_MS))) throw new Error("No intercom owner was elected for this tab");
	};
	// A move may change the pane id. Intercom follows the session; the launch environment does not.
	const follow = async (location: Location | undefined, all: Workspace[]) => {
		let at: Place;
		if (location?.status === "current" && location.paneId && location.paneId !== where(cfg.env).paneId) {
			const pane = (await panes(run, location.workspace?.id)).find((p) => p.pane_id === location.paneId);
			if (!pane?.workspace_id) throw new Error("Herdr could not place this session's moved pane");
			at = { paneId: pane.pane_id, tabId: pane.tab_id, workspaceId: pane.workspace_id, terminalId: pane.terminal_id };
		} else at = await place(run);
		if (at.tabId === s.at.tabId && at.paneId === s.at.paneId && at.workspaceId === s.at.workspaceId) return;
		const ws = all.find((w) => w.workspace_id === at.workspaceId);
		if (!ws) throw new Error("Herdr could not find this session's destination workspace");
		if (isHead(ws) || isSub(ws)) throw fatal(`This session cannot join the net in ${isHead(ws) ? "the head tower's workspace" : "a sub workspace"}`);
		const channel = channelFor(at.tabId, true);
		await ready(channel); // Switch place and channel together only once the destination can decide a claim.
		s.at = at;
		use(channel);
	};
	return { connect, connected, ready, follow };
}
