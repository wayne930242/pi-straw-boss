import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { El, page, sessionGlobals } from "./fake-dom.ts";
import type { Answer } from "../gui/post.ts";

// Two composers of one session on one page: Dashboard's comms stay mounted under Zen, and Zen's session for company under Dashboard. They hold one draft and one send (zen-review-2-F002).
sessionGlobals();
const kept = new Map<string, string>();
let refuse = false;
const guard = <T>(use: () => T) => { if (refuse) throw new Error("denied"); return use(); };
Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: { getItem: (k: string) => guard(() => kept.get(k) ?? null), setItem: (k: string, v: string) => guard(() => void kept.set(k, v)), removeItem: (k: string) => guard(() => void kept.delete(k)) } });
const { liftDraft, mountComposer, uploading } = await import("../gui/composer.ts");
const { m } = await import("../gui/paraglide/messages.js");
const { begunIn } = await import("../gui/kept.ts");

const unit = { name: "billing-main", control: true, live: true, mark: "idle" as const, online: true };
const settle = () => new Promise((done) => setImmediate(done));
let files: { name: string; land(status?: number): Promise<unknown> }[] = [];
let posts: { from: string; action: string; body: Record<string, unknown>; reply(status: number, body?: Record<string, unknown>): Promise<unknown> }[] = [];
function composer(from: string, key = "s") {
	const root = new El("div");
	page.body.append(root);
	const c = mountComposer(root as never, key, (action, body) => new Promise<Answer>((done) => void posts.push({ from, action, body, reply: (status, answer = {}) => (done({ ok: status < 400, status, body: answer as Answer["body"] }), settle()) })), (file) => new Promise<Answer>((done) => void files.push({ name: file.name, land: (status = 200) => (done({ ok: status < 400, status, body: (status < 400 ? { path: `/up/${file.name}` } : { reason: "The disk is full." }) as Answer["body"] }), settle()) })));
	c.update(unit);
	const box = c.box as unknown as El;
	return { root, box, take: c.takeQueue, sending: c.sending, attach: (...names: string[]) => root.querySelector("form")!.bubble("drop", { dataTransfer: { files: names.map((name) => ({ name, size: 1 })) } }), note: () => root.querySelector(".cmp-note")!.textContent, typed: (text: string) => { box.value = text; box.selectionStart = box.selectionEnd = text.length; box.bubble("input"); }, enter: () => box.bubble("keydown", { key: "Enter" }) };
}
beforeEach(() => {
	page.body.replaceChildren();
	kept.clear();
	[posts, files, refuse] = [[], [], false];
});

test("a message sent from one is gone from the other, whichever was there first, and Enter there sends nothing", async () => {
	const zen = composer("zen"), other = composer("zen", "another session");
	zen.typed("deploy it to production now");
	const dash = composer("dash");
	assert.equal(dash.box.value, "deploy it to production now");
	dash.enter();
	zen.enter();
	assert.deepEqual(posts.map((p) => [p.from, p.body.text]), [["dash", "deploy it to production now"]], "a send on its way is both composers'");
	await posts[0]!.reply(200);
	assert.deepEqual([dash.box.value, zen.box.value, kept.get("sb-draft:s"), zen.note()], ["", "", undefined, ""]);
	zen.enter();
	assert.equal(posts.length, 1);
	zen.typed("and the other way");
	zen.enter();
	await posts[1]!.reply(200);
	assert.deepEqual([dash.box.value, zen.box.value], ["", ""]);
	assert.equal(other.box.value, "", "another session's box is its own");
});

test("a send into a tab that is closing says so in the page's words and leaves what he typed, in the box and in the draft that waking it takes along", async () => {
	const shut = { error: "closing", reason: "the server's own words" }, words = "look at the export first", ade = composer("ade");
	ade.typed(words), ade.enter();
	await posts[0]!.reply(409, shut);
	assert.deepEqual([ade.note(), ade.box.value, kept.get("sb-draft:s")], [m.refuse_closing(), words, words]);
	ade.enter(), ade.root.remove();
	await posts[1]!.reply(409, shut);
	const back = composer("ade");
	assert.deepEqual([back.note(), back.box.value], [m.refuse_closing(), words], "also when he was elsewhere at the answer");
});

test("what is typed in one is in the other, so nothing longer is overwritten; what is typed during a send stays, once", async () => {
	const zen = composer("zen"), dash = composer("dash");
	zen.typed("ok");
	dash.typed("ok\nok, and the second half");
	assert.equal(zen.box.value, "ok\nok, and the second half");
	dash.typed("ok");
	dash.enter();
	zen.typed("ok\nok, one more");
	await posts[0]!.reply(200);
	assert.deepEqual([zen.box.value, dash.box.value, kept.get("sb-draft:s")], ["ok, one more", "ok, one more", "ok, one more"], "the sent words leave once, not once for each box");
});

test("a refusal keeps the words in both, each says why, and a route that left settles the one that stayed", async () => {
	const zen = composer("zen"), dash = composer("dash");
	dash.typed("hello");
	dash.enter();
	await posts[0]!.reply(409, { reason: "It waits on a dialog." });
	assert.deepEqual([zen.box.value, dash.box.value, zen.note(), dash.note()], ["hello", "hello", "It waits on a dialog.", "It waits on a dialog."]);
	dash.enter();
	dash.root.remove(); // Dashboard went to another route before the answer
	await posts[1]!.reply(200);
	assert.deepEqual([zen.box.value, kept.get("sb-draft:s")], ["", undefined]);
});

test("a storage that refuses: each box keeps its text, and the two still hold one draft", async () => {
	refuse = true;
	const zen = composer("zen");
	zen.typed("kept in the box only");
	const dash = composer("dash");
	assert.deepEqual([zen.box.value, dash.box.value], ["kept in the box only", "kept in the box only"]);
	dash.enter();
	await posts[0]!.reply(504);
	assert.deepEqual([zen.box.value, dash.box.value], ["kept in the box only", "kept in the box only"], "not confirmed: the words stay");
	dash.enter();
	await posts[1]!.reply(200);
	assert.deepEqual([zen.box.value, dash.box.value], ["", ""]);
});

test("the queue taken back from one is in both, also when the one that asked has gone", async () => {
	const zen = composer("zen"), dash = composer("dash");
	zen.typed("draft");
	void dash.take();
	await posts[0]!.reply(200, { text: "queued" });
	assert.deepEqual([zen.box.value, dash.box.value, kept.get("sb-draft:s")], ["queued\n\ndraft", "queued\n\ndraft", "queued\n\ndraft"]);
	assert.equal(dash.note(), m.edit_taken());
	void dash.take();
	dash.root.remove();
	await posts[1]!.reply(200, { text: "more" });
	assert.deepEqual([zen.box.value, kept.get("sb-draft:s")], ["more\n\nqueued\n\ndraft", "more\n\nqueued\n\ndraft"]);
});

test("a stored file's path joins the draft as it is now, wherever he is by then: what he typed since stays, in the box and in the store (zen-review-3-F001)", async () => {
	for (const stays of [false, true]) { // the composer it was attached in left the page, or is Dashboard's under Zen
		page.body.replaceChildren();
		[kept.clear(), files.length = 0];
		const dash = composer("dash");
		dash.typed("please look at");
		dash.attach("log.txt");
		if (!stays) dash.root.remove();
		const next = composer("next");
		next.box.focus();
		next.typed("please look at the ledger rounding");
		await files[0]!.land();
		assert.equal(next.box.value, "please look at the ledger rounding /up/log.txt ");
		assert.equal(kept.get("sb-draft:s"), next.box.value);
		assert.equal(next.box.selectionStart, next.box.value.length, "the cursor is after the path");
		if (stays) assert.equal(dash.box.value, next.box.value);
	}
	page.body.replaceChildren();
	const gone = composer("gone");
	gone.attach("alone.txt");
	gone.root.remove();
	await files.at(-1)!.land();
	assert.equal(composer("back").box.value, "please look at the ledger rounding /up/log.txt /up/alone.txt ", "with no composer there, the next one has it");
});

test("a message sent before its file landed stays sent, and the path alone is left; one that lands during the send comes after the sent words, wherever the cursor is (zen-review-3-F001)", async () => {
	const dash = composer("dash");
	dash.typed("deploy it now");
	dash.attach("log.txt", "more.txt");
	dash.root.remove();
	const next = composer("next");
	next.enter();
	next.box.selectionStart = next.box.selectionEnd = 6;
	await files[0]!.land();
	assert.equal(next.box.value, "deploy it now /up/log.txt ");
	await posts[0]!.reply(200);
	assert.deepEqual([next.box.value.trim(), next.note()], ["/up/log.txt", ""]);
	next.typed("");
	await files[1]!.land();
	assert.deepEqual([next.box.value, kept.get("sb-draft:s")], ["/up/more.txt ", "/up/more.txt "]);
	assert.equal(posts.length, 1);
});

test("each file is in both boxes as it lands: a send takes the path along, and a switch between two files loses none; a refusal is said where he is (zen-review-3-F001)", async () => {
	const zen = composer("zen"), dash = composer("dash");
	dash.typed("read this");
	dash.attach("a.txt", "b.txt", "c.txt");
	await files[0]!.land();
	assert.deepEqual([zen.box.value, dash.box.value, kept.get("sb-draft:s")], Array(3).fill("read this /up/a.txt "));
	zen.box.focus();
	zen.typed("read this /up/a.txt now");
	await files[1]!.land();
	assert.equal(zen.box.value, "read this /up/a.txt now /up/b.txt ");
	dash.root.remove();
	await files[2]!.land(500);
	assert.equal(zen.note(), "The disk is full.");
	zen.enter();
	await posts[0]!.reply(200);
	assert.deepEqual([posts[0]!.body.text, zen.box.value, kept.get("sb-draft:s")], ["read this /up/a.txt now /up/b.txt ", "", undefined]);
});

test("a file that lands never replaces the words he has selected: its path comes after them (zen-review-4-F004)", async () => {
	const dash = composer("dash");
	dash.typed("please look at the ledger rounding");
	dash.attach("a.txt", "b.txt");
	dash.box.focus();
	[dash.box.selectionStart, dash.box.selectionEnd] = [0, 6];
	await files[0]!.land();
	const all = "please /up/a.txt look at the ledger rounding";
	assert.equal(dash.box.value, all);
	[dash.box.selectionStart, dash.box.selectionEnd] = [0, all.length];
	await files[1]!.land();
	assert.equal(dash.box.value, "please /up/a.txt look at the ledger rounding /up/b.txt ");
	assert.equal(dash.box.selectionStart, all.length + 11, "the cursor is after the path");
});

test("an upload is said in every box of its session, one opened meanwhile too, and so is its refusal; its end takes back only its own words (zen-review-4-F005)", async () => {
	const dash = composer("dash"), early = composer("early"), other = composer("other", "another session");
	dash.attach("a.txt", "b.txt");
	const zen = composer("zen"), notes = () => [dash.note(), early.note(), zen.note()];
	assert.deepEqual([notes(), other.note()], [Array(3).fill(m.uploading()), ""]);
	await files[0]!.land();
	await files[1]!.land(500);
	assert.deepEqual([notes(), other.note()], [Array(3).fill("The disk is full."), ""]);
	dash.attach("c.txt");
	zen.typed("go");
	zen.enter();
	await posts[0]!.reply(409, { reason: "It waits on a dialog." });
	await files[2]!.land();
	assert.deepEqual(notes(), Array(3).fill("It waits on a dialog."), "the send's refusal stays");
	dash.attach("d.txt");
	await files[3]!.land();
	assert.deepEqual(notes(), ["", "", ""]);
});

test("a file on its way holds a new build and the box it goes to; its end leaves an open confirm as it is", async () => {
	const dash = composer("dash");
	dash.attach("a.txt");
	assert.deepEqual([uploading(), dash.sending()], [true, true]);
	dash.typed("/quit");
	dash.enter();
	assert.match(dash.note(), /quit/);
	await files[0]!.land();
	assert.deepEqual([uploading(), dash.sending(), posts.length], [false, false, 0]);
	assert.match(dash.note(), /quit/, "the question is still there to answer");
});

test("a Stop answered late does not free the box from a send begun after it", async () => {
	const zen = composer("zen"), dash = composer("dash");
	dash.root.querySelector(".cmp-stop")!.click();
	dash.root.querySelector(".cmp-yes")!.click();
	zen.typed("go on");
	zen.enter();
	await posts[0]!.reply(200);
	dash.enter();
	assert.deepEqual(posts.map((p) => p.action), ["keys", "input"], "one send, not two");
	await posts[1]!.reply(200);
	assert.equal(dash.sending(), false);
});

test("words that move to another box leave the ones on their way behind, until their answer", async () => {
	const a = composer("a");
	a.typed("sent");
	a.enter();
	assert.equal(liftDraft("s"), "", "nothing is his to move");
	a.typed("sent\nand more");
	assert.deepEqual([liftDraft("s"), a.box.value], ["and more", "sent"]);
	await posts[0]!.reply(200);
	assert.deepEqual([a.box.value, kept.get("sb-draft:s")], ["", undefined]);
	a.typed("all of it");
	assert.deepEqual([liftDraft("s"), a.box.value, kept.get("sb-draft:s")], ["all of it", "", undefined]);
});

test("a tick box ticked and unticked holds nothing begun; a tick taken from a box that came ticked does (zen-review-3-F003)", () => {
	const root = new El("div"), tick = Object.assign(new El("input"), { type: "checkbox", checked: true, defaultChecked: false });
	root.append(tick);
	page.body.append(root);
	const held = begunIn(root as never);
	tick.bubble("input");
	assert.equal(held(), true);
	tick.checked = false;
	tick.bubble("input");
	assert.equal(held(), false);
	tick.defaultChecked = true;
	assert.equal(held(), true);
});
