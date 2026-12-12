import type { JoinView, Prefill } from "../src/link/admin.ts";
import { h } from "./dom.ts";
import { countdown } from "./linkmodel.ts";
import { folderPicker } from "./picker.ts";
import { m } from "./sentences.ts";
import { type Act, button } from "./teamactions.ts";

interface Detector { detect(source: HTMLVideoElement): Promise<{ rawValue: string }[]> }
type DetectorClass = new (options: { formats: string[] }) => Detector;
// SAFETY: BarcodeDetector is optional and not in the DOM typings. Pasting also works without it.
const detectorClass = () => (globalThis as unknown as { BarcodeDetector?: DetectorClass }).BarcodeDetector;

/** Create and Join each keep their own inputs and picker for the life of the page. */
function fields() {
	const label = h("input", { type: "text", maxlength: "40", "aria-label": m.link_label() }), share = h("select", { "aria-label": m.link_share() });
	share.append(new Option(m.link_share_status_long(), "status"), new Option(m.link_share_presence_long(), "presence"));
	let project = "";
	const pick = folderPicker({}, (path) => (project = path), () => {});
	const controls = [h("label", null, m.link_label(), label), h("label", null, m.link_share(), share), h("p", null, m.link_project_pick()), pick.el];
	const name = () => label.value.trim() ? { label: label.value.trim() } : {};
	return { label, share, pick, controls, name, get project() { return project; } };
}

export function teamForms(act: Act, status: HTMLElement) {
	const relayIn = h("input", { type: "url", "aria-label": m.link_relay() }), tokenIn = h("input", { type: "password", autocomplete: "off", "aria-label": m.link_token() });
	const submit = (text: string, send: () => ReturnType<Act>, success: (body: Record<string, unknown>) => void) => {
		const go = h("button", { type: "button", class: "go" }, text);
		go.onclick = () => {
			go.disabled = true;
			void send().then((r) => { go.disabled = false; if (r.ok) success(r.body); });
		};
		return go;
	};
	const create = fields();
	const createGo = submit(m.link_create_go(), () => act("create", { relay: relayIn.value.trim(), token: tokenIn.value.trim(), project: create.project, share: create.share.value, ...create.name() }), (body) => {
		tokenIn.value = ""; // a team token works once
		status.textContent = m.link_created({ name: String(body.name) });
		createBox.open = false;
	});
	const createBox = h("details", { class: "link-form" }, h("summary", null, m.link_create_title()), h("p", null, m.link_create_help()), h("label", null, m.link_relay(), relayIn), h("label", null, m.link_token(), tokenIn), ...create.controls, createGo);

	const pasteIn = h("textarea", { rows: "3", placeholder: "strawlink1:…", "aria-label": m.link_paste() });
	const join = fields(), joinProgress = h("div", { class: "link-join-progress" });
	const useProject = async () => { if (join.project) await act("join-project", { project: join.project, share: join.share.value }); };
	const useFolder = button(m.link_use_folder(), useProject, "go");
	const joinGo = submit(m.link_join_go(), () => act("join-start", { text: pasteIn.value.trim(), ...join.name() }), useProject);
	const scanBox = h("div", { class: "link-scan", hidden: "" });
	let stopScan: (() => void) | undefined;
	const scan = button(m.link_scan(), async () => {
		const Detector = detectorClass();
		if (!Detector || !navigator.mediaDevices?.getUserMedia) return;
		if (stopScan) return stopScan();
		const video = h("video", { playsinline: "", muted: "", "aria-label": m.link_scan() });
		try {
			const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
			const detector = new Detector({ formats: ["qr_code"] });
			video.srcObject = stream;
			await video.play();
			scanBox.hidden = false;
			scanBox.replaceChildren(video);
			const timer = setInterval(() => void detector.detect(video).then((found) => {
				const text = found.map((f) => f.rawValue).find((v) => v.trim().startsWith("strawlink1:"));
				if (text) (stopScan?.(), (pasteIn.value = text.trim()));
			}, () => {}), 300);
			stopScan = () => {
				clearInterval(timer);
				for (const track of stream.getTracks()) track.stop();
				scanBox.hidden = true;
				scanBox.replaceChildren();
				stopScan = undefined;
			};
		} catch (error) { status.textContent = m.link_camera_failed({ reason: (error as Error).message }); }
	});
	scan.hidden = !detectorClass();
	const joinBox = h("details", { class: "link-form" }, h("summary", null, m.link_join_title()), h("p", null, m.link_join_help()), pasteIn, scan, scanBox, ...join.controls, joinGo, joinProgress);
	const drawJoin = (j: JoinView | undefined) => {
		if (!j) return void joinProgress.replaceChildren();
		const rows = [];
		if (j.state === "failed") rows.push(h("p", { class: "link-warn" }, j.error ?? ""));
		else if (j.state === "done") rows.push(h("p", null, m.link_join_done()));
		else {
			rows.push(h("p", null, m.link_join_words()), h("p", { class: "link-bigwords" }, j.words.join(" ")), h("p", null, j.pinned ? m.link_join_waiting_pinned() : m.link_join_waiting({ time: countdown(j.expires - Date.now()) })));
			if (j.needsProject) rows.push(h("p", null, m.link_join_need_project()), useFolder);
			else rows.push(h("p", null, m.link_join_project_set()));
		}
		if (j.state !== "done") rows.push(button(m.link_join_cancel(), () => act("join-cancel")));
		joinProgress.replaceChildren(...rows);
	};
	const prefill = (p: Prefill) => {
		const joining = p.kind === "join", target = joining ? join : create;
		if (joining && p.text) pasteIn.value = p.text;
		if (!joining && p.relay) relayIn.value = p.relay;
		if (p.project) void target.pick.picker.go(p.project);
		if (p.label) target.label.value = p.label;
		if (p.share) target.share.value = p.share;
		(joining ? joinBox : createBox).open = true;
		status.textContent = m.link_prefilled({ reason: p.reason });
	};
	const defaults = (label: string, relay?: string) => {
		if (!relayIn.value && relay) relayIn.value = relay;
		join.label.placeholder = create.label.placeholder = label;
	};
	return { createBox, joinBox, drawJoin, prefill, defaults };
}
