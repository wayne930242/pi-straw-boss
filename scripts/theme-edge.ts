// Where a theme ends (docs/specs/2026-12-24-ade.md §4: "layout goes in ade.css, colours in the theme"). A theme's sheet dresses the Dashboard's parts, and ADE lays out the same parts in its own way: without an edge, a theme's columns for the
// conversation or its panel behind the header land on ADE's (Storybook's did). So the build ends every rule of a theme at ADE's page, whatever the theme and whatever the rule; a theme's author writes nothing for it. Three things go on into ADE:
// the theme's tokens and other custom properties, what it stops (motion and shadows), and the look of what stands over the page (dialogs, the connection notice). The settings page is no part of ADE: it wears the theme whole. A built-in theme that dresses ADE too says so in a sheet of its own, `ade.css`, which has no edge.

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
/** The page itself, which a theme names by its view alone too, and the colours of a selection are never one of ADE's parts. */
const outside = (selector: string) => /^(html|body)\b|^::selection$/.test(subject(selector)) || (selector.startsWith("[data-view=") && subject(selector) === selector);

export const edged = (selector: string) => {
	const at = selector.trim(), cut = end(at);
	return outside(at) ? at : at.slice(0, cut) + EDGE + at.slice(cut);
};

/** What this needs of a PostCSS rule; Vite brings PostCSS, and the project does not name it. */
interface Part { type: string; prop?: string; value?: string; nodes?: Part[] }
interface Rule { selectors: string[]; parent?: { type: string; name?: string }; nodes: Part[] }
interface Root { source?: { input: { file?: string } }; walkRules(visit: (rule: Rule) => void): void }
/** Whether a rule only names tokens or stops something; what it holds in a condition of its own (`@media` inside the rule) counts, a rule nested in it is visited by itself. */
const goesOn = (parts: Part[]): boolean => parts.every((d) => (d.type === "atrule" ? goesOn(d.nodes ?? []) : d.type !== "decl" || d.prop!.startsWith("--") || (STOPS.test(d.prop!) && /^(none|auto)$/.test(d.value!))));
export const themeEdge = () => ({
	postcssPlugin: "sb-theme-edge",
	Once(root: Root) {
		if (!/\/gui\/themes\/[^/]+\/(?!ade\.css$)[^/]+\.css$/.test((root.source?.input.file ?? "").replaceAll("\\", "/"))) return;
		root.walkRules((rule) => {
			if (rule.parent?.type === "atrule" && /keyframes$/.test(rule.parent.name ?? "")) return;
			if (!goesOn(rule.nodes)) rule.selectors = rule.selectors.map(edged);
		});
	},
});
