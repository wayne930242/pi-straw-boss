/** Folders a build, a test run or a package manager makes again. Names that also hold kept work (`out`, `.cache`, `test-results`) are left out. `cli.mjs tidy` (server/tidy.ts) deletes by this list. */
const MADE = new Set("node_modules dist build target coverage .next .nuxt .svelte-kit .astro .angular .quasar .turbo .vite .parcel-cache .gradle storybook-static __pycache__ .pytest_cache .mypy_cache .ruff_cache".split(" "));
const PROJECT = /\.(cs|fs|vb)proj$/, LOCK = /^((uv|poetry|pdm)\.lock|Pipfile\.lock)$/;
/** Names that are a build's only beside the file it is made from. */
export const BESIDE = new Map([["bin", PROJECT], ["obj", PROJECT], [".venv", LOCK], ["venv", LOCK]]);
export const isBuildName = (name: string) => MADE.has(name) || BESIDE.has(name);
