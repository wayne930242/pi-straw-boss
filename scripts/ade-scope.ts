// ADE's own sheets (gui/ade.css, gui/adetalk.css) begin each rule with the page's mode, and the build writes a nested rule out with its whole scope: `html[data-mode=ade]` stood over 500 times in what a phone loads. The build shortens it to
// the class `A`, one letter since it still stands before some 600 selectors, which <html> has exactly while `data-mode` is `ade` (gui/boot.js, gui/modeswitch.ts). A class weighs what an attribute does, so no rule wins or loses by it; the sheets and their tests keep the long form.
// So with the conversation's `.comms-in`, which adetalk.css nests all of itself in and the build wrote out some 200 times: session.ts gives that element the class `C` too.

interface Rule { selector: string; parent?: { type: string; name?: string } }
interface Root { source?: { input: { file?: string } }; walkRules(visit: (rule: Rule) => void): void }

/** The mode on <html>, named or not. A button of the mode switch has `data-mode` too: only one that begins a selector, not a part of a list within one, or follows `html`, is the page's. */
const level = (text: string) => text.split("(").length - text.split(")").length;
export const shortened = (selector: string) => selector.replace(/(^|,)(\s*)\[data-mode="?ade"?\]/g, (all, comma: string, gap: string, at: number) => (level(selector.slice(0, at)) ? all : `${comma}${gap}.A`)).replace(/html\[data-mode="?ade"?\]/g, "html.A").replace(/\.comms-in(?![\w-])/g, ".C");
export const adeScope = () => ({
	postcssPlugin: "sb-ade-scope",
	Once(root: Root) {
		if (/\/gui\/(themes\/[^/]+\/)?ade(talk)?\.css$/.test((root.source?.input.file ?? "").replaceAll("\\", "/"))) root.walkRules((rule) => void (rule.selector = shortened(rule.selector)));
	},
});
