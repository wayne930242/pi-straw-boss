import { backShuts } from "./backstack.ts";
import { h } from "./dom.ts";
import { pullable } from "./psheet.ts";
import { m } from "./sentences.ts";

// One image at a time over the whole page: the chat's thumbnails open it here. A tap on the image toggles its own size (scrolling when
// larger than the screen); the arrows and ← → step through the images of the same message; Escape, ×, or a tap beside the image closes it,
// and so does a swipe down while it is fitted: the picture follows the finger and the ground fades (psheet.ts).

export function lightbox(srcs: string[], start: number) {
	let at = start;
	const img = h("img", { alt: "" }), count = h("span", { class: "lb-count" }), gone = h("em", { class: "pic-gone", role: "status" }, m.image_unavailable());
	const button = (cls: string, label: string, text: string, act: () => void) => {
		const b = h("button", { type: "button", class: cls, "aria-label": label }, text);
		b.addEventListener("click", (event) => (event.stopPropagation(), act()));
		return b;
	};
	const step = (by: number) => ((at = (at + by + srcs.length) % srcs.length), show());
	const prev = button("lb-prev", m.image_previous(), "‹", () => step(-1)), next = button("lb-next", m.image_next(), "›", () => step(1));
	const d = h("dialog", { class: "lightbox", "aria-label": m.image_viewer() }, img, gone, prev, next, button("lb-close", m.close(), "×", () => d.close()), count);
	function show() {
		d.classList.remove("zoom");
		[img.hidden, gone.hidden] = [false, true];
		img.src = srcs[at]!;
		img.alt = m.image_n({ n: at + 1 });
		count.textContent = srcs.length > 1 ? `${at + 1} / ${srcs.length}` : "";
		prev.hidden = next.hidden = srcs.length < 2;
	}
	img.addEventListener("error", () => ([img.hidden, gone.hidden] = [true, false]));
	img.addEventListener("click", (event) => (event.stopPropagation(), d.classList.toggle("zoom")));
	d.addEventListener("click", () => d.close());
	d.addEventListener("keydown", (event) => {
		if (srcs.length > 1 && (event.key === "ArrowLeft" || event.key === "ArrowRight")) (event.preventDefault(), step(event.key === "ArrowLeft" ? -1 : 1));
	});
	d.addEventListener("close", () => d.remove());
	d.style.overscrollBehavior = "contain";
	pullable(d, { shut: () => d.close(), on: () => !d.classList.contains("zoom"), moves: img, part: (p) => (d.style.background = p ? `color-mix(in srgb, var(--bg) ${94 * (1 - p)}%, transparent)` : "") });
	document.body.append(d);
	show();
	d.showModal();
	backShuts(d);
}
