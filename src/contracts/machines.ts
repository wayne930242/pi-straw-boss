// The page 「遠端機器」 (docs/specs/2026-12-31-remote-machines.md, sections 1, 4, 7 and 8, slice 1 "See"): what `GET api/machines` answers, one sent record in full, and what the snapshot carries. Type-only, as snapshot.ts.
// Every text in here that a machine sent (titles, names, folders, branches) is data: it was checked and cut when it arrived (src/link/workwire.ts), it is set as text, and no path in it is ever opened on this Mac.
// All times are epoch milliseconds of this Mac's clock; a machine whose clock is off was corrected when its list arrived. A field that no record holds is missing, never guessed.

/**
 * Who a piece, a part of one, or an event comes from.
 * `tab`: a tab of this Mac, by its name in the sent record. `mac`: this Mac, and no record says which tab. `view`: typed in a terminal view; without `label` it was this Mac's (「你從終端機畫面開的」), else that device's.
 * `device`: another person's computer or another machine, by its label. `ticket`: 機器自己接的票. `self`: 機器自己. `hand`: 直接在那台機器上開的. `unknown`: 來源不明.
 */
export type Sender =
	| { is: "tab"; tab: string }
	| { is: "mac" }
	| { is: "view"; device?: string; label?: string }
	| { is: "device"; device: string; label: string }
	| { is: "ticket"; ticket?: string }
	| { is: "self" }
	| { is: "hand" }
	| { is: "unknown" };

/** `idle`: open, and nothing of it runs just now. `parked`: put away until its wait ends. `away`: its session is gone and it may still come back. `queued`: `place` counts from 1. `unknown`: the machine is too old to say. */
export type WorkState = { is: "working" | "monitoring" | "asking" | "idle" | "parked" | "away" | "unknown" } | { is: "queued"; place: number };

export interface WorkPart { title: string; by: Sender }
/** What stays on the machine when the piece ends: names and numbers alone. `unpushed`: commits that are not on origin. `dirty`: files with uncommitted changes. */
export interface WorkStays { folder?: string; branch?: string; head?: string; unpushed?: number; dirty?: number }
/** One open piece of work. */
export interface WorkRow {
	id: string;
	/** The first part's title and sender. */
	title: string; by: Sender;
	/** Every part, the first included; `partsMore` counts those not listed. Their senders are all in the list, but for a part that came by another team than the row: it is only counted, so with `partsMore` the row does not say that all of it is one sender's. */
	parts: WorkPart[]; partsMore?: number;
	/** Its parts have different senders. */
	mixed?: true;
	/** The `MachineGroup.key` it stands in, and the keys of the other groups its parts belong to. */
	group: string; also?: string[];
	project?: string;
	/** Missing on a row of an `old` machine, which does not say. */
	since?: number;
	state: WorkState;
	helpers: { name: string; state: "working" | "idle" }[]; helpersMore?: number;
	commands: { name: string; since: number }[]; commandsMore?: number;
	stays?: WorkStays;
	/** Its team's list is too old, though another list of the machine is not: when that list came. */
	asOf?: number;
}
/** A piece that ended in the last 24 hours. `lost`: 「中斷了，不會自己接著做」. */
export interface EndedRow { id: string; title: string; by: Sender; project?: string; since: number; at: number; how: "done" | "lost" }

/** In the order the page shows them; a group without a row is left out. `mac`: 這台 Mac 送的. `self`: 這台機器自己的. `device`: one for each other person or machine. `ticked`: ticked at the start in 全部停下 (slice 3). */
export interface MachineGroup { key: string; kind: "mac" | "self" | "device" | "hand" | "unknown"; label?: string; ticked: boolean }

/**
 * A thing this Mac sent. `waiting`: 等對方收下. `received`: 對方收下了，還沒開始. `running`: 進行中. `done`: 做完. `stopped`: 已停下. `back`: 已收回, with `refused` when the machine sent it back by itself. `lost`: its piece broke off.
 * `ended`: its piece ended while this Mac heard nothing of it for over a day, so that it ended is known and how is not. It is not 做完, and not `lost` either.
 */
export type SentState = "waiting" | "received" | "running" | "done" | "stopped" | "back" | "lost" | "ended";
export interface SentRow {
	id: string; kind: "item" | "message" | "job"; title: string; at: number; state: SentState; refused?: true;
	/** The tab that sent it. */
	tab?: string;
	/** The piece that does it, when a list names one. */
	piece?: string;
	/** Sent before this Mac kept records: 「更新前送的，只查得到這些」. `GET machines/<device>/sent/<id>` has nothing on it. */
	before?: true;
}
/** `GET machines/<device>/sent/<id>`: the record in full. In slice 1 it holds these facts and no text of what was sent. */
export interface SentRecordView { id: string; kind: SentRow["kind"]; title: string; tab?: string; at: number; states: { state: SentState; at: number }[] }

/** `gone` and `reached`: 連不上這台機器, and back. `visit`: a visit through the terminal view. `by` is missing where the event is this Mac's own (`gone`, `reached`). */
export interface MachineEvent { at: number; what: "sent" | "started" | "ended" | "broke" | "back" | "gone" | "reached" | "visit"; title?: string; by?: Sender }

export interface MachineView {
	device: string; label: string;
	/** `lost`: 連不上, no list for 3 minutes on any team. What stands below is then the last list. */
	reach: "online" | "lost";
	/**
	 * What the rows come from. `full`: the machine's own list. `old`: its straw-boss is too old to send one, so the rows are what it says of its mains (their ids are no pieces, `by` is only a device or `unknown`).
	 * `no-grant`: it does not let this Mac see its work. `none`: nothing has come from it yet.
	 */
	list: "full" | "old" | "no-grant" | "none";
	/** When the newest list came: 「最後一份清單 05:52」. */
	at?: number;
	/** The straw-boss version on the machine. */
	sb?: string;
	/** What the page may do there. Empty in slice 1, so it draws no button. */
	can: string[];
	/** Every open piece: the rows, `more` and `hidden`. */
	running: number;
	groups: MachineGroup[]; rows: WorkRow[]; ended: EndedRow[];
	/** 「還有 n 件沒列出來」, 「有 n 件這台 Mac 不能看」. */
	more: number; hidden: number;
	/** Pieces of the last 24 hours that ended and did not fit in the list. */
	endedMore?: number;
	/** What this Mac sent there, newest first; `sentMore` counts the older ones not listed. */
	sent: SentRow[]; sentMore?: number;
	/** 最近發生的事, newest first, at most 30. */
	events: MachineEvent[];
}
export interface MachinesView { rev: number; at: number; machines: MachineView[] }
/** What the snapshot carries; absent when no team has an unattended machine. `running`: open pieces on all of them. `stuck`: pieces that would not stop (0 in slice 1). The page reads again when `rev` changes. */
export interface MachinesCount { running: number; stuck: number; rev: number }
