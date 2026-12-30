import { m } from "./sentences.ts";

// What stopped an agent, in plain words: the kinds a provider's raw error falls into, first match first (a context that is too long also says "limit", and a used-up quota comes as a 429). An error of no known kind says only that it stopped.

const KINDS: [RegExp, title: () => string, todo: () => string][] = [
	[/context.{0,20}(length|window|limit)|prompt is too long|too many tokens|maximum context/i, m.ade_err_long, m.ade_do_long],
	[/\b401\b|\b403\b|unauthori[sz]ed|authenticat|invalid.{0,12}(api.?key|token)|(api.?key|token).{0,20}(expired|invalid|missing)/i, m.ade_err_login, m.ade_do_login],
	[/\b429\b|\b402\b|rate.?limit|usage limit|quota|credit balance|billing/i, m.ade_err_limit, m.ade_do],
	[/\b529\b|\b50[0234]\b|overloaded|service unavailable|bad gateway/i, m.ade_err_busy, m.ade_do],
	[/fetch failed|network|socket|ECONN|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|timed? ?out|connection/i, m.ade_err_net, m.ade_do_net],
];
export function plainError(raw = ""): { title: string; todo: string } {
	const [, title, todo] = KINDS.find(([says]) => says.test(raw)) ?? [undefined, m.ade_err_other, m.ade_do];
	return { title: title(), todo: todo() };
}
