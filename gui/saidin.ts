import { getLocale } from "./paraglide/runtime.js";

// What a compiled message is in the built page (scripts/messages-short.ts): its two languages, and one shared choice between them. Without it each of the page's 2,000 messages carries the choice as code of its own.

type Options = { locale?: "en" | "zh-TW" };
const pick = <T>(en: T, zh: T, o?: Options): T => ((o?.locale ?? getLocale()) === "zh-TW" ? zh : en);
/** A message without inputs. */
export const said = (en: string, zh: string) => (_?: object, o?: Options) => pick(en, zh, o);
/** A message with inputs, each language a function of them. */
export const told = <I>(en: (i: I) => string, zh: (i: I) => string) => (i: I, o?: Options) => pick(en, zh, o)(i);
