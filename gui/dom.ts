export type Kid = Node | string | false | null | undefined;

/** The kids that are nodes or text: false, null, and undefined drop out. */
export const nodes = (...kids: Kid[]) => kids.filter((kid): kid is Node | string => kid !== false && kid != null);

/** Plays `cls`'s one-shot animation again without reading layout: `.flip` swaps it to the same keyframes under their `-b` name (style.css), which restarts it. */
export const replay = (el: Element, cls: string) => (el.classList.add(cls), el.classList.toggle("flip"));

/** `h` with a class alone, and such a button that sends no form. */
export const hc = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, ...kids: Kid[]) => h(tag, { class: cls }, ...kids);
export const tap = (cls: string, ...kids: Kid[]) => h("button", { type: "button", class: cls }, ...kids);

/** Writes an attribute only where it differs, and takes it off for no value. */
export const put = (on: Element, name: string, value: string | undefined) => on.getAttribute(name) !== (value ?? null) && (value === undefined ? on.removeAttribute(name) : on.setAttribute(name, value));

/** An element built from a tag, attributes, and children. Data only ever becomes text nodes or attribute values, never markup. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, string> | null, ...kids: Kid[]): HTMLElementTagNameMap[K] {
	const el = document.createElement(tag);
	for (const [name, value] of Object.entries(props ?? {})) el.setAttribute(name, value);
	el.append(...nodes(...kids));
	return el;
}
