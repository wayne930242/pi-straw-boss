// A browser's history in memory, for what keeps a step per sheet (gui/backstack.ts, router.ts): same-document entries alone, and a traversal lands after the page's turn, with `onpop` as its popstate.

export function fakeHistory(onpop: () => void = () => {}, path = "/t/") {
	const entries: { state: unknown; path: string }[] = [{ state: null, path }];
	let at = 0, pop = onpop;
	const move = (by: number) => void setImmediate(() => {
		if (at + by < 0 || at + by >= entries.length) return;
		at += by;
		pop();
	});
	const history = {
		get state() { return entries[at]!.state; },
		pushState(state: unknown, _: string, to?: string) { entries.splice(at + 1, Infinity, { state: structuredClone(state), path: to ?? entries[at]!.path }); at++; },
		replaceState(state: unknown, _: string, to?: string) { entries[at] = { state: structuredClone(state), path: to ?? entries[at]!.path }; },
		go: move, back: () => move(-1), forward: () => move(1),
	};
	Object.defineProperty(globalThis, "history", { configurable: true, value: history });
	const sheets = (e = entries[at]!) => (e.state as { sheets?: number } | null)?.sheets ?? 0;
	return {
		history,
		listen: (on: () => void) => void (pop = on),
		/** The address on show. */
		path: () => entries[at]!.path,
		/** The sheets' steps under the entry on show. */
		sheets: () => sheets(),
		/** Every entry up to the one on show, a sheet's step as `+n`. */
		behind: () => entries.slice(0, at + 1).map((e) => (sheets(e) ? `+${sheets(e)}` : e.path)),
	};
}
/** Lets every queued write and traversal happen. */
export async function rest() {
	for (let i = 0; i < 12; i++) await new Promise((done) => setImmediate(done));
}
