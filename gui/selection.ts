// The reader's text selection, as the comms log reads it. On a phone a long press selects a word and the handles that follow move its ends; the browser sends the page no touch event for them,
// so nothing in the page can tell a selection being adjusted from a finger at rest. The page's own writes (scrolling the log to its end, redrawing a message) are what break it, and they
// wait for the selection to go.

const ask = (): Node[] => {
	const sel = globalThis.getSelection?.();
	return sel && !sel.isCollapsed ? [sel.anchorNode, sel.focusNode].filter((node) => node !== null) : [];
};
/** The answer since the last `selectionchange`, once the page listens for it. */
let heard = false, known: Node[] | undefined;
/** The start and the end of the selected text; none, no node. The browser lays the whole page out before it answers, so it is asked once for each change of the selection and not for each entry. */
export const selectionEnds = (): Node[] => (heard ? (known ??= ask()) : ask());
/** Whether text is selected and touches `el`: the selection's start or its end is inside it. */
export const selectedIn = (el: Node, ends = selectionEnds()): boolean => ends.some((node) => el.contains(node));

interface Watch { root: Node; ended(): void; /** The selection touched it at the last change. */ was: boolean; /** It has been on the page. */ seen: boolean }
let watched: Watch[] = [];
/** Those still on the page, or not yet on it. */
const live = () => (watched = watched.filter((w) => ((on) => ((w.seen ||= on), on || !w.seen))(w.root.isConnected)));
function changed() {
	known = undefined;
	for (const w of live()) {
		const now = selectedIn(w.root), over = w.was && !now;
		w.was = now;
		if (over) w.ended();
	}
}
/** Calls `ended` each time a selection that touched `root` is gone (the document's `selectionchange`). A root that has left the page is dropped at the next change, or when another is watched: it would keep its whole conversation. */
export function onSelectionEnd(root: Node, ended: () => void) {
	live();
	watched.push({ root, ended, was: false, seen: root.isConnected });
	heard = true;
	document.addEventListener("selectionchange", changed); // the same function twice is one listener
}
