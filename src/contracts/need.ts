import type { Place, Touch } from "../server/needcard.ts";
import type { AnswerBy } from "../server/askstore.ts";
import type { Reply } from "../owners.ts";

// The need cards as his page shows them (docs/specs/2026-12-25-auto-alert.md, On the page and the phone): what the snapshot carries, what `GET api/need` answers, and what `POST api/need/answer` takes and gives. Type-only, as snapshot.ts.

/** The round of questions before he rests, while it stands. */
export type NeedRound = "collecting" | "night";
/** What the snapshot carries, numbers alone; absent when no card waits. `oldest`: when the oldest open card was posted, never an age, so time alone wakes no page. */
export interface NeedCount { open: number; oldest: number; round?: NeedRound }
export interface NeedCardView {
	id: string; n: number;
	/** Over all he is shown of the card (needcard.ts `needDigest`): an answer names it, so it holds for these words alone. */
	digest: string;
	question: string; options: string[];
	/** The index of the option its asker recommends, and why that one. */
	recommend: number; because: string;
	why: string; touches: Touch[]; where: Place[];
	/** How to undo it; false: it cannot be undone. */
	undo: string | false;
	/** What stops with no answer. */
	without: string;
	/** Who asks, the Herdr workspace it is in, and that workspace's name. */
	asker: string; ws?: string; project?: string;
	since: number;
}
export interface NeedView { round?: NeedRound; cards: NeedCardView[] }
export interface NeedAnswer { id: string; digest: string; answerId: string; replies: Reply[] }
/** What became of one answer. `changed`: the card is not the one he was shown; `closed`: it ended before (`by`: where he answered it); `code` `secret`: his words look like a secret. */
export interface NeedResult { id: string; q?: string; status: number; outcome: "accepted" | "closed" | "changed" | "refused"; by?: AnswerBy; at?: number; code?: string; reason?: string }
export interface NeedDone { results: NeedResult[]; /** The askers that hear of it now. */ telling: string[] }
