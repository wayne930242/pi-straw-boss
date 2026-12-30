import type { Net } from "../src/contracts/snapshot.ts";
import { agentOf } from "./agent.ts";
import { onSettings } from "./adelimits.ts";
import { phoneSheet } from "./backstack.ts";
import { can } from "./boxmodel.ts";
import { fold, psheet } from "./psheet.ts";
import { locate } from "./scene.ts";
import { termCard } from "./termcard.ts";
import type { StepOpen } from "./terminalthen.ts";
import { termHold } from "./towerturns.ts";
import type { TermKit } from "./zentypes.ts";

// The terminal card's place in Standard and Geek (docs/specs/2026-11-02-terminal-card.md, section 3): the dock's other box, one at a time. A newer step replaces it. It is not in the alert stack (overlay.ts), so no queue
// rule closes or buries it, and a dialog the user opens over it covers it (style.css). It closes by its own rules (cardmodel.ts), its ×, or Esc inside it, and the focus goes back to where it was.
// In ADE it is its agent's: while another agent's conversation is open it is out of sight and takes no key, and it stands again, with what was typed, when he is back.

export interface SlotDeps {
	dock: HTMLElement;
	kit: TermKit;
	/** The session's terminal mode, for a prompt's Full terminal. */
	showTerminal(ws: string, key: string): void;
	/** The tile of a pane with the keyboard in it, for a pane's Full terminal. */
	openPane(key: string, name: string): void;
	/** ADE: the session whose conversation is open; none where none is, and none in the other modes. */
	conversation?(): string | undefined;
}
interface Shown { el: HTMLElement; asker: string; from?: HTMLElement; folded?: boolean; update(name?: string): void; stop(): void; focus(): void }

export function mountStepSlot({ dock, kit, showTerminal, openPane, conversation }: SlotDeps) {
	let card: Shown | undefined, last: Net | undefined;
	const nameOf = (asker: string) => locate(last, asker)?.u.name ?? asker;
	const steps = phoneSheet(() => card && fold(card.el)), step = (on: boolean) => steps(on && !onSettings()); // in ADE on a phone the card is a sheet over the page: Back puts it aside, as a swipe does
	function end(restore = true) {
		const c = card;
		card = undefined;
		if (!c) return;
		step(false);
		c.stop();
		if (c.el.nextElementSibling?.classList.contains("psheet-veil")) c.el.nextElementSibling.remove();
		c.el.remove();
		if (restore && !c.el.hidden && c.from?.isConnected && !c.from.closest("[inert]")) c.from.focus(); // one that ends unseen takes him nowhere
	}
	/** Shows the card, or sets it aside while another agent's conversation is open: the step goes on either way. */
	function place() {
		if (!card) return;
		const on = conversation?.(), away = on !== undefined && agentOf(on) !== agentOf(card.asker);
		step(!away && !card.folded);
		if (away === card.el.hidden) return;
		card.el.hidden = away;
		card.el.toggleAttribute("inert", away);
		if (away && card.el.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
	}
	/** Today's full terminal takes the step over: a session's in the session view's terminal mode, a pane's as a tile. */
	function full(s: StepOpen) {
		const ws = locate(last, s.asker)?.base.id;
		if (s.kind === "pane") openPane(s.key, nameOf(s.asker));
		else if (ws) showTerminal(ws, s.key);
	}
	return {
		step(s: StepOpen, net?: Net) {
			last = net ?? last;
			const name = nameOf(s.asker), at = document.activeElement, from = at instanceof HTMLElement && at !== document.body ? at : undefined;
			end(false);
			const c = termCard({
				step: { kind: s.kind, key: s.key, name, command: s.command, run: s.run },
				watch: (w) => kit.watch(s.key, name, w),
				post: kit.post(s.key),
				stream: kit.stream,
				away: () => !can(locate(last, s.asker)?.base, "input"), // a remote base's box takes no input unreachable or ended, as the pad does (layer.ts)
				held: () => (s.key.startsWith("grant:") ? undefined : termHold(locate(last, s.key)?.u.service)),
				over: (why) => (why === "full" && full(s), end(why !== "full")),
			});
			card = { el: c.el, asker: s.asker, from, update: c.update, stop: c.stop, focus: c.focus };
			dock.prepend(c.el);
			// On a phone in ADE, swiped away it is put aside, not closed: its × gives the step up.
			psheet(c.el, { shut: () => end(), aside: (folded) => step(!(card!.folded = folded)) });
			place();
			if (!c.el.hidden) c.focus();
		},
		/** A snapshot: the unit's name and a tower's held sentence. */
		follow(net: Net) {
			last = net;
			card?.update(nameOf(card.asker));
			place();
		},
		/** Another conversation, or none, is open now. */
		turn: place,
		/** The card takes the focus back (a closing dialog gave it elsewhere). */
		focus: () => (card && !card.el.hidden ? card.focus() : undefined),
	};
}
