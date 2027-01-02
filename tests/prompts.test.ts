// 2026-12-02: measured prompt sizes after adding final-head declarations and risk-based scheduling.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { type CarState, validateStateFields } from "../src/train/cars.ts";
import { acceptanceWord, KINDS } from "../src/train/spec.ts";
import { BLOCKED_NOTE, CALL_TOWER_DESCRIPTION, MAIN_CAP_HINT, SLIP_NOTE } from "../src/moments.ts";
import { strip } from "../src/trainswitch.ts";
import { PROMPT_DIR } from "./fakes.ts";
import { POOL_LINE } from "../src/briefing.ts";

// tower.md was 150 words; the rule for opening a main for unowned work (boss_open_main: no asking the boss, what to pass, once, report a failure) took it to 180.
// main.md was 150 words; renaming itself with boss_rename when its work turns to another task took it to 170.
// 0.22.0 to 185 for planning by planning.md before the first dispatch, with the boss's confirmation; 0.31.0 kept 185 when the confirmation gave way to asking only for decisions.
// 0.32.0 added the terse caveman-style rule for text agents read to every role prompt: main 210, tower 205, member 95, member-no-main 105.
// 0.32.1 added that a brief keeps its goal, context, reasons, scope, what others own, and acceptance check, and that an unsure reader restates or asks: +45 each.
// 0.40.0 (tower comms): tower 250 to 330 for tower_list and tower_send, the header every message opens with and what to do with its recipients, reporting back once, and closing the mains it opened;
// main 255 to 290 for reporting to the tower that opened it and waiting to be closed.
// Work board: main 285 to 335 for board_set (when to write, what stays out, it is no report); tower 328 to 360 for board_read and treating remote entries as a peer's report.
// Board auto-fill: main 335 to 350 (the board fills itself from the todo list and the name; board_set overrides it, `auto: true` hands it back).
// Tower comms: tower 360 to 380 for never forwarding a main's board items or todo text to an ally (T2 review F009).
// Merge of call timing (D19) and board auto-fill: main 458 (three call_tower points beside the board line), tower 380.
// Board clearing: main 458 to 484 (clear the board before stopping when work ends or is shelved; `board_set { clear: true }`; Done-when includes it).
// 2026-11-02 (a main edited prompts itself and stalled its chain): main dispatches work independent of its chain; +14 words, 13 cut from the board and rename lines (the tool states the 16-character limit), main stays 483 of 484.
// 2026-11-04 (hand-made worktrees scattered under ~/.local/share and hung children on the trust prompt): main names the worktree root; 484 to 500.
// 2026-11-05 (merge-train switch, src/trainswitch.ts): the budgets count the text a session gets, markers dropped, with the switch on and with it off. On, main gains the ledger folder ({{state}}/trains): 497 to 500; off it is 481.
// 2026-11-06 (seam bindings, docs/specs/2026-11-06-seam-bindings.md): with the train on, main.md carries the `## Seam bindings` block for the `integrating` and `deploying` skills (then pi-anchorloop's by name, since 2026-11-12 whichever declare the merge-train contract), 500 to 680 (off it stays 481);
// tower.md 380 to 390 for "the integrator answers the coordinator itself" (off it stays 371). A role that has its own on-budget is listed in ON_BUDGETS.
// 2026-11-07 (wait cards, docs/specs/2026-11-07-wait-cards.md, Prompts; shortened in the GUI review, GR-F012): tower.md +31 for "the boss is not an agent: write a wait for them in plain full sentences" (off 371 to 402, on 393 to 424); main.md +20 for the `wait_card` message and `secret_drop` (off 481 to 501, on 695 to 715). Budgets = measured.
// 2026-11-23 (lite main, docs/specs/2026-11-23-lite-main.md §1; measured): dispatch.md (77 words, until then a steer for a coordinator with a graph) folded into main.md once, with a todo before a worker and the cap of 4: main.md off 501 to 541.
// 2026-11-23 (D, review threads, docs/specs/2026-11-23-lite-b2-d-e-f.md §2.5; measured): main.md off 541 to 563.
// 2026-11-24 (capacity, docs/specs/2026-11-24-capacity.md, Prompts; boss 2026-11-24 「無人塔台值守和一般的 main agent 都應該把產能放在心上」; measured): main.md off 563 to 603, on 808 to 848 (dispatch up to the budget, an idle main takes its next work, a capacity notice is its own); tower.md off 468 to 492, on 538 to 562 (a capacity notice is an incident).
// 2026-11-24 (capacity review prompts-review F003; measured): tower.md off 492 to 500, on 562 to 570 (`device-silent-2h`, sb's escalation at 2 hours, goes to the boss).
// 2026-11-24 (capacity routing; field, MP Center box 2: three notices to the standing main and the tower over 2.5 h started nothing; measured): main.md off 603 to 617, on 848 to 862 (a notice on your work: dispatch now or say why, to whoever asked; sb's on the board); tower.md off 500 to 516, on 570 to 586 (`under` and `stale` reach the main from sb; `under-30m`, sb's at 30 min: ask that main).
// 2026-11-24 (no count cap, boss: only an unattended device caps workers, by points; measured): main.md stays 617/862 (the trust-prompt reason shortened to make room), planning.md 511/635 to 516/640.
// 2026-11-25 (idle wrap-up, docs/specs/2026-11-25-idle-wrap-up.md part 1; boss 2026-11-25; measured): main.md off 617 to 654, on 862 to 899 (done: every todo completed or deleted, a daily memory entry, then `boss_wrap`; never close the pane yourself).
// 2026-11-25 (boss questions asked by the main, same spec part 2; boss 2026-11-25; measured): main.md off 654 to 683, on 899 to 928 (`blocked` is for someone other than the boss; the boss's own decision: `ask_user_question`, or under auto mode `blocked`, back as `wait_returned`).
// 2026-11-26 (0.91.0, prompts delivered when needed, same spec part 2 as rewritten; boss 2026-11-25 「提示詞可以逐步交付」; measured): main.md off 683 to 617, on 928 to 862: the done line and `call_tower`'s line are 0.89.0's again (the wrap-up steps come with the nudge, the boss question is `call_tower`'s `boss`).
// 2026-11-26 (0.91.0 review F003, one way to ask again; measured): main.md off 617 to 618, on 862 to 863: a `wait_returned` wait is asked again with `call_tower` `boss`, not `ask_user_question`.
// 2026-11-26 (0.92.0, just-in-time prompts, docs/specs/2026-11-26-just-in-time-prompts.md; boss 2026-11-25 「提示詞可以逐步交付」, 2026-11-26 「只搬 sb 自己的」; measured): main.md off 618 to 388, on 863 to 620: the rules of one
// moment (a capacity notice, idle with ready todos, boss_pair's steps, boss_duty, board_set, call_tower's details, wait_card and wait_returned, the opened main's report, the car slip and its notices) moved to
// the notice, message, tool description, or result that arrives at that moment; main.md keeps the triggers.
// Its review RV-F001 (measured): main.md off 388 to 394, on 620 to 626: "Idle with ready todos: dispatch them." stays, since under auto mode with no capacity budget nothing else says it.
// Own-topic requests (2026-12-04), measured off/on: tower.md 588/658, tower-run.md 2689/3121.
const BUDGETS: Record<string, number> = { "main.md": 199, "tower.md": 605 /* tower dispatch D6 (2026-12-11; measured, +17): hand work as a pool item, scope not only repos, chatters take none, a decline or 15 minutes returns it */, "member.md": 140, "member-no-main.md": 150 };
// Its review fixes (SB-F001, F003, F005: the Approval line quotes words already given and asks only when they are missing, the tower reports nothing back on a forwarded slip): main.md 680 to 700, tower.md 390 to 395, integrator.md 320 to 340 (SB-F002 and F006: the deploy gate before `Merge`, a subagent briefed for one step).
// Train workers (docs/specs/2026-11-07-train-workers.md §13.1, task 8): tower.md on 424 to 471 (forward with `forward`, open a train with `role: "train"`, a car notice's `blocked`; off stays 402); main.md on 715 to 720 (Batch owner, Handoff route, Record and Approval say who schedules, who departs, who notifies, and where the boss's nod is quoted); integrator.md 340 to 380 and train.md ~450 have their own budgets below.
// Fix round of task 8 (prompts-review.md, TP-F001 to F018): budgets = measured: main.md on 720 to 725, tower.md on 471 to 469 (the resident tower forwards nothing), planning.md on 670 to 681 (the check command), integrator.md 380 to 412 (todo lifecycle, legacy trains), train.md 450 to 511 (holds, load and lock, the Record file, the metadata.sb keys).
// Fix round 2 (prompts-rereview.md TP2-F001 to F004): measured: main.md on 725 to 743 ({{cli}} check line), planning.md on 681 to 693, integrator.md 412 to 453 (todo fields and result, --accept none), train.md 511 to 520 (status, trainboard folder).
// Whole-batch fix round (batch-review.md TB-F001 to F009): measured: planning.md on 693 to 699 (absolute evidence paths), integrator.md 453 to 509 (sb reads apps.json and refuses, the todo goes in_progress before the call, the code's form, a car with no forward), train.md 520 to 542 (the version refusal, evidence short of the app's requirement, `round` of dropped).
// 0.81.6 (review HUR-F002, boss 2026-11-21: shared is a heads-up): measured: tower.md on 469 to 480 and off 402 to 417 (answer a shared call only on a clash); HUR2-F001 on 480 to 487 (the resident tower answers the integrator's train: block).
// 2026-11-23 (the tower's revive, docs/specs/2026-11-23-tower-revive.md §4): measured: tower.md on 487 to 508 and off 417 to 438 (a dead main whose work is not done comes back with boss_revive_main, and no new main opens for its sender).
// 2026-11-23 (the tower closes agent panes, docs/specs/2026-11-23-tower-close-panes.md §5): measured: tower.md on 508 to 538 and off 438 to 468 (close a main that handed over once its successor is live, whoever opened it; list and close dead agent panes).
// 2026-11-23 (lite main, as for BUDGETS above; measured): main.md on 743 to 786.
// 2026-11-23 (D, review threads, docs/specs/2026-11-23-lite-b2-d-e-f.md §2.5; measured): main.md on 786 to 808 (a reviewed change: boss_pair, both briefs, Thread: T<n>, relay nothing).
// 2026-11-27 (sb's subagent host; boss 「就算一般 agent 都可能臨時派一個不再 todo 上面的 agent 出去 scout」; measured): main.md on 626 to 631, off 394 to 399: "a quick scout needs none" (no todo).
// 2026-11-30 (one main per topic, docs/specs/2026-11-30-topic-mains.md; the boss: the tower decides topics; measured): tower.md on 586 to 610 and off 516 to 540 (route by topic, open with a topic, tower_topic widens);
// main.md on 316 to 324 and off 180 to 188 ("Topic: `boss_topic`; work outside it: `call_tower` `why: route`.").
// 2026-12-02 (the work pool, docs/specs/2026-12-02-todo-pool.md A9; measured): main.md on 324 to 335 and off 188 to 199 (hand work off to the pool, claim its offers); tower.md on 610 to 626 and off 540 to 556 (work items by `pool post`, `pool_waits` opens a main for the item).
// 2026-12-03 (offers by target, docs/specs/2026-12-02-todo-pool.md change log; boss 「是否能讓塔台判斷要把工作丟給誰」; measured): tower.md on 626 to 638 and off 556 to 568 (`pool_waits`: the covering main claims it,
// else boss_open_main `pool`; none fits: `pool unplaceable` with why).
// 2026-12-04 (a car's `needs:`, todo #254; measured): main.md on 355 to 360 (the slip key for a car that needs another app's deployed version).
const ON_BUDGETS: Record<string, number> = { "main.md": 375 /* 2026-12-11: board-link waits, measured integration-on words */, "tower.md": 675 /* tower dispatch D6 (2026-12-11; measured, +17) */ };
// 2026-11-08 (todo #125 task 5, TP-F004): `{{cli}}` is the command that runs cli.mjs.
// pool: the main's pool line, rendered only while the work pool is on (review F018).
// ticketClose: the integrator's close line, rendered at session start only when this session has the team_work tool.
// claims: the lead's daily line, only when that tool has the action.
const PLACEHOLDERS = new Set(["tab", "workspace", "main", "tower", "head", "dir", "state", "cli", "duty", "ticketClose", "claims", "pool"]);
const words = (text: string) => text.split(/\s+/).filter(Boolean).length;

test("towers decide a main's own topic request instead of handing it off", () => {
	for (const file of ["tower.md", "tower-run.md"]) assert.match(read(file), /change its own topic, use `tower_topic` for the requester or reply with the reason for refusing; never forward that request/i);
});

// Tower dispatch D6 (docs/specs/2026-12-11-tower-dispatch.md §9, C3): a tower no longer widens a topic to fit work; it offers by scope, chatters take none, and a main reads the dispatch clause only with the pool on.
test("towers hand work as pool items by scope and never widen a topic to fit work; main.md's dispatch clause is the pool's", () => {
	for (const file of ["tower.md", "tower-run.md"]) {
		assert.doesNotMatch(read(file), /widen a topic when routing new work/);
		assert.match(read(file), /chatters take (none|no dispatched work)/);
		assert.match(read(file), /scope, not only its repos, fits/);
		assert.match(read(file), /Usually prefer the clear owner; for unclear or split work, the project lead if present/);
	}
	assert.match(read("tower-run.md"), /never to fit work to it/);
	assert.match(read("tower-run.md"), /answer a `dispatch_returned` notice with the boss_open_main call it gives/);
	assert.match(POOL_LINE, /A tower's `kind=dispatch` offer: claim it only if your topic's scope fits, else return it with why \(not my scope: \.\.\.\); a text reply does not take it\./);
	assert.ok(!read("main.md").includes("kind=dispatch"), "only through {{pool}}, which renders while the pool is on");
});

test("the three prompts that keep clock times out of the resource lines name the one exception, a limit from outside (review F009)", () => {
	for (const file of ["planning.md", "tower.md", "tower-run.md"]) assert.match(readFileSync(`${PROMPT_DIR}/${file}`, "utf8").split("\n").find((l) => /resource lines|Shared machine or database/.test(l))!, /outside.*--at|--at.*outside/, file);
	for (const file of ["planning.md", "tower-run.md"]) assert.match(readFileSync(`${PROMPT_DIR}/${file}`, "utf8"), /ready.*`--after <entry>`/, file);
});

test("every role prompt stays within its word budget", () => {
	for (const [file, budget] of Object.entries(BUDGETS)) {
		for (const off of [false, true]) {
			const count = words(strip(readFileSync(`${PROMPT_DIR}/${file}`, "utf8"), off)), limit = off ? budget : (ON_BUDGETS[file] ?? budget);
			assert.ok(count > 10 && count <= limit, `${file} has ${count} words with integration ${off ? "off" : "on"} (budget ${limit})`);
		}
	}
});

test("every role prompt writes to agents terse but keeps what flips meaning", () => {
	for (const file of [...Object.keys(BUDGETS), "tower-run.md", "ally-run.md"]) {
		const text = readFileSync(`${PROMPT_DIR}/${file}`, "utf8");
		assert.ok(text.includes(["tower.md", "tower-run.md", "ally-run.md"].includes(file) ? "Write to agents tersely: point first; keep negations, numbers, paths, IDs and quotes verbatim; a brief carries goal, context, scope, others and acceptance." : "Write to agents by `agent-terse`."), file);
	}
});

test("prompts use only known placeholders and are plain English", () => {
	for (const file of readdirSync(PROMPT_DIR).filter((name) => name.endsWith(".md"))) {
		const text = readFileSync(`${PROMPT_DIR}/${file}`, "utf8");
		for (const [, name] of text.matchAll(/\{\{(\w+)\}\}/g)) assert.ok(PLACEHOLDERS.has(name!), `${file} uses {{${name}}}`);
		assert.doesNotMatch(text, /[^\x00-\x7F]/, `${file} has non-ASCII characters`);
	}
});

// worker.md came back in 2026-11-26 as the prompt of a main of kind worker opened for a teammate's device (docs/specs/2026-11-26-ally-workers.md), not the old dispatch rules.
test("the old worker prompt and apps-config moved: apps-config ships unchanged, and worker.md is the worker main's own", () => {
	assert.ok(readdirSync(PROMPT_DIR).includes("apps-config.md"));
	assert.match(readFileSync(`${PROMPT_DIR}/worker.md`, "utf8"), /## Kind: worker/);
	assert.match(readFileSync(`${PROMPT_DIR}/apps-config.md`, "utf8"), /^# Apps configuration/);
});

// The main reads planning.md for the plan and its anchors, as it reads apps-config.md when it splits work: a reference file, not system prompt.
// The boss confirms decisions, not the plan (2026-10-21): an unclear or architecture-contradicting requirement, and merge or deploy authorizations.
test("the main plans from planning.md: graph, todos with owners and blockedBy, shared anchors, and no confirmation of the plan", () => {
	const main = readFileSync(`${PROMPT_DIR}/main.md`, "utf8");
	assert.match(main, /\{\{dir\}\}\/planning\.md/);
	assert.doesNotMatch(main, /confirmation/);
	const plan = readFileSync(`${PROMPT_DIR}/planning.md`, "utf8");
	assert.match(plan, /^# Planning work/);
	for (const term of ["`coordinating` section 1", "`owner`", "`blockedBy`", "`check`: commands and verdicts", "`item` adds join anchors"]) assert.ok(plan.includes(term), term);
	assert.doesNotMatch(plan, /Start only on their confirmation/);
	assert.ok(plan.includes("Plan record: one todo per task. A quick scout needs no todo."));
	// 2026-11-23 (lite main): the graph is no longer a gate and the cap is main.md's: 670/699 to the measured 502/626.
	// 2026-11-24 (capacity, measured): 502/626 to 528/652: parallel up to the capacity budget, serialize only on a real dependency, `points` in the todo metadata.
	// Standalone checkpoint criteria and SHA-bound evidence: measured +44 words in both modes.
	// One main per topic, review round 4 (docs/specs/2026-11-30-topic-mains.md; measured): §5 says when sb refuses (once the tower records the topic) and what it does while the topic is provisional: 639/727 to 660/750.
	for (const off of [false, true]) assert.ok(words(strip(plan, off)) <= (off ? 660 : 750), `planning.md has ${words(strip(plan, off))} words with integration ${off ? "off" : "on"} including the worker brief`);
});

// D18 and D19 (docs/specs/2026-10-26-sb-backend.md, Decisions): coordination goes through the tower, and a main calls it at three points only. main.md goes from 332 to about 425 words for that rule; the "who owns it" clause of `blocked` takes it to about 445.
// 2026-11-02 audit: a worker that read "ask first" in its app's rules built the thing anyway; the brief's closing line now sends that case to caller_ping. The boss_status/boss_broadcast line went (the tools describe themselves) to keep main.md within 484.
test("main binds coordination and specifies worker entries and the result route", () => {
	const main = readFileSync(`${PROMPT_DIR}/main.md`, "utf8");
	assert.ok(main.includes("`coordinating` with {{dir}}/planning.md"));
	assert.doesNotMatch(main, /`coding` or `writing`/);
	assert.ok(!main.includes("entry skill"), "coordinating section 4 says it, and sb delivers that skill at the first dispatch");
	for (const term of ["a child calls `caller_ping` and stops", "answer with `subagent_resume`", "the boss's words quoted"]) assert.ok(read("planning.md").includes(term), term);
});

test("D19: the main calls the tower at three points only, routine progress stays on the board, and a milestone goes without a reply", () => {
	const main = readFileSync(`${PROMPT_DIR}/main.md`, "utf8");
	assert.ok(main.includes("Progress/incidents: todos only"));
	// sb lighter (2027-01-02): the three points stand in the tool every main carries, and main.md no longer repeats them.
	assert.match(CALL_TOWER_DESCRIPTION, /^Message your tower at three points only: why milestone \(.*shared \(.*blocked \(/); assert.ok(!main.includes("milestone ("));
	// 0.92.0 (just-in-time prompts): the heads-up and the reply flag are call_tower's own description, read at the call.
	for (const term of ["reply false unless needed", "a heads-up before you change anything outside your tab", "reply false; go ahead at once"]) assert.ok(CALL_TOWER_DESCRIPTION.includes(term), `call_tower names ${term}`);
	assert.doesNotMatch(main, /call_tower reaches the tower \(report coordination friction there\)/);
	for (const file of ["member.md", "member-no-main.md"]) assert.match(readFileSync(`${PROMPT_DIR}/${file}`, "utf8"), /`call_tower` and `why: blocked`/, `${file} reports friction as blocked`);
});

test("D19: the tower run reads why= from the header: milestone updates obligations, shared is a heads-up the tower answers only on a clash, naming the owner, blocked is routed, and nobody is asked for progress", () => {
	const run = readFileSync(`${PROMPT_DIR}/tower-run.md`, "utf8");
	for (const term of ["`why=`", "`milestone`", "`shared`", "`blocked`", "a heads-up, not a request for go", "else answer nothing", "owner", "Never ask mains for progress", "board_read"]) assert.ok(run.includes(term), `tower-run.md names ${term}`);
});

// Merge train, phase 1 (docs/specs/2026-10-30-merge-train.md): prompt-only. Budgets are unchanged; the new text displaced other words.
test("merge train: apps-config names the integration fields and points to the skill contract; the integrator follows the contract's skills and keeps only what is Straw Boss's", () => {
	const cfg = readFileSync(`${PROMPT_DIR}/apps-config.md`, "utf8");
	for (const term of ["`integration`", "`maxCars`", "`maxWaitMin`", "`base`", "`integrating`'s Project skill contract", "## Light checks", "## Load", "`why=blocked`"]) assert.ok(cfg.includes(term), `apps-config.md names ${term}`);
	const integrator = readFileSync(`${PROMPT_DIR}/integrator.md`, "utf8");
	assert.match(integrator, /^# Integrator/);
	for (const term of ["`integrating` skill", "`deploying` skill", "Seam bindings in your role prompt", "(the merge-train contract)", "quoting the refusal", "`why=blocked`", "{{dir}}/apps-config.md", "`<project>/<app>.json` in the `trains` folder your role prompt names", "integ <project>", "never rename again", "`coordinator` is a session id"]) assert.ok(integrator.includes(term), `integrator.md names ${term}`);
	assert.ok(!integrator.includes("<state dir>") && !integrator.includes("reserve") && !integrator.includes("~/.pi"), "integrator.md has no placeholder, undefined path, hard-coded agent folder, or reserve");
	assert.match(readFileSync(`${PROMPT_DIR}/main.md`, "utf8"), /Record: under `\{\{state\}\}\/trains\/<project>\//, "the role prompt names the ledger file");
	// The procedure (slip block, checks, departure, assembly, review, red handling, urgent lane, deploy, UAT) moved to the `integrating` and `deploying` skills (docs/specs/2026-11-06-seam-bindings.md maps every old line):
	// integrator.md went from 1200 to 289 words, and a rule that is back here is duplication.
	for (const gone of ["tested-on", "`train/<code>`", "nothing is force pushed", "`maxCars`", "fix-forward", "One train at a time per target", "a blank box means accepted", "(applied to a DB: no|<which>)"]) assert.ok(!integrator.includes(gone), `integrator.md no longer repeats ${gone}`);
	// 0.75.3 raised 510 to 530 (measured): the rule that a forward with `origin=remote:` covers only `strict` targets its device's boss granted, else blocked (R151-F006, boss 2026-11-12).
	// 0.77.3 raised 530 to 538 (measured): train_car's `car` is the slip's first ticket, and the slip's `car:` is the app (a coordinator wrote a ticket in car:).
	// 0.81.6 raised 538 to 544 (measured, review HUR-F001): the departure waits for the tower's answer, unlike a heads-up; a refusal means no train opened.
	// 2026-11-24 (capacity, measured): 544 to 599: aim for 2 or 3 cars that share no files within the skill's limits and each car's `departs`, a lone car waits for a second with a one-shot wake at `maxWaitMin` (prompts-review F005), a red gate drops the breaking car, never skip a gate.
	assert.match(integrator, /assembling.*`train clash`/i);
	assert.ok(words(integrator) <= 694 /* todo #254 (measured, +11): train check exit 3, a held car */, `integrator.md has ${words(integrator)} words`);
});

// Train stages (docs/specs/2026-11-05-train-stages.md, boss form 2026-11-05): one integrator carries a train through merge, deploy, and UAT; Straw Boss names the flow, never an environment.
test("train stages: apps-config declares stages and targets, the integrator verifies and announces through the bound seams, and the docs name the stage headings", () => {
	const cfg = readFileSync(`${PROMPT_DIR}/apps-config.md`, "utf8");
	for (const term of ["`stages`", "`merge` (the default, always first)", "`integration.maxTrains`", "`targets` maps a deploy target to `auto`", "only the boss sets it"]) assert.ok(cfg.includes(term), `apps-config.md names ${term}`);
	const integrator = readFileSync(`${PROMPT_DIR}/integrator.md`, "utf8");
	for (const file of ["integrator.md", "apps-config.md", "planning.md", "main.md"]) {
		const text = readFileSync(`${PROMPT_DIR}/${file}`, "utf8");
		assert.ok(!/\b(staging|production|prod)\b/i.test(text), `${file} names no environment`);
	}
	// The docs state the same contract and drift silently otherwise (review RV-F009).
	const docs = readFileSync(new URL("../docs/how-it-works.md", import.meta.url), "utf8");
	const spec = readFileSync(new URL("../docs/specs/2026-11-05-train-stages.md", import.meta.url), "utf8");
	for (const term of ["## Deploy", "## Deploy verify", "## Acceptance", "`integration.stages`", "`auto` target", "Seam bindings"]) assert.ok(docs.includes(term), `how-it-works.md names ${term}`);
	for (const term of ["deploy: <targets or none> | uat: <checkpoints path or none>", "## Deploy", "## Deploy verify", "## UAT", "`auto` or `strict`"]) assert.ok(spec.includes(term), `the spec names ${term}`);
	assert.ok(readFileSync(`${PROMPT_DIR}/planning.md`, "utf8").includes("a `human` anchor is this acceptance, not the train's"));
});

test("merge train: main hands cars to sb with why shared; the tower handles delivery failures", () => {
	const main = readFileSync(`${PROMPT_DIR}/main.md`, "utf8");
	for (const term of ["`integration`", "only integrators claim pre-dev branches", "never merge to base"]) assert.ok(main.includes(term), `main.md names ${term}`);
	assert.match(main, /Handoff route: `call_tower` `why: shared`; sb delivers slip to project integrator \(tower fallback; `coordinator` = sender's session ID\)/);
	assert.doesNotMatch(main, /tower forwards slip|Only blocked always wakes/);
	// 0.92.0 (just-in-time prompts): a slip's wait for the car notice is call_tower's result, the board's privacy and "not a report" board_set's description (tests/just-in-time.test.ts).
	assert.match(SLIP_NOTE, /On the integrator's receipt, not this forward, sb hands the slip's todo over/);
	// The sender's todo is sb's to move (docs/specs/2026-12-23-car-settle.md): no prompt asks a model to finish it.
	assert.match(main, /`then:` steps after landing need `handoff: <absolute path>`; else `then: none`\. sb moves the car's todo; duty accepts\..*ready/);
	assert.match(SLIP_NOTE, /duty owns acceptance.*ready work.*sb wraps naming car and head.*No reports/);
	assert.doesNotMatch(main, /finish the car todo|only landing remains/);
	assert.match(main, /To wrap, pool only `todo`-suggested waits/);
	const plan = readFileSync(`${PROMPT_DIR}/planning.md`, "utf8");
	for (const term of ["project skill's `## Acceptance`", "`accept:`", "`train check`"]) assert.ok(plan.includes(term), `planning.md names ${term}`);
	for (const file of ["tower.md", "tower-run.md"]) {
		const text = readFileSync(`${PROMPT_DIR}/${file}`, "utf8");
		for (const term of file === "tower.md" ? ["`integration`", "integrator", "boss_open_main"] : ["`integration`", "integrator", "boss_open_main", "integrator.md"]) assert.ok(text.includes(term), `${file} names ${term}`);
	}
	for (const off of [false, true]) assert.ok(words(strip(readFileSync(`${PROMPT_DIR}/tower.md`, "utf8"), off)) <= (off ? BUDGETS["tower.md"]! : ON_BUDGETS["tower.md"]!)); // offers by target (2026-12-03): +12/+12; the work pool (2026-12-02): +16/+16; topics: +24/+24; wait cards: +31; 0.81.6 shared heads-up: +15/+11; 2026-11-23 revive: +21/+21; 2026-11-23 close panes: +30/+30, see BUDGETS
	assert.ok(readFileSync(`${PROMPT_DIR}/tower.md`, "utf8").includes("finding with evidence"));
});

test("merge train: the integrator prompt carries no legacy own-merge exemption, and the tower answers its shared request instead of forwarding it back", () => {
	const integrator = readFileSync(`${PROMPT_DIR}/integrator.md`, "utf8");
	assert.ok(!integrator.includes("merge-triggered deploys") && !integrator.includes("no trainboard"), "the integrator has no legacy-train line");
	assert.ok(!readFileSync(`${PROMPT_DIR}/tower-run.md`, "utf8").includes("from the integrator itself, answer go or wait"));
	assert.ok(!readFileSync(`${PROMPT_DIR}/tower.md`, "utf8").includes("the integrator's own: go/wait"));
});

// 2026-11-02: a main carried a side task itself under the single-loop rule "carry bounded work in the session" and stalled its own chain.
test("the main dispatches work independent of its chain to a subagent in parallel", () => {
	// 0.80.x moved the line to the two graph addenda (docs/specs/2026-11-09-agent-kinds.md §2a); 0.83.0 folds the dispatch rules back into main.md once (docs/specs/2026-11-23-lite-main.md §1).
	const main = readFileSync(`${PROMPT_DIR}/main.md`, "utf8");
	assert.ok(main.includes("Dispatch: run `coordinating`"));
	for (const term of ["parallel writers in `~/.herdr/worktrees/<repo>/<branch>`", "one worker per app task", "- Capacity: no cap on an attended device (the boss watches); unattended: capacity budget from `board_read {only:\"capacity\"}`."]) assert.ok(read("planning.md").includes(term), term);
	// Boss 2026-11-24 (「本來就不該有上限，我自己盯。只有無人塔台要有點數上限」): no count caps a main's workers.
	for (const file of ["main.md", "planning.md"]) assert.doesNotMatch(readFileSync(`${PROMPT_DIR}/${file}`, "utf8"), /at most 4|else 4\)/, file);
});

// docs/specs/2026-11-06-seam-bindings.md: the `integrating` and `deploying` skills of the merge-train contract leave six seams open (references/seams.md) and read one `## Seam bindings` block from the session's instructions.
// The block lives in main.md, the system prompt of every main (a coordinator and the integrator alike, so a session holds one block), inside the integration markers; the tower runs no skill and holds none.
const SEAMS = ["Handoff route", "Batch owner", "Approval", "Record", "Escalation route", "Settings"];
test("seam bindings: main.md binds all six seams of the integrating skill, in one block that only the train-on prompt carries", () => {
	const raw = readFileSync(`${PROMPT_DIR}/main.md`, "utf8"), on = strip(raw, false), off = strip(raw, true);
	assert.equal(raw.match(/^## Seam bindings$/gm)?.length, 1, "main.md holds one Seam bindings heading");
	const block = on.slice(on.indexOf("## Seam bindings")), lines = block.split("\n").filter((line) => line.startsWith("- "));
	assert.deepEqual(lines.map((line) => line.slice(2, line.indexOf(":"))), [...SEAMS, "Risk rating"], "one line per seam, in the order of seams.md");
	for (const [seam, mechanism] of [["Handoff route", "`call_tower` `why: shared`"], ["Batch owner", "~/.herdr/worktrees/<repo>/train-<code>"], ["Approval", "quotes boss"], ["Record", "{{state}}/trains/<project>/"], ["Escalation route", "`why=blocked`"], ["Settings", "apps.json `integration`"]]) {
		assert.ok(lines.find((line) => line.startsWith(`- ${seam}:`))?.includes(mechanism!), `${seam} names ${mechanism}`);
	}
	assert.ok(on.includes("Follow `integrating` and `deploying`") && on.includes("naming the merge-train contract"), "main.md names the skills and blocks without them");
	assert.ok(!off.includes("Seam bindings") && !off.includes("merge-train contract") && !off.includes("train-<code>"), "with the train off no binding is left");
	// The block is the last text of the integration part: nothing of the always-on text may follow it inside the markers.
	assert.match(raw, /## Seam bindings\n(?:- .*\n){7}<!-- \/integration -->/);
	// Review SB-F001/F003: the coordinator quotes words already given and asks only when they are missing (an overnight train must not stall on a question); the integrator groups cars by the strict targets their auth covers and asks no one (TP-F008).
	const approval = lines.find((line) => line.startsWith("- Approval:"))!;
	assert.ok(approval.includes("Ask once naming missing approvals") && !approval.includes("no car names"), "Approval asks only when the words are missing");
	// SB-F002 is fixed in the skill (train step 4 gates `Merge` on the deploy steps; part of merge-train contract 1).
	// 2026-11-12: Straw Boss requires the contract, not a package. The READMEs name the merge train's need as the contract and leave who implements it to the guide.
	for (const readme of ["README.md", "README.zh-TW.md"]) assert.ok(/merge-train contract|合併火車契約/.test(readFileSync(readme, "utf8")) && !/needs \[pi-anchorloop\]|需要 \[pi-anchorloop\]/.test(readFileSync(readme, "utf8")), `${readme} names the contract and requires no skills package`);
	// SB-F004: only the headings `integrating` requires stop a departure.
	assert.ok(readFileSync(`${PROMPT_DIR}/apps-config.md`, "utf8").includes("When a required one is missing"), "apps-config.md requires only the required headings");
	for (const file of ["tower.md", "tower-run.md", "planning.md", "integrator.md", "apps-config.md"]) assert.ok(!readFileSync(`${PROMPT_DIR}/${file}`, "utf8").includes("## Seam bindings"), `${file} holds no second block`);
});

// docs/specs/2026-11-07-wait-cards.md, Prompts: a wait for the boss is a card the boss reads, not a terse line an agent reads.
test("wait cards: tower.md says the boss is not an agent, and the card's words are plain, full sentences in the language the brief names", () => {
	const tower = strip(readFileSync(`${PROMPT_DIR}/tower.md`, "utf8"), true);
	for (const term of ["The boss is not an agent: write a wait for them in plain full sentences, in the language your brief names, no shorthand, a ticket id only beside what it is."]) assert.ok(tower.includes(term), `tower.md names ${term}`);
	assert.ok(tower.indexOf("The boss is not an agent:") > tower.indexOf("Write to agents tersely:"), "after the terse line");
});

test("wait cards: tower-run.md records a boss wait as a card (fields, language, refusals, the press, no double notice), with the sandbox example, and the one-line rule is gone", () => {
	const run = readFileSync(`${PROMPT_DIR}/tower-run.md`, "utf8");
	assert.ok(!run.includes("write what they have to do in one line they can act on"), "the old one-line rule is replaced");
	for (const term of ["Record a wait for the boss as a card", "`type` (action", "choice when they pick", "secret when a session needs a secret from them", "`happened`", "`do`", "`url` or `command`", "`after`", "`options`", "`secret.name`", "never the value", "`from`", "the `[intercom from ...]` line", "or `self`", "the language your brief names (sb's locale)", "who has not followed the work", "A refusal lists what to fix. Fix every line and call again.", "The boss pressed", "chose", "declined", "A declined wait is over: tell the raiser what happens instead", "Do not send the raiser the same news yourself", "sandbox-staging", "tailscale"]) assert.ok(run.toLowerCase().includes(term.toLowerCase()), `tower-run.md names ${term}`);
});

// 2026-11-24 (capacity review prompts-review F003; measured): 896 to 936 (+40): a `capacity device-silent` notice goes to the tower of the workspace whose mains work with that device, else a wait for the boss; `device-silent-2h` is a wait for the boss.
// 2026-12-03 (offers by target; boss 「head tower 的最終手段是開一個 workspace and tower 來處理這個新工作」; measured): 936 to 969 (+33): a `pool_unplaceable` notice goes to the tower of a workspace whose mains cover the work, else a
// wait for the boss to open a workspace. Then (measured): 969 to 978 (+9): none fits, the last resort is `workspace_open` with the project's folder, why, and the item.
// 2026-12-29 (the boss or a tower wakes a parked main by hand; measured): 978 to 995 (+17): how the head finds and wakes one.
test("the head's morning ledger sweep stays within its measured 995-word prompt budget", () => {
	const head = readFileSync(`${PROMPT_DIR}/head-run.md`, "utf8");
	assert.match(head, /On the server's `ledger_sweep` notice only, call `ledger_sweep` once.*never ask the boss/);
	assert.ok(words(head) <= 995, `head-run.md has ${words(head)} words`);
});

test("wait cards: head-run.md and main.md say the same in their words", () => {
	const head = readFileSync(`${PROMPT_DIR}/head-run.md`, "utf8"), main = readFileSync(`${PROMPT_DIR}/main.md`, "utf8");
	for (const term of ["as a card", "in the language your brief names", "`from` is the tower's session id", "`restates`"]) assert.ok(head.includes(term), `head-run.md names ${term}`);
	// 0.92.0 (just-in-time prompts): the main reads it in call_tower's blocked result and in the wait_card message itself.
	assert.ok(!main.includes("`wait_card`") && BLOCKED_NOTE.includes("his answer comes as a wait_card message: act on it (it says when to call secret_drop)"));
});

// docs/specs/2026-11-16-wait-cards-flow.md (Rules): a wait card is asked again only through `boss_wait_ask`, whose dialog sb draws; the resident tower (tower.md) has no such tool and keeps its rule.
test("wait cards asked again: main.md, tower-run.md, and head-run.md name boss_wait_ask and its limits; tower.md does not", () => {
	const main = read("main.md"), run = read("tower-run.md"), head = read("head-run.md");
	// A1 (boss 2026-12-06, replacing AR-D3 of docs/specs/2026-11-21-auto-return.md): a parked wait stays open for the boss when auto mode ends, shown with the others as one list; nobody asks it again.
	assert.ok(!main.includes("boss_wait_ask") && BLOCKED_NOTE.includes("Ask him again about it only with boss_wait_ask."), "main.md: call_tower's blocked result since 0.92.0"); // 0.91.0 review F003: one way to ask again (wait_returned's own text names call_tower boss)
	assert.ok(run.includes("- Never ask the boss yourself (no questions, robot_hand, focus changes), except `boss_wait_ask` for cards in your memory while the boss is at this pane: sb draws the card, you never word it. Its press also reaches you as an event: act once, then resolve the wait. A wait of yours parked under auto mode stays open for him when it ends: do not record it again. A card is settled by the main that raised it when he answered elsewhere; you read that in a notice. Finished pool work is closed by its holder (`pool done` with `why`), never by a card for the boss. A decision only the boss can make goes in the handoff note as above."), "tower-run.md");
	assert.ok(head.includes("call `boss_auto` with `on: true`; it switches at once, so tell the boss it is on.") && head.includes("Its end shows him every parked card again, open, as one list (the page's return panel, `/boss wait`): tell him once that they wait there, never card by card."), "head-run.md (AR-D1, A1)");
	assert.ok(head.includes("When he is at this pane and says he is back, or asks what waits, show the open cards with `boss_wait_ask` (no ids: every card) instead of listing them in text."), "head-run.md");
	assert.ok(!read("tower.md").includes("boss_wait_ask") && read("tower.md").includes("Never ask the boss (no questions, robot_hand, focus changes)"), "the resident tower has no such tool");
});

// docs/specs/2026-11-07-train-workers.md §13.1 and §15 row 8: the train is a worker of its own, acceptance happens before loading, and the sb server sends every car notice.
const SEAMS7 = [...SEAMS, "Step runner"];
const read = (file: string) => readFileSync(`${PROMPT_DIR}/${file}`, "utf8");
const D13_WORD = acceptanceWord({ car: "<ticket>", what: "<what>", where: "<where>" });
// train.md: ~450 words on (it is the train's system prompt, whole inside the integration markers), nothing off (the role is refused at the open); integrator.md 340 to 412.
// 0.80.17 (sb friction A7, A8): train.md 543 to 625, measured: `load` is the skill's, never a manifest note's; git answers before a merge or land fails on a tool error; a train that merges nothing ends with a failed land. Review F005: 625 to 632 (the tower or integrator runs `train end` once the session is gone).
// Held trains (todo #255, 2026-12-04): train.md 675 to 695, measured: the `hold` kind, and that a hold step in progress alone frees a maxTrains place.
// Stacked trains (docs/specs/2026-12-11-stacked-trains.md S8): train.md 695 to 760, measured: the overlap line's stacked variant (`spec.stack`, the re-cut as a run step, no pre-dev push before it, a broken round starts a new one).
test("train workers: train.md and integrator.md stay within their budgets, on and off", () => {
	const train = read("train.md");
	assert.ok(words(strip(train, false)) > 300 && words(strip(train, false)) <= 760, `train.md has ${words(strip(train, false))} words on`);
	assert.equal(words(strip(train, true)), 0, "train.md is empty with the train off");
	assert.ok(words(read("integrator.md")) > 300 && words(read("integrator.md")) <= 694, `integrator.md has ${words(read("integrator.md"))} words`);
});

test("stacked trains: train.md says when to stack, the re-cut as a run step, no pre-dev push before it, and that a broken round starts a new one", () => {
	const train = strip(read("train.md"), false);
	for (const term of ["`overlap: 1`", "`spec.stack`", "`spec.recut.from`", "a `run` check that fetches the base and merges its tip `--no-ff`", "push nothing to `pre-dev/<code>` before the re-cut", "`result.head`, `onto`, `tree`", "gates stand on `same`", "A broken round", "starts a new round"]) assert.ok(train.includes(term), `train.md names ${term}`);
	const cfg = read("apps-config.md");
	for (const term of ["`integration.overlap`", "`integration.recutIgnore`", "authority keys once `sb config` classifies keys", "squashes or rebases"]) assert.ok(cfg.includes(term), `apps-config.md names ${term}`);
});

test("train workers: train.md ends with its own block of the seven seams in the order of seams.md, and main.md binds risk rating", () => {
	const train = strip(read("train.md"), false);
	assert.equal(train.match(/^## Seam bindings$/gm)?.length, 1);
	const block = train.slice(train.indexOf("## Seam bindings")), lines = block.split("\n").filter((line) => line.startsWith("- "));
	assert.deepEqual(lines.map((line) => line.slice(2, line.indexOf(":"))), SEAMS7);
	assert.match(train.trimEnd(), /## Seam bindings\n(?:- .*\n){6}- [^\n]*$/, "the seven lines are the end of the prompt");
	for (const [seam, mechanism] of [["Handoff route", "`train_car`"], ["Batch owner", "~/.herdr/worktrees/<repo>/train-<code>"], ["Escalation route", "`call_tower`"], ["Settings", "`train:`"], ["Step runner", "`MonitorCreate` described `train <code> #<id> <kind>`"]]) assert.ok(lines.find((line) => line.startsWith(`- ${seam}:`))?.includes(mechanism!), `${seam} names ${mechanism}`);
	const main = strip(read("main.md"), false), mainLines = main.slice(main.indexOf("## Seam bindings")).split("\n").filter((line) => line.startsWith("- "));
	assert.equal(mainLines.length, 7);
	const at = (seam: string) => mainLines.find((line) => line.startsWith(`- ${seam}:`))!;
	assert.ok(at("Batch owner").includes("one integrator per project schedules; sb opens each departed `train`"));
	assert.ok(at("Record").includes("under `{{state}}/trains/<project>/`") && at("Record").includes("integrator owns `<app>.json`; train owns `<app>/<code>.json`"), "Record names the index and the per-train files, both under trains/");
	assert.match(at("Handoff route"), /`then:`.*sb moves the car's todo/);
	assert.ok(at("Approval").includes("`accept` for acceptance"), "the boss's nod on acceptance is quoted in accept");
});

test("train workers: train.md names every kind of the closed set, the checks before push, merge and deploy, and the way a step runs", () => {
	const train = read("train.md");
	for (const kind of KINDS) assert.ok(train.includes(`\`${kind}\``) || new RegExp(`\\b${kind}\\b`).test(train), `train.md names ${kind}`);
	assert.doesNotMatch(train, /\b(e2e|uat)\b[^.]*\bkind\b/i);
	assert.ok(train.includes(`Step kinds: ${KINDS.map((kind) => `\`${kind}\``).join(", ")}.`), "train.md lists exactly the closed set of kinds");
	for (const term of ["metadata.sb", "`integrating`", "`deploying`", "`MonitorCreate`", "train <code> #<id> <kind>", "round", "void", "rollback", "`land`", "`blocked`", "`shared`", "`milestone`", "never renamed"]) assert.ok(train.includes(term), `train.md names ${term}`);
	assert.match(train, /declares `holds` \(`lane: <app>` from `assemble` to `full-check`; `target: <name>` from `deploy` to `deploy-verify`\) and, on a `run` check, `load` and `lock` as `## Load` says/, "a step declares holds, load and lock");
	for (const key of ["`v`: 1", "`project`", "`app`", "`train`", "`round`", "`kind`", "`name`", "`spec`"]) assert.ok(train.includes(key), `train.md lists the metadata.sb key ${key}`);
	for (const term of ["`blocked` with reply false for what needs a person, then end", "delivered or escalated", "{{state}}/trains/<project>/<app>/<code>.json", "`car-<n>.json`"]) assert.ok(train.includes(term), `train.md names ${term}`);
	assert.ok(train.includes("quoting the refusal") && read("integrator.md").includes("quoting the refusal"), "both hand sb's refusal to the tower in their blocked line");
});

test("train workers: no uat stage and no UAT page in the integrator or the train; both state D13's refusal with its word; neither tells a coordinator a car's fate, both set it with train_car", () => {
	for (const file of ["integrator.md", "train.md"]) {
		const text = read(file);
		assert.doesNotMatch(text, /`uat`|UAT page|accepted in UAT|\bshow_doc\b/, `${file} has no uat stage or page`);
		const bare = text.replace(D13_WORD, "").replace("A car that asks it for UAT, e2e, or any acceptance", "").replace("You never wait on a person and run no UAT, e2e, or acceptance.", "").replace("list a uat stage", "");
		assert.doesNotMatch(bare, /\buat\b/i, `${file} runs no uat stage, backticked or not`);
		assert.doesNotMatch(text, /tower_reply|tower_send|tell (?:the|a|each) coordinator|notify (?:the|a|each) coordinator/i, `${file} has no way to tell a coordinator by itself`);
		assert.ok(text.includes(D13_WORD), `${file} states D13's word`);
		assert.ok(text.includes("`train_car`"), `${file} names train_car`);
		assert.ok(text.includes("never send a slip's sender a notice yourself"), `${file} sends no notice`);
		assert.doesNotMatch(text, /\bintercom\b/i, `${file} answers no coordinator by intercom`);
	}
	const integrator = read("integrator.md");
	assert.ok(integrator.includes("equal the forward's `fwd-from`"), "the coordinator is the forward's fwd-from, not the header's sender");
	assert.ok(integrator.includes("One `train` todo per forming train (`metadata.sb`, `v`: 1") && integrator.includes("`in_progress` first (sb holds it until each `received` notice is told) and only then the manifest's call. sb completes it at the open. Still open: `completed` with `result`"), "the train todo's lifecycle: it ends at the departure (docs/specs/2026-12-23-car-settle.md), by the integrator's own call where the ledger cannot do it");
	assert.ok(integrator.includes("sb sends the releaser each landing from the cars' records; add only holds"));
	for (const term of ["`received`", "`returned`", "`train check`", "`--accept <evidence>`", "`departs`", "`integration.maxTrains`", "`strict`", "`train:`", "`why: shared`", "`metadata.sb`", "you do not supervise it", "idle"]) assert.ok(integrator.includes(term), `integrator.md names ${term}`);
	for (const state of ["`landed`", "`dropped`", "`returned`"]) assert.ok(read("train.md").includes(state), `train.md names ${state}`);
});

test("train workers: planning, apps-config, main and the tower prompts say the new flow", () => {
	const plan = read("planning.md"), cfg = read("apps-config.md"), main = read("main.md");
	for (const term of ["`integration.accept`", "`## Acceptance`", "the boss's nod", "`--accept <file> --app-accept <integration.accept> --slip <slip>`", "a `human` anchor is this acceptance, not the train's"]) assert.ok(plan.includes(term), `planning.md names ${term}`);
	assert.doesNotMatch(plan, /train's UAT|checkpoints file/);
	for (const term of ["`integration.maxTrains`", "default 3", "`integration.accept`", "then optionally `deploy`"]) assert.ok(cfg.includes(term), `apps-config.md names ${term}`);
	assert.doesNotMatch(cfg, /"uat"|`uat`/, "apps-config.md has no uat stage");
	assert.doesNotMatch(main, /\bUAT\b/);
	for (const file of ["tower.md", "tower-run.md"]) {
		const text = read(file);
		for (const term of ["`role: \"train\"`", "manifest", "`train:` block", "`blocked`"]) assert.ok(text.includes(term), `${file} names ${term}`);
	}
	// Direct delivery leaves the run only the fallback, including when the direct switch is off.
	const run = strip(read("tower-run.md"), false);
	assert.match(run, /`shared` car slip fallback.*teammate's device.*ally run only; never forward it locally/);
	assert.match(run, /Otherwise, in this run use `boss_open_main \{role: "integrator", request: <verbatim slip>, sender: <session id>\}`; omit project/);
	assert.match(run, /project's sole integrator as your main outside both main limits/);
	assert.match(run, /names kept integrators, open nothing.*`tower_reply \{to: <named app integrator>, message: <verbatim slip>, forward: <event id>\}`/);
	assert.match(run, /Only sb stamps the sender; `tower_send` cannot reach an integrator/);
	assert.doesNotMatch(run, /boss_duty/);
	assert.match(run, /sb notifies the coordinator; relay nothing back/);
	assert.match(run, /tell the sender why with `tower_reply \{to: <sender>, slip: <event id>, message\}`/);
	const off = strip(read("tower-run.md"), true);
	assert.match(off, /`car:` block.*`tower_reply \{to: <sender>, slip: <event id>, message: "integration is off on this computer"\}`.*open no main/);
	// Check every example, not just the first correct one: a refusal goes to the sender, never to the integrator.
	for (const [reply] of `${run}\n${off}`.matchAll(/`tower_reply \{[^`]+\}`/g)) {
		if (reply.includes("to: <named app integrator>")) {
			assert.doesNotMatch(reply, /\b(?:slip|event):/);
			assert.match(reply, /\bforward: <event id>/);
		}
		if (reply.includes("to: <sender>")) {
			assert.doesNotMatch(reply, /\b(?:forward|event):/);
			assert.match(reply, /\bslip: <event id>/);
		}
	}
	// An ally run has the same door for a slip of a main it opened, and no other way to an integrator.
	const ally = read("ally-run.md");
	assert.match(ally, /`worker:`.*[Oo]pen nothing.*0\.135 or newer.*`pool post \{device, worker\}`/);
	assert.ok(ally.includes("A car slip from a main you opened") && ally.includes("`role: \"integrator\"`") && ally.includes("A request to open an integrator gets none"), "ally-run.md sends a slip of its main through the door and opens no integrator otherwise");
	assert.ok(run.includes("answer the integrator with `tower_reply`: the train's session id, or the refusal"), "the integrator hears the train's open");
	assert.ok(read("tower.md").includes("needs the tower runs (`towerRuns.enabled`)") && !read("tower.md").includes("`forward:"), "the resident tower forwards nothing");
	assert.ok(read("tower-run.md").includes("once per code") && read("tower-run.md").includes("two opened mains"), "tower-run.md opens one train per code, outside the two");
	assert.ok(read("tower-run.md").includes("car notice") && read("tower-run.md").includes("coordinator that is gone"), "tower-run.md routes the sb server's blocked about a car notice");
	// Issue #13: the integrator's session hands the tower a `returned` notice the sb server lost (carwait.ts), and the run passes it on.
	assert.ok(read("tower-run.md").includes("One from an integrator about a `returned` notice sb cannot confirm carries the notice: when that coordinator is live, send it the notice with `tower_reply` (`to`: its session id)"), "tower-run.md passes on a returned notice the integrator hands it");
});

test("train workers: no prompt of the train flow names an environment", () => {
	for (const file of ["integrator.md", "train.md", "tower.md", "apps-config.md", "planning.md", "main.md"]) assert.ok(!/\b(staging|production|prod)\b/i.test(read(file)), `${file} names no environment`);
	const run = read("tower-run.md"), blocks = [...run.matchAll(/<!-- integration -->([\s\S]*?)<!-- \/integration -->/g)].map((m) => m[1]).join("\n");
	assert.ok(!/\b(staging|production|prod)\b/i.test(blocks), "the integration text of tower-run.md names no environment");
});

test("train workers: the train todo's fields and result, the cli placeholder, the receipt's none, and the trainboard folder (TP2-F001, F003, F004)", () => {
	const integrator = read("integrator.md"), train = read("train.md"), main = read("main.md"), planning = read("planning.md");
	for (const key of ["`v`: 1", "`project`", "`app`", "`train`", "`spec.cars`", "`result`", "`outcome: passed`", "`session`", "`refusal`"]) assert.ok(integrator.includes(key), `integrator.md names ${key} of the train todo`);
	assert.ok(main.includes("`{{cli}}` commands: `train check --accept <evidence|none> --app-accept <integration.accept> --slip <slip>`; `train status`"), "main.md runs train check and status through {{cli}}");
	assert.ok(train.includes("{{cli}} train status"), "train.md runs train status through {{cli}}");
	assert.ok(!/\{\{cli\}\}/.test(integrator) && !/\{\{cli\}\}/.test(planning), "raw-read prompts carry no placeholder");
	assert.ok(/main prompt/.test(integrator) && /main prompt/.test(planning), "integrator and planning point to the main prompt's command");
	assert.ok(integrator.includes("`none`") && integrator.includes("accept: none"), "integrator's receipt covers --accept none");
	assert.ok(train.includes("{{state}}/trainboard/<project>/<code>/"), "train.md names its trainboard folder");
});

// TB-F006: the fields a prompt names for a car state are the fields `train_car` requires (a prompt that left out `round` of `dropped` sent a model into a refusal it could not foresee).
test("train workers: every state a prompt names with fields names exactly the fields validateStateFields requires", () => {
	const seen = new Set<string>();
	for (const file of ["train.md", "integrator.md"]) {
		for (const [, state, list] of read(file).matchAll(/`(received|returned|dropped|landed)` \(((?:`[a-z]+`(?:, )?)+)\)/g)) {
			const named = [...list!.matchAll(/`([a-z]+)`/g)].map((m) => m[1]!).sort();
			const needed = validateStateFields(state as CarState, {}).map((r) => /needs (\w+)$/.exec(r)![1]!).sort();
			assert.deepEqual(named, needed, `${file}: ${state} names ${named.join(", ")}, train_car requires ${needed.join(", ")}`);
			seen.add(`${file} ${state}`);
		}
	}
	// Car fates (boss W45): the integrator ends a car it received once its train is gone, so it names dropped and landed with their fields too.
	assert.deepEqual([...seen].sort(), ["integrator.md dropped", "integrator.md landed", "integrator.md received", "train.md dropped", "train.md landed"]);
});

test("TB-F006, F008, F009: the prompts give the code's form, the todo order, absolute evidence paths, the version refusal and the car with no forward", () => {
	const integrator = read("integrator.md"), train = read("train.md");
	for (const term of ["`YYYY-MM-DD-<letters>`", "`in_progress` first", "(absolute paths)", "sb refuses your `train` todos while either does not declare the contract", "A slip with no forward cannot be received"]) assert.ok(integrator.includes(term), `integrator.md names ${term}`);
	assert.ok(train.includes("sb refuses your `todo` and `MonitorCreate` calls while either does not declare the contract"), "train.md says the contract is sb's check, not the model's");
	assert.ok(strip(read("planning.md"), false).includes("absolute paths in `accept:` and `evidence`"), "the coordinator writes absolute paths");
});

// Box ↔ Mac waits (docs/specs/2026-11-21-box-mac-waits.md §6, §9 anchor 10): one clause each, inside the budgets above.
test("box-mac waits: main.md blocks with waitsOn and names standing, tower-run.md forwards waitsOn and binds by default, ally-run.md escalates, standing.md watches with boss_watch", () => {
	const main = read("main.md"), run = read("tower-run.md"), ally = read("ally-run.md"), standing = read("standing.md"), tower = read("tower.md");
	assert.ok(main.includes('todo `waitsOn`') && !main.includes('waitsOn {device') && CALL_TOWER_DESCRIPTION.includes("a teammate device: waitsOn") && !main.includes("`standing`"), "main.md: call_tower's and boss_duty's descriptions since 0.92.0");
	assert.ok(run.includes("A device's answer never enters a tower run") && run.includes("leaving `reply` out binds the one main") && run.includes("Use `reply: false` only for a pure notice"), "tower-run.md");
	for (const off of [false, true]) {
		const role = strip(run, off);
		assert.match(role, /`waits-on=` fallback.*before `tower_done`.*`tower_send \{message, waitsOn: \{event: <id>\}\}`.*`\[event id: <id>\]`.*`tower_reply \{to: <raiser>, event: <id>, message\}`/);
		assert.match(role, /Never forward a wait withdrawn by `waits-cancel=yes`/);
	}
	assert.ok(!run.includes("A teammate's device never answers you"), "the old rule is gone");
	assert.ok(ally.includes("call `ally_escalate` once per item") && ally.includes("\"Mains here\""), "ally-run.md");
	assert.ok(standing.includes("Watch with `boss_watch` (`quiet`, `idle`, `until`), not by polling") && !/watchdog|\{\{cli\}\} watch/.test(standing), "standing.md");
	assert.ok(tower.includes("A `waits-on=` blocked needs a tower run"), "tower.md");
});

test("D9 (0.81.3): standing.md says the workspace's link waits come to the standing main, answered with linkWait or taken to the boss with why blocked; the tower's prompts gain no clause to answer them", () => {
	const standing = read("standing.md");
	assert.ok(standing.includes("Answer this workspace's `kind=link_wait`") && standing.includes("with `call_tower` `linkWait`") && standing.includes("what the boss should decide: `escalated` with `why: blocked`"), "standing.md");
	for (const file of ["tower.md", "tower-run.md"]) assert.ok(!read(file).includes("linkWait"), `${file} does not answer link waits`);
});

test("D13 (0.81.3): one clause each says a device's standing main is reached with tower_send standing, and that its questions and notices come to the standing main as link waits", () => {
	assert.ok(read("standing.md").includes("and a device's standing questions, notices and approvals for the boss"), "standing.md");
	assert.ok(read("tower-run.md").includes("For the device's standing main instead of its tower, add `standing: \"question\"` (bound as above) or `standing: \"notice\"`."), "tower-run.md");
	assert.ok(read("ally-run.md").includes("(`standing: \"notice\"` tells its standing main instead)"), "ally-run.md");
});

// D14 (docs/specs/2026-11-21-box-mac-waits.md §15; boss: 「代理人什麼都能核准，除非他覺得應該問我」): the standing main may approve a teammate's card for its boss and escalates only what the boss should decide; a tower run marks the
// boss-only cards and never quotes a delegate's answer as the boss's.
test("D14: standing.md lets the standing main approve anything as the boss's delegate and escalate the rest; tower-run.md marks bossOnly and keeps the delegate's words apart from the boss's", () => {
	assert.ok(read("standing.md").includes("As the boss's delegate you may approve anything (`done`); what the boss should decide: `escalated` with `why: blocked`."), "standing.md");
	const on = strip(read("tower-run.md"), false), off = strip(read("tower-run.md"), true);
	assert.ok(on.includes("Add `bossOnly: true` when only the boss may decide it (a strict train target's auth or approval, a credential, a team join)."), "tower-run.md bossOnly");
	assert.ok(on.includes("its answer comes as a server notice in the delegate's words, not the boss's; act on it as the card's answer and never quote it as the boss's (not as `auth`)."), "tower-run.md the delegate's words");
	assert.ok(off.includes("Add `bossOnly: true` when only the boss may decide it (a credential, a team join).") && off.includes("never quote it as the boss's. One it does not approve"), "with the train off the clause names no train");
});

// Capacity (docs/specs/2026-11-24-capacity.md, Prompts): every role that can act on idle capacity says so.
test("capacity: main and planning dispatch up to the budget, standing and towers treat capacity notices as incidents, the integrator batches cars", () => {
	const read = (f: string) => readFileSync(`${PROMPT_DIR}/${f}`, "utf8");
	for (const [file, terms] of [
		["main.md", ["{{dir}}/planning.md"]], // 0.92.0: idle and a capacity notice come with the nudge and the notice (tests/just-in-time.test.ts)
		["planning.md", ["capacity budget", "`points`"]],
		["standing.md", ["A `capacity_notice` is your incident", "`under`", "`stale`", "`quota`", "`device-silent`"]],
		["tower.md", ["A `capacity` notice is an incident"]],
		["tower-run.md", ["A `capacity` notice from the sb server", "is an incident, not a report"]],
		["train.md", ["spec.recut.from", "Deploy verify"]],
		["integrator.md", ["risk: {tier, declared, signals, bumped?}", "retake", "one-shot wake at `maxWaitMin`", "A red gate drops the car that broke it; never skip a gate"]],
	] as const) for (const term of terms) assert.ok(read(file).includes(term), `${file} names ${term}`);
});

// Review prompts-review F003: a device-silent notice reaches the head tower (an ally device has no workspace), which routes it; the 2-hour escalation is sb's own notice, not a prompt's timer.
test("capacity: the head routes device-silent to the workspace that works with the device, and every prompt leaves the 2 hours to sb's device-silent-2h", () => {
	const read = (f: string) => readFileSync(`${PROMPT_DIR}/${f}`, "utf8");
	assert.ok(read("head-run.md").includes("A `capacity device-silent` notice: `tower_send` it to the tower of the workspace whose mains work with that device (`board_read` remote shows teams and devices), else record a wait for the boss; `device-silent-2h` needs the boss: record a wait for him."), "head-run.md");
	for (const file of ["head-run.md", "tower-run.md", "tower.md", "standing.md"]) {
		assert.ok(read(file).includes("`device-silent-2h`"), `${file} names device-silent-2h`);
		assert.doesNotMatch(read(file), /past 2 hours/, `${file} keeps no timer of its own`);
	}
});

// Capacity routing (field, MP Center box 2, 2026-11-24): sb tells `under` and `stale` to the main itself; the main dispatches or says why; the standing main asks a main still under at its next notice
// and escalates to its tower when no dispatch follows; the towers act on sb's `under-30m`; nobody keeps a timer beyond sb's notices.
test("capacity routing: the main answers its own notice, the standing main asks on the next one and escalates, the towers take sb's under-30m", () => {
	const read = (f: string) => readFileSync(`${PROMPT_DIR}/${f}`, "utf8");
	assert.ok(MAIN_CAP_HINT.includes("your work: claim from the pool, dispatch your ready work, or say why not (blocked, shared files, the boss) in your todos"), "the notice to the main itself (0.92.0; main.md no longer says it)");
	assert.ok(read("standing.md").includes("a main still under at your next notice (`under-30m` too): ask it to dispatch or say why, then `call_tower` `why: blocked` naming it if no dispatch follows; no timer of your own"), "standing.md");
	for (const file of ["tower.md", "tower-run.md"]) {
		assert.ok(read(file).includes("`under-30m`"), `${file} names under-30m`);
		assert.doesNotMatch(read(file), /send `under` and `stale` to the main/, `${file} relays no notice sb told the main itself`);
	}
});

test("tower-run.md: a fork's open is the tower's to repeat, and its source never keeps or works the moved todos (2026-12-04)", () => {
	const run = readFileSync(`${PROMPT_DIR}/tower-run.md`, "utf8");
	assert.ok(run.includes("Never tell a fork's source to keep or work the moved todos: they are held in the fork's move file, off its list."));
	assert.ok(run.includes("A refused open names its cause: fix that and open it again"));
	assert.ok(!run.includes("anchorloop"));
});
