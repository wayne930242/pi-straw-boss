import type { ServerResponse } from "node:http";
import { constants, createBrotliCompress, createGzip } from "node:zlib";

// How a page's event stream goes out. A paired device reads it over Tailscale or Wi-Fi, so it is compressed as one long stream: a change of the net repeats most of
// what went before, and Brotli's 4 MB window finds it again (measured 2026-12-27 on a busy net: 6.6 MB a minute became 0.2 MB). Each event is flushed, so it arrives at once.

type Coder = ReturnType<typeof createBrotliCompress> | ReturnType<typeof createGzip>;
/** A page with this much still waiting is behind: it gets no further picture until it has caught up (guireadings.ts). */
export const BEHIND_BYTES = 256 * 1024;

export function createWire(limit = BEHIND_BYTES) {
	const coders = new Map<ServerResponse, Coder>();
	const close = (res: ServerResponse) => {
		const coder = coders.get(res);
		coders.delete(res);
		coder?.unpipe(res);
		coder?.destroy();
	};
	return {
		/** Compresses the stream when the browser takes it; the headers to send with it. */
		open(res: ServerResponse, accept: string | string[] | undefined): Record<string, string> {
			const names = String(accept ?? "").toLowerCase().split(",").filter((s) => !/;\s*q=0(\.0*)?\s*$/.test(s)).map((s) => s.split(";")[0]!.trim());
			const coding = names.includes("br") ? "br" : names.includes("gzip") ? "gzip" : undefined;
			if (!coding) return {};
			const coder = coding === "br"
				? createBrotliCompress({ flush: constants.BROTLI_OPERATION_FLUSH, params: { [constants.BROTLI_PARAM_QUALITY]: 3, [constants.BROTLI_PARAM_LGWIN]: 22 } })
				: createGzip({ flush: constants.Z_SYNC_FLUSH });
			coders.set(res, coder);
			coder.on("error", () => { close(res); res.end(); }); // the page connects again
			coder.pipe(res);
			return { "content-encoding": coding, vary: "Accept-Encoding" };
		},
		write: (res: ServerResponse, text: string) => void (coders.get(res) ?? res).write(text),
		behind(res: ServerResponse): boolean {
			const coder = coders.get(res);
			return res.writableLength + (coder ? coder.writableLength + coder.readableLength : 0) > limit;
		},
		/** The stream is over: nothing is written to it any more. */
		close,
	};
}
