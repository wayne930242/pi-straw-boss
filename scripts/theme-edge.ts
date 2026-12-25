// Where a theme ends (docs/specs/2026-12-24-ade.md §4: "layout goes in ade.css, colours in the theme"). A theme's sheet dresses the Dashboard's parts, and ADE lays out the same parts in its own way: without an edge, a theme's columns for the
// conversation or its panel behind the header land on ADE's (Storybook's did). So the build ends every rule of a theme at ADE's page, whatever the theme and whatever the rule; a theme's author writes nothing for it. Three things go on into ADE:
// the theme's tokens and other custom properties, what it stops (motion and shadows), and the look of what stands over the page (dialogs, the connection notice). The settings page is no part of ADE: it wears the theme whole.

/** ADE's page: what is in the shell or in the phone's drawer. `:where` keeps the weight of the selector it is put on. */
export const EDGE = ":not(:where([data-mode=ade] body:not([data-route=settings]) :is(.shell,.shell *,.drawer,.drawer *)))";
const STOPS = /^(animation|transition|box-shadow|text-shadow|backdrop-filter|scroll-behavior)$/;

/** Where the pseudo-element of a selector begins, or its end; what is inside brackets is another selector's. */
function end(selector: string) {
	for (let i = 0, depth = 0; i < selector.length; i++) {
		if ("([".includes(selector[i]!)) depth++;
		else if (")]".includes(selector[i]!)) depth--;
		else if (!depth && selector.startsWith("::", i)) return i;
	}
	return selector.length;
}
/** The last compound of a selector: what the rule styles. */
function subject(selector: string) {
	let from = 0;
	for (let i = 0, depth = 0; i < selector.length; i++) {
		if ("([".includes(selector[i]!)) depth++;
		else if (")]".includes(selector[i]!)) depth--;
		else if (!depth && /[\s>+~]/.test(selector[i]!)) from = i + 1;
	}
	return selector.slice(from);
}
/** The page itself, the layers behind it, and the colours of a selection are never one of ADE's parts. */
const outside = (selector: string) => /^(html|body)\b|^\[data-view=|^::selection$/.test(subject(selector)) || selector.includes('[data-slot="backdrop"]');

export const edged = (selector: string) => {
	const at = selector.trim(), cut = end(at);
	return outside(at) ? at : at.slice(0, cut) + EDGE + at.slice(cut);
};

/** What this needs of a PostCSS rule; Vite brings PostCSS, and the project does not name it. */
interface Rule { selectors: string[]; parent?: { type: string; name?: string }; nodes: { type: string; prop?: string; value?: string }[] }
interface Root { source?: { input: { file?: string } }; walkRules(visit: (rule: Rule) => void): void }
export const themeEdge = () => ({
	postcssPlugin: "sb-theme-edge",
	Once(root: Root) {
		if (!/\/gui\/themes\/[^/]+\/[^/]+\.css$/.test((root.source?.input.file ?? "").replaceAll("\\", "/"))) return;
		root.walkRules((rule) => {
			if (rule.parent?.type === "atrule" && /keyframes$/.test(rule.parent.name ?? "")) return;
			const goesOn = rule.nodes.every((d) => d.type !== "decl" || d.prop!.startsWith("--") || (STOPS.test(d.prop!) && /^(none|auto)$/.test(d.value!)));
			if (!goesOn) rule.selectors = rule.selectors.map(edged);
		});
	},
});
