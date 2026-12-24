// The page's themes and its modes, named once: the server (the stored default, `/boss gui view`, the gui.json record), the page (gui/view.ts, the settings control, the palette, the demo fixture) and the build (the theme map) all read these lists.
// Names only: no theme code or asset belongs here, since the sb server imports this file. A new theme is one more name here and a folder under gui/themes/.

/** The themes a device can show; Standard is the base the page entry carries, the others are themes (gui/themes/). Raven Keep (鴉閣) is the gothic one, Storybook (繪本) the picture book with a day and a night, Quiet (低調) the flat one ADE starts in. */
export const VIEWS = ["standard", "geek", "raven", "storybook", "quiet"] as const;
export type View = (typeof VIEWS)[number];
/** The page's modes, in the order of the header's switch (gui/modeswitch.ts); a device is in one of them, whatever its theme (docs/specs/2026-11-26-storybook-theme/spec.md Part A). A mode is no view: the server cannot default a page into it.
 * `own`: the mode has a look of its own, built as a theme in its own folder (gui/themes/zen/); without it the page wears the device's theme. `starts`: the mode keeps a theme of its own, this one until the device picks another in it; a mode without it wears Dashboard's. Another mode is one more entry here, its button in gui/index.html, and its name in the lit rule and `--modes` of gui/style.css. */
export const MODES = { ade: { own: false, starts: "quiet" }, dashboard: { own: false }, zen: { own: true } } as const;
export type ModeName = keyof typeof MODES;
/** The modes with a look of their own. */
export type ModeFace = { [K in ModeName]: (typeof MODES)[K]["own"] extends true ? K : never }[ModeName];
export const MODE_FACES = (Object.keys(MODES) as ModeName[]).filter((name): name is ModeFace => MODES[name].own);
/** What the page shows (`data-view` on <html>): the mode's own look while it is on and the route is not the settings page, else the device's theme. */
export type Face = View | ModeFace;
/** What a device or the server can choose: Auto leaves it to the screen (or, for a device, to the server's default). */
export const CHOICES = ["auto", ...VIEWS] as const;
export type Choice = (typeof CHOICES)[number];
export const isChoice = (value: unknown): value is Choice => typeof value === "string" && (CHOICES as readonly string[]).includes(value);
/** The view this value names, `undefined` for anything else (Auto and a mode included). */
export const viewOf = (value: unknown): View | undefined => (typeof value === "string" && (VIEWS as readonly string[]).includes(value) ? (value as View) : undefined);
/** The names as prose for an error text: `standard, geek, or raven`. */
export const said = (names: readonly string[]) => `${names.slice(0, -1).join(", ")}, or ${names.at(-1)}`;
