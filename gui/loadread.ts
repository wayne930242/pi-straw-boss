import type { LoadedReply } from "../src/contracts/loaded.ts";
import { post } from "./post.ts";
import { m } from "./sentences.ts";

export const usageShare = (n: number, window: number) => n > 0 && n * 100 < window ? m.load_less() : `${Math.round(n / window * 100)}%`;
export async function readLoaded(key: string, id?: string): Promise<LoadedReply | undefined> {
	const r = await post(`loaded/${encodeURIComponent(key)}`, { id });
	if (r.ok) return r.body as unknown as LoadedReply;
}
