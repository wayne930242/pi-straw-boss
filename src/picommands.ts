// pi's built-in commands as the page offers them (docs/specs/2026-12-24-ade.md, "2. Command buttons"). pi.getCommands() leaves them out and pi exports no list, so they are written down here, the most used first;
// tests/picommands.test.ts holds the table to the installed pi. The page loads this file too, so it imports nothing. Which ones ask first is `ENDING`'s to say (ending.ts).

/** What a press does: `run` sends it, `show` sends it and shows the terminal, where it opens or prints something, `words` puts it into the message box. */
export type Press = "run" | "show" | "words";
export const PI_COMMANDS: Record<string, Press> = {
	compact: "run", reload: "run", model: "show", new: "run", tree: "show", thinking: "show", copy: "run", resume: "show", fork: "show", clone: "run", name: "words", session: "show", settings: "show",
	"scoped-models": "show", login: "show", logout: "show", trust: "show", hotkeys: "show", changelog: "show", quit: "run",
};
/** They take a path or send data out. */
export const LEFT_OUT = ["import", "export", "share", "bug"];
/** The table's commands that a pi has, by the source of its own list: one it does not know would go to the model as a message. */
export const inPi = (source: string) => Object.keys(PI_COMMANDS).filter((name) => source.includes(`name: "${name}"`));
