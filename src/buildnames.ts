/** Folders a build, a test run or a package manager makes again. Names that also hold kept work (`out`, `.cache`, `test-results`) are left out. `cli.mjs tidy` (server/tidy.ts) deletes by this list. A person uses the names marked `?` too, for sources and scripts: such a name alone proves nothing. */
const MADE = new Map("node_modules dist? build? target? coverage? bin? obj? .venv venv .next .nuxt .svelte-kit .astro .angular .quasar .turbo .vite .parcel-cache .gradle storybook-static __pycache__ .pytest_cache .mypy_cache .ruff_cache".split(" ").map((n) => [n.replace("?", ""), n.endsWith("?")]));
const PROJECT = /\.(cs|fs|vb)proj$/, LOCK = /^((uv|poetry|pdm)\.lock|Pipfile\.lock)$/;
/** Names that are a build's only beside the file it is made from. */
export const BESIDE = new Map([["bin", PROJECT], ["obj", PROJECT], [".venv", LOCK], ["venv", LOCK]]);
export const isBuildName = (name: string) => MADE.has(name);
export const isPersonsName = (name: string) => MADE.get(name) === true;
/** A name somebody gave a build folder (`target-web`): worth a look, but only the cache tag inside proves it. */
export const likeBuildName = (name: string) => isBuildName(name) || /^target[-_.]/.test(name);
/** `CACHEDIR.TAG` (bford.info/cachedir) as Cargo writes it into its target folder, whatever its name. Another program's tag can stand in a download of hours. */
export const CARGO_TAG = /^Signature: 8a477f597d28d172789f06886806bc55\n.*created by cargo\b/;
/** The folder `cli.mjs tidy` moves a build folder into before it deletes it, beside its old place. */
export const TIDY_BOX = /^\.sb-tidy-.+-\d+$/;
