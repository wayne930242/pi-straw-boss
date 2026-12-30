import { decodeKittyPrintable, type Editor, matchesKey, parseKey } from "@earendil-works/pi-tui";
import { REPLY_BYTES } from "./owners.ts";

// pi's editor expands a tab to four spaces. Show one glyph instead so its UTF-16 offsets
// still index the original string, including when the original itself contained a ⇥.
export function sheetField(view: Editor, field: "note" | "text", zh: boolean) {
	let text = "", dropped = 0;
	const display = (s: string) => s.replaceAll("\t", "⇥");
	const offset = () => {
		const { line, col } = view.getCursor();
		return view.getLines().slice(0, line).reduce((n, l) => n + l.length + 1, col);
	};
	const limit = REPLY_BYTES[field];
	const remaining = () => {
		const left = limit - Buffer.byteLength(text);
		// Escaped tabs, newlines, quotes and backslashes count twice in the enclosing answer.
		return field === "note" ? left : Math.min(left, REPLY_BYTES.all - Buffer.byteLength(JSON.stringify([{ text }])));
	};
	return {
		view, words: () => text, valid: () => !!text.trim() && remaining() >= 0,
		set(s: string) { text = s; view.setText(display(s)); },
		input(data: string) {
			if (matchesKey(data, "left") || matchesKey(data, "right")) return view.handleInput(data);
			const at = offset();
			if (matchesKey(data, "backspace")) {
				view.handleInput(data); text = text.slice(0, offset()) + text.slice(at); return;
			}
			const paste = data.match(/^\x1b\[200~([\s\S]*)\x1b\[201~$/);
			const printable = decodeKittyPrintable(data);
			if (!paste && !printable && data.startsWith("\x1b") && parseKey(data) && !matchesKey(data, "shift+enter")) return;
			const raw = (paste?.[1] ?? printable ?? (matchesKey(data, "shift+enter") ? "\n" : data)).replace(/\r\n?/g, "\n");
			const clean = raw.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");
			dropped += raw.length - clean.length;
			text = text.slice(0, at) + clean + text.slice(at); view.insertTextAtCursor(display(clean));
		},
		status() {
			let left = remaining(), count = 0;
			if (left < 0) {
				for (const c of Array.from(text).reverse()) { count++; left += Buffer.byteLength(c); if (left >= 0) break; }
			}
			const room = count ? zh ? `超過上限，至少刪 ${count} 字` : `Over limit: remove ${count} characters from the end`
				: zh ? `中文約剩 ${Math.floor(left / 3)} 字，英文剩 ${left} 字` : `${left} ASCII or about ${Math.floor(left / 3)} Chinese characters left`;
			const note = dropped ? zh ? ` · 已移除 ${dropped} 個控制字元` : ` · Removed ${dropped} control characters` : "";
			return `${room} (${limit} ${zh ? "位元組" : "bytes"})${note}`;
		},
	};
}
