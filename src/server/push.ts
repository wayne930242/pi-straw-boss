import { createCipheriv, createECDH, createPrivateKey, createPublicKey, generateKeyPairSync, hkdfSync, type KeyObject, randomBytes, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Reply } from "../control.ts";
import { writeJson } from "./record.ts";
import { inTestRun, refuse } from "./testguard.ts";

// Notices to his paired phones while the page is shut (docs/how-it-works.md, "Your Mac is lent"): Web Push with node:crypto alone. A text is encrypted for the phone (RFC 8291, aes128gcm), so the push service passes on what it
// cannot read, and the request is signed with this computer's own key (RFC 8292, VAPID).
// `<state dir>/push.json` (mode 600) holds that key and the phones' subscriptions; both are made when a phone first asks, and neither is ever logged or answered, but for the public half. A subscription goes with its device's pairing.

const FILE = "push.json", SERVICE = "https://fcm.googleapis.com", TEXT_MAX = 3993, SLOW_MS = 20_000, SUBJECT = "https://github.com/wayne930242/pi-straw-boss";
interface Keys { p256dh: string; auth: string }
interface Sub { endpoint: string; keys: Keys; at: number }
interface File { v: 1; key: string; subs: Record<string, Sub> }
export type Transport = (url: URL, init: RequestInit) => Promise<Response>;

const decode = (text: string) => Buffer.from(text, "base64url");
const publicOf = (key: KeyObject): string => (({ x, y }) => Buffer.concat([Buffer.of(4), decode(x!), decode(y!)]).toString("base64url"))(createPublicKey(key).export({ format: "jwk" }));
/** `text` for the phone with these keys alone; `salt` and `own` are drawn anew but for the example of the RFC. */
export function encrypt(keys: Keys, text: string, salt = randomBytes(16), own?: Buffer): Buffer {
	if (Buffer.byteLength(text) > TEXT_MAX) throw new Error("the text is too long for a push");
	const dh = createECDH("prime256v1"), phone = decode(keys.p256dh);
	if (own) dh.setPrivateKey(own); else dh.generateKeys();
	const sender = dh.getPublicKey(), secret = hkdfSync("sha256", dh.computeSecret(phone), decode(keys.auth), Buffer.concat([Buffer.from("WebPush: info\0"), phone, sender]), 32);
	const derive = (name: string, size: number) => Buffer.from(hkdfSync("sha256", Buffer.from(secret), salt, `Content-Encoding: ${name}\0`, size));
	const cipher = createCipheriv("aes-128-gcm", derive("aes128gcm", 16), derive("nonce", 12));
	return Buffer.concat([salt, Buffer.of(0, 0, 16, 0, 65), sender, cipher.update(`${text}\x02`), cipher.final(), cipher.getAuthTag()]);
}
/** A subscription as a page sends it, or undefined: only Google's service, which Chrome on Android uses, and keys that work. */
function subOf(json: Record<string, unknown>, at: number): Sub | undefined {
	try {
		const url = new URL(String(json.endpoint)), { p256dh, auth } = json.keys as Keys;
		if (url.origin !== SERVICE || url.username || url.password || url.href.length > 2000 || decode(p256dh).length !== 65 || decode(auth).length !== 16) return undefined;
		encrypt({ p256dh, auth }, ""); // a point that is not on the curve throws
		return { endpoint: url.href, keys: { p256dh, auth }, at };
	} catch { return undefined; }
}

export interface PushDeps {
	stateDir: string; now(): number; log(event: string, facts: Record<string, string | number | boolean>): void;
	/** The ids of the devices that are paired now (devices.ts `Listed`); undefined while that is not known. */ paired(): readonly string[] | undefined;
	transport?: Transport;
}
export function createPush(d: PushDeps) {
	const path = join(d.stateDir, FILE);
	const read = (): File | undefined => { try { const f = JSON.parse(readFileSync(path, "utf8")) as File; return f?.v === 1 && typeof f.key === "string" && typeof f.subs === "object" && f.subs ? f : undefined; } catch { return undefined; } };
	const made = (): File => ({ v: 1, key: generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString(), subs: {} });
	/** A device by the start of its hash, as the list of devices names it. */
	const idOf = (device: string) => device.slice(0, 16);
	/** The file without the phones that are no longer paired. */
	const kept = (): File | undefined => {
		const f = read(), ids = d.paired();
		if (!f || !ids) return f;
		const subs = Object.fromEntries(Object.entries(f.subs).filter(([id]) => ids.includes(id)));
		if (Object.keys(subs).length === Object.keys(f.subs).length) return f;
		writeJson(path, { ...f, subs });
		return { ...f, subs };
	};
	const drop = (id: string) => { const f = read(); if (f?.subs[id]) { const { [id]: _gone, ...subs } = f.subs; writeJson(path, { ...f, subs }); } };
	const post: Transport = d.transport ?? ((url, init) => (inTestRun() ? refuse("a test may not send to a real push service", process.env) : fetch(url, init)));

	/** One phone: `sent`, `gone` (the service knows it no more), `refused` (it takes no such request, now or later), or `later`. */
	async function one(key: KeyObject, sub: Sub, text: string, ttlMs: number): Promise<"sent" | "gone" | "refused" | "later"> {
		const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url"), url = new URL(sub.endpoint);
		const claims = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: url.origin, exp: Math.floor(d.now() / 1000) + 3600, sub: SUBJECT })}`;
		const token = `${claims}.${sign("sha256", Buffer.from(claims), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
		const headers = { Authorization: `vapid t=${token}, k=${publicOf(key)}`, TTL: String(Math.max(0, Math.floor(ttlMs / 1000))), Urgency: "high", Topic: "loan", "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream" };
		try {
			const res = await post(url, { method: "POST", headers, body: new Uint8Array(encrypt(sub.keys, text)), redirect: "error", signal: AbortSignal.timeout(SLOW_MS) });
			await res.body?.cancel();
			return res.ok ? "sent" : res.status === 404 || res.status === 410 ? "gone" : res.status === 429 || res.status >= 500 ? "later" : "refused";
		} catch { return "later"; } // the words of the error may name the phone's address
	}

	return {
		/** `GET api/push`: the public key a phone subscribes with, and whether this one is subscribed. */
		read(device: string): Reply {
			let f = kept();
			if (!f) writeJson(path, (f = made()));
			return { status: 200, body: { key: publicOf(createPrivateKey(f.key)), on: f.subs[idOf(device)] !== undefined } };
		},
		on(device: string, json: Record<string, unknown>): Reply {
			const sub = subOf(json, d.now());
			if (!sub) return { status: 400, body: { error: "bad_request", reason: "This browser's push service is not one sb sends to." } };
			const f = kept() ?? made(), others = Object.entries(f.subs).filter(([, x]) => x.endpoint !== sub.endpoint); // a phone paired again is one phone
			writeJson(path, { ...f, subs: { ...Object.fromEntries(others), [idOf(device)]: sub } });
			return { status: 200, body: { on: true } };
		},
		off(device: string): Reply {
			drop(idOf(device));
			return { status: 200, body: { on: false } };
		},
		/** To every phone, or those named: the ones it did not reach and may yet. */
		async send(body: unknown, ttlMs: number, to?: readonly string[]): Promise<string[]> {
			const f = kept(), phones = Object.entries(f?.subs ?? {}).filter(([id]) => !to || to.includes(id));
			if (!f || !phones.length) return [];
			const key = createPrivateKey(f.key), text = JSON.stringify(body);
			const went = await Promise.all(phones.map(async ([id, sub]) => ({ id, sub, how: await one(key, sub, text, ttlMs) })));
			for (const { id, sub, how } of went) if (how === "gone" && read()?.subs[id]?.endpoint === sub.endpoint) drop(id);
			for (const how of new Set(went.map((w) => w.how))) d.log("push", { how, n: went.filter((w) => w.how === how).length });
			return went.filter((w) => w.how === "later").map((w) => w.id);
		},
	};
}
export type Push = ReturnType<typeof createPush>;
