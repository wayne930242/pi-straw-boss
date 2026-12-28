// ADE's own sheets (gui/ade.css, gui/adetalk.css) begin each rule with the page's mode, and the build writes a nested rule out with its whole scope: `html[data-mode=ade]` stood over 500 times in what a phone loads. The build shortens it to
// the class `ade`, which <html> has exactly while `data-mode` is `ade` (gui/boot.js, gui/modeswitch.ts). A class weighs what an attribute does, so no rule wins or loses by it; the sheets and their tests keep the long form.

interface Rule { selector: string; parent?: { type: string; name?: string } }
interface Root { source?: { input: { file?: string } }; walkRules(visit: (rule: Rule) => void): void }

/** The mode on <html>, named or not. A button of the mode switch has `data-mode` too: only one that begins a selector, or follows `html`, is the page's. */
export const shortened = (selector: string) => selector.replace(/html\[data-mode="?ade"?\]/g, "html.ade").replace(/(^|,)(\s*)\[data-mode="?ade"?\]/g, "$1$2.ade");
export const adeScope = () => ({
	postcssPlugin: "sb-ade-scope",
	Once(root: Root) {
		if (/\/gui\/ade(talk)?\.css$/.test((root.source?.input.file ?? "").replaceAll("\\", "/"))) root.walkRules((rule) => void (rule.selector = shortened(rule.selector)));
	},
});
