// The reader's text selection, as the comms log reads it. On a phone a long press selects a word and the handles that follow move its ends; the browser sends the page no touch event for them,
// so nothing in the page can tell a selection being adjusted from a finger at rest. The page's own writes (scrolling the log to its end, redrawing a message) are what break it, and they
// wait for the selection to go.

/** Whether text is selected and touches `el`: the selection's start or its end is inside it. */
export function selectedIn(el: Node): boolean {
	const sel = globalThis.getSelection?.();
	return Boolean(sel && !sel.isCollapsed && ((sel.anchorNode && el.contains(sel.anchorNode)) || (sel.focusNode && el.contains(sel.focusNode))));
}

interface Watch { root: Node; ended(): void; /** The selection touched it at the last change. */ was: boolean; /** It has been on the page. */ seen: boolean }
let watched: Watch[] = [];
/** Those still on the page, or not yet on it. */
const live = () => (watched = watched.filter((w) => ((on) => ((w.seen ||= on), on || !w.seen))(w.root.isConnected)));
function changed() {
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
	document.addEventListener("selectionchange", changed); // the same function twice is one listener
}
