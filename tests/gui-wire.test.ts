import assert from "node:assert/strict";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { createBrotliDecompress, createGunzip } from "node:zlib";
import { createWire } from "../src/server/guiwire.ts";
import { createGuiReadings } from "../src/server/guireadings.ts";
import type { Net } from "../src/net.ts";
import { until } from "./fakes.ts";

// A phone's stream over Tailscale or Wi-Fi: compressed as one stream, and never more behind than one picture (boss 2026-12-27: 「經常卡在連線中」).

const net = (n: number) => ({ bases: [], pool: [], note: `${n} ${"x".repeat(3000)}` }) as unknown as Net;

for (const [accept, coding, open] of [["gzip, deflate, br", "br", createBrotliDecompress], ["gzip", "gzip", createGunzip]] as const) test(`${coding}: each event arrives whole at once, and pictures much alike cost little`, async () => {
	const res = new PassThrough() as unknown as ServerResponse, wire = createWire(), out = open();
	let sent = 0, text = "";
	assert.deepEqual(wire.open(res, accept), { "content-encoding": coding, vary: "Accept-Encoding" });
	(res as unknown as PassThrough).on("data", (b: Buffer) => { sent += b.length; out.write(b); });
	out.setEncoding("utf8").on("data", (s: string) => void (text += s));
	const picture = Array.from({ length: 4000 }, (_, i) => (i * 2654435761 % 4294967296).toString(36)).join(" "), raw = 20 * picture.length;
	for (let i = 0; i < 20; i++) {
		wire.write(res, `data: ${i} ${picture}\n\n`);
		await until(() => text.endsWith(`${i} ${picture}\n\n`), `event ${i} with nothing sent after it`);
	}
	if (coding === "br") assert.ok(sent < raw / 10, `${sent} of ${raw} bytes`);
	wire.close(res);
});
test("a browser that names no coding gets the plain stream", () => {
	const res = new PassThrough() as unknown as ServerResponse, wire = createWire();
	assert.deepEqual(wire.open(res, undefined), {});
	wire.write(res, "data: a\n\n");
	assert.equal(String((res as unknown as PassThrough).read()), "data: a\n\n");
});
test("a page whose line is full gets no more pictures, and the newest one whole once it has caught up, also when nothing changed since", () => {
	const res = new ServerResponse(new IncomingMessage(new Socket())), frames: { event?: string; data: string }[] = [];
	let behind = false;
	const readings = createGuiReadings((_to, data, event) => void frames.push({ data, ...(event ? { event } : {}) }), () => behind);
	readings.attach(res, true, true);
	readings.publish(net(1)); readings.publish(net(2));
	assert.deepEqual(frames.map((f) => f.event), [undefined, "delta"]);
	behind = true;
	for (let i = 3; i < 9; i++) readings.publish(net(i));
	assert.equal(frames.length, 2, "nothing is piled up");
	behind = false;
	readings.publish(net(8));
	assert.deepEqual([frames.length, frames[2]!.event, JSON.parse(frames[2]!.data)], [3, undefined, net(8)]);
	readings.publish(net(9));
	assert.equal(frames[3]!.event, "delta", "and changes again from there");
});
test("behind counts what waits before and after the compressor", async () => {
	const wire = createWire(1000), slow = new PassThrough({ highWaterMark: 1 }) as unknown as ServerResponse;
	wire.open(slow, undefined);
	assert.equal(wire.behind(slow), false);
	wire.write(slow, "x".repeat(5000));
	assert.equal(wire.behind(slow), true);
});
