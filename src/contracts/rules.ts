// The boss's rules and preferences as his page shows them (docs/specs/2026-12-24-ade.md §4, "Rules and preferences"): what `GET api/rules` answers and the acts take. Type-only, as snapshot.ts.

/** `stop`: a gate refuses the acts in `stops`. `note`: the agents are told, and nothing checks. `allow`: a permission. */
export type RuleEffect = "stop" | "note" | "allow";
export type RuleState = "in-force" | "expired" | "met" | "lifted" | "replaced" | "undone";
export type RuleAct = "lift" | "undo" | "restore" | "edit" | "delete";
/** When it ends by itself: at a time, once something is done (`label` says what), or not before he says so. */
export type RuleEnd = { at: number } | { link: string; label: string; state?: string } | { word: true };
/** `keys` are of `RulesView.scopes`, none for every project (then `words` is empty or says just that); `words` is all of it in his language, with what no key can say (a folder, a ticket, a role). */
export interface RuleScope { keys: string[]; words: string }
/** An exception that was used: which one, for what, and why. */
export interface RuleUse { at: number; name: string; except: string; what: string; why?: string }
/** `how`: on the page here or on a phone, by a command he typed, by his words that an agent recorded (`words`; `name`: that agent), or by sb itself (its end came). */
export interface RuleChange { at: number; how: "page" | "phone" | "command" | "said" | "sb"; words?: string; name?: string }
export interface RuleView {
	id: string; rev: number;
	kind: "rule" | "preference"; effect: RuleEffect;
	/** His words, and what he was answering. */
	quote: string; about?: string;
	/** The one line the agents read. */
	means: string;
	scope: RuleScope; except: string[];
	since: number; end: RuleEnd; state: RuleState;
	/** When it ended, and by which words of his, said to whom. */
	ended?: { at: number; words?: string; name?: string };
	/** Who recorded it; `him`: he added it on the page or by a command. */
	by: { name: string; him?: true };
	/** Where and when he said it. */
	said: { at: number; name: string };
	/** The acts a gate refuses, of `RulesView.stoppable`. */
	stops: string[];
	/** Those an agent declared, and those sb let through by its own check. */
	uses: { declared: RuleUse[]; checked: RuleUse[] };
	changed?: RuleChange;
	/** New since he last left the page: one mark for him, not one per device. */
	unseen?: true;
	/** What this viewer may do, for drawing alone: the server judges each request. */
	may: RuleAct[];
}
export interface RulesView {
	rev: number; rules: RuleView[]; mayAdd: boolean;
	/** Every project the board shows, by its name there. */
	scopes: { key: string; label: string }[];
	/** The acts sb can stop, in his language. */
	stoppable: { act: string; label: string; group: string }[];
	/** The sessions whose sb knows no rules. */
	oldSessions: { session: string; agent: string; name: string }[];
}
/** What the snapshot carries; absent from a server that knows no rules. */
export interface RulesCount { rev: number; inForce: number; unseen: number }
/** What `edit` changes; a field left out stays. `except` is the whole list: a text that was there keeps the check it had. */
export interface RuleEdit { means?: string; scope?: string[]; except?: string[]; end?: RuleEnd }
export interface RuleAdd { kind: "rule" | "preference"; means: string; scope: string[]; acts: string[]; except: string[]; end: RuleEnd }
