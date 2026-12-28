import assert from "node:assert/strict";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { sameCargo } from "../src/server/carkeep.ts";
import { gateDeps, type GateFile, runGate } from "../src/server/traingate.ts";
import { writeBoard, writeEnd, type Writer } from "../src/train/board.ts";
import { plainCar, stateLine, validateCarFile, wholeCar } from "../src/train/cars.ts";
import { validateStep } from "../src/train/spec.ts";
import { buildBoard, freezeStep, type Row, stepFile } from "../src/trainboard.ts";
import { frozenText, specHash } from "../src/trainguard.ts";
import { carWorld, type CarWorld, COORD, git, INTEG, repo, TRAIN } from "./train-car-rig.ts";
import { trainCar } from "../src/traincar.ts";
import { cleanup, forwardEntry, rig } from "./train-guard-rig.ts";
import { CODE, type Json, result, runCheck, sb, slip } from "./train-fixtures.ts";

const worlds: CarWorld[] = [];
afterEach(() => { worlds.splice(0).forEach(w => w.done()); cleanup(); });
const version = "4.2.0-beta.3", project = "acme", app = "web";
const reason = "merge only: documentation, no release cut";
const when = (w: CarWorld, delta = 0) => new Date(w.now() + delta).toISOString();

async function riding(targets: string[] = ["ws01", "ws04"], as: "train" | "carrier" | "ended" = "train") {
	const w = carWorld(); worlds.push(w);
	const { pushed: base, local: head, url } = repo(w), car = { project, app, head };
	const text = slip({ head, deploy: targets.at(1) ?? "none", auth: "ws04" });
	w.book.noteForward({ fwd: "e".repeat(16), text, from: COORD, to: [INTEG] });
	await w.integ.set({ state: "received", car, fields: { train: as === "carrier" ? "2026-11-06-a" : CODE, departs: "now" } });
	const deployment = { app, enabled: !!targets.length, auto: targets.slice(0, 1), cars: { [head]: targets.slice(1) } };
	const kept = { url, base: "develop", heads: [head], deployment };
	if (as === "ended") w.opens.set(`${project}/${CODE}`, { main: TRAIN, sender: INTEG, kept });
	else w.book.noteTrain({ project, app, code: CODE, session: TRAIN, integrator: INTEG, pane: "wA:p2", ...kept });
	if (as !== "train") w.gone(TRAIN);
	git(w.work, "commit", "--allow-empty", "-m", "merge");
	const commit = git(w.work, "rev-parse", "HEAD");
	git(w.work, "commit", "--allow-empty", "-m", "next");
	git(w.work, "push", "origin", "HEAD:develop");
	const land = (fields: Json = { version }) => (as === "train" ? w.train : w.integ).set({ state: "landed", car, fields: { commit, ...(as === "carrier" ? { carrier: CODE } : {}), ...fields } });
	const untouched = () => {
		assert.deepEqual(w.book.viewOf(project, app, head)?.file.states.map(s => s.state), ["received"]);
		assert.deepEqual(w.book.pending().map(p => p.entry.state), ["received"]);
	};
	return { w, base, head, commit, land, untouched };
}

function verify(id: number, target: string, v = version, over: Json = {}): Row {
	const spec = { holds: { target }, on: { target, version: v }, check: runCheck({ verify: `read-version ${target}`, expect: v }) };
	return { id, status: "completed", metadata: { sb: sb({ kind: "deploy-verify", name: target, result: result(), ...over }, spec) } };
}
const both = () => [verify(1, "ws01"), verify(2, "ws04")];
function publish(w: CarWorld, rows: Row[], session = TRAIN, over: Partial<Writer> = {}) {
	const writer = { session, pid: 222, started: when(w, -1000), ...over };
	const board = buildBoard({ project, app, code: CODE, writer, now: w.now(), rows, cars: [] });
	writeBoard(w.stateDir, board);
	for (const row of rows) {
		const step = row.metadata!.sb as Json;
		freezeStep(w.stateDir, project, CODE, row.id, frozenText(step));
		const gate: GateFile = { v: 1, project, app, train: CODE, kind: String(step.kind), name: String(step.name), step: row.id, state: "passed", since: when(w, row.id - 100), updated: when(w, row.id - 100), pid: 123, waits: [], message: "ok", exit: 0, spec: specHash(step) };
		writeFileSync(join(w.stateDir, "trainboard", project, CODE, `gate-${row.id}.json`), JSON.stringify(gate));
	}
}

test("a real wrapper reading the target version supplies the proof; a later wrong read invalidates it", async () => {
	const { w, land, untouched } = await riding(["ws01"]);
	const row = verify(1, "ws01"), step = row.metadata!.sb as Json;
	const source = join(w.root, "version");
	(step.spec as Json).check = runCheck({ cwd: w.work, run: "true", log: join(w.root, "verify.log"), verify: `head -1 '${source}'`, expect: version });
	publish(w, [row]);
	const file = freezeStep(w.stateDir, project, CODE, 1, frozenText(step));
	const gate = () => runGate(file, gateDeps(process.env, { clock: { now: w.now, sleep: gateDeps().clock.sleep }, out: () => {}, signals: () => {}, heavy: () => undefined }));
	writeFileSync(source, version); assert.equal(await gate(), 0);
	writeFileSync(source, "4.2.0-beta.2"); assert.equal(await gate(), 1);
	await assert.rejects(land(), /ws01/); untouched();
	writeFileSync(source, version); assert.equal(await gate(), 0); await land();
});

test("a failed rerun of the same step defeats its earlier pass and result details cannot replace the branch", async () => {
	const r = rig({ todo: "ledger" });
	const step = verify(1, "ws01").metadata!.sb as Json; delete step.result;
	const id = await r.begin(step);
	await r.runStep(id); await r.runStep(id, "failed");
	assert.match((await r.complete(id, result())).reason ?? "", /last: failed/);
	await r.fire("tool_result", { toolName: "todo", details: { tasks: both() } });
	assert.deepEqual(JSON.parse(readFileSync(r.boardFile, "utf8")).steps.map((s: Json) => s.status), ["in_progress"]);
});

test("a commit on the real remote before the received head cannot land it, even if the tip now contains both", async () => {
	const { w, land, base, untouched } = await riding(); publish(w, both());
	await assert.rejects(land({ version, commit: base }), /head|ancestor/); untouched();
	await land(); assert.deepEqual(w.book.pending().map(p => p.entry.state), ["received", "landed"]);
});

for (const as of ["train", "carrier", "ended"] as const) test(`${as}: every designated target needs its own matched version before the first notice`, async () => {
	const { w, land, commit, untouched } = await riding(undefined, as);
	publish(w, [verify(1, "ws01")]);
	if (as === "ended") writeEnd(w.stateDir, project, CODE, { v: 1, outcome: "landed", commit, by: INTEG, reason: "restart", evidence: "ws04 passed", at: when(w, 1) });
	await assert.rejects(land(), /ws04/); untouched();
	await assert.rejects(land({ reason }), /version|target/); untouched();
	publish(w, [verify(1, "ws01"), verify(2, "ws04", "4.2.0-beta.2")]);
	await assert.rejects(land(), /ws04/); untouched();
	publish(w, both()); await land();
	assert.deepEqual(w.book.pending().map(p => p.entry.state), ["received", "landed"]);
	assert.deepEqual(w.book.pending().at(-1)!.entry.verified, ["ws01", "ws04"], "the landing keeps which targets showed the version, for the releaser (landingword.ts)");
});

test("a merge that ships no version lands with a reason once every target was read back and nothing was deployed there (2026-12-27)", async () => {
	const { w, land, untouched } = await riding(), old = "4.1.0";
	const refused = async (rows: Row[]) => { publish(w, rows); await assert.rejects(land({ reason }), /landed needs version.*(ws01|ws04)/); untouched(); };
	await assert.rejects(land({ reason }), /deploy-verify/); untouched();
	await refused([verify(1, "ws01", old)]);
	await refused([verify(1, "ws01", old), verify(2, "ws04", old, { result: result({ outcome: "failed" }) })]);
	for (const kind of ["deploy", "rollback"]) await refused([verify(1, "ws04", old, { kind }), verify(2, "ws01", old), verify(3, "ws04", old)]);
	publish(w, [verify(1, "ws01", old), verify(2, "ws04", "4.0.9")]);
	await assert.rejects(land({ reason, version: old }), /never both/); untouched();
	await land({ reason });
	const entry = w.book.pending().at(-1)!.entry;
	assert.deepEqual([entry.state, entry.version, entry.reason, entry.verified], ["landed", undefined, reason, ["ws01", "ws04"]]);
});

test("a new round cannot turn a deployed train into a no-release landing", async () => {
	const { w, land, untouched } = await riding(["ws01"]);
	const merge = verify(1, "ws01", version, { kind: "merge" });
	const next = [verify(3, "ws01", version, { kind: "assemble", round: 2, result: result({ outcome: "void", why: "skipped" }) }), verify(4, "ws01", version, { round: 2 })];
	for (const kind of ["deploy", "rollback"]) {
		publish(w, [merge, verify(2, "ws01", version, { kind }), ...next]);
		await assert.rejects(land({ reason }), /round 1.*#2.*ws01/); untouched();
	}
	publish(w, [merge, verify(2, "ws01", version, { kind: "ci" }), ...next]);
	await land({ reason });
});

test("a deploy outside the car's required targets still shipped a version", async () => {
	const { w, land, untouched } = await riding([]);
	publish(w, [verify(1, "ws04", version, { kind: "deploy" })]);
	await assert.rejects(land({ reason }), /round 1.*#1.*ws04/); untouched();
	await land();
});

test("a gated deploy marked void still needs resolution, not another round", async () => {
	const { w, land, untouched } = await riding(["ws01"]);
	const deploy = verify(1, "ws01", version, { kind: "deploy", result: result({ outcome: "void", why: "skipped" }) });
	for (const round of [1, 2]) {
		publish(w, [deploy, verify(2, "ws01", version, { round })]);
		await assert.rejects(land({ reason }), /call_tower.*blocked.*ci.*deploy-verify/); untouched();
	}
	// Same board with an unrun placeholder: no gate ever started.
	unlinkSync(join(w.stateDir, "trainboard", project, CODE, "gate-1.json"));
	await land({ reason });
});

const gatePath = (w: CarWorld, id: number, code = CODE) => join(w.stateDir, "trainboard", project, code, `gate-${id}.json`);

test("a gate survives a deleted or relabeled board row; an unreadable gate is not a clearance", async () => {
	const { w, land, untouched } = await riding(["ws01"]);
	const deploy = verify(1, "ws01", version, { kind: "deploy" }), read = verify(2, "ws01");
	publish(w, [deploy, read]);
	const gate = readFileSync(gatePath(w, 1));
	for (const rows of [[read], [verify(1, "ws01", version, { kind: "ci" }), read]]) {
		publish(w, rows); writeFileSync(gatePath(w, 1), gate);
		await assert.rejects(land({ reason }), /deploy #1/); untouched();
	}
	writeFileSync(gatePath(w, 1), "{");
	await assert.rejects(land({ reason }), /gate-1.json/); untouched();
});

test("only the receiving integrator after exit can account for every mislabeled run with evidence and fresh read-backs", async () => {
	const { w, head, commit, land, untouched } = await riding(["ws01"]);
	const evidence = join(w.root, "skipped.log"), notDeployed = { steps: [1, 2], evidence };
	const rows = [1, 2].map(id => verify(id, "ws01", version, { kind: "deploy" }));
	publish(w, rows);
	const confirm = (proof = notDeployed) => w.integ.set({ state: "landed", car: { project, app, head }, fields: { commit, reason, notDeployed: proof } });
	await assert.rejects(land({ reason, notDeployed }), /integrator/);
	await assert.rejects(confirm(), /live/); w.gone(TRAIN);
	await assert.rejects(confirm(), /evidence/);
	writeFileSync(evidence, "release job skipped");
	await assert.rejects(confirm({ ...notDeployed, steps: [1] }), /#2/);
	await assert.rejects(confirm(), /deploy-verify/); untouched();
	publish(w, [...rows, verify(3, "ws01", version, { round: 2 })]);
	await trainCar({ role: () => "main", train: () => undefined, manifest: () => undefined, client: w.integ, home: w.root },
		{ state: "landed", car: "T-15", project, app, head, commit, reason, notDeployed: { steps: [1, 2], evidence: "skipped.log" } },
		{ cwd: w.root, sessionManager: { getBranch: () => [forwardEntry(COORD, slip({ head, deploy: "none", auth: "ws04" }))] } });
	const file = w.book.viewOf(project, app, head)!.file, saved = plainCar(file);
	assert.deepEqual(file.states.at(-1)?.notDeployed, notDeployed);
	assert.deepEqual(wholeCar(saved.file, saved.later), file);
	assert.equal(saved.file.states.at(-1)?.notDeployed, undefined);
	assert.ok(w.logs.some(line => line.includes("notDeployed") && line.includes(evidence)));
});

test("a gate stopped before the command is not a deployment; a legacy stop is inconclusive", async () => {
	const { w, land } = await riding(["ws01"]);
	publish(w, [verify(1, "ws01", version, { kind: "deploy", result: result({ outcome: "failed" }) }), verify(2, "ws01")]);
	const file = gatePath(w, 1), gate = { ...JSON.parse(readFileSync(file, "utf8")), state: "stopped", exit: 143 };
	writeFileSync(file, JSON.stringify(gate)); await assert.rejects(land({ reason }), /deploy #1/);
	writeFileSync(file, JSON.stringify({ ...gate, notStarted: true })); await land({ reason });
});

test("carrier cannot hide the receiving train's deploy", async () => {
	const { w, land, untouched } = await riding(["ws01"], "carrier");
	const booked = "2026-11-06-a";
	publish(w, [verify(1, "ws01", version, { kind: "deploy" }), verify(2, "ws01")]);
	const board = buildBoard({ project, app, code: booked, writer: { session: TRAIN, pid: 222, started: when(w, -1000) }, now: w.now(), rows: [], cars: [] });
	writeBoard(w.stateDir, board);
	writeFileSync(gatePath(w, 1, booked), JSON.stringify({ ...JSON.parse(readFileSync(gatePath(w, 1), "utf8")), train: booked }));
	unlinkSync(gatePath(w, 1)); publish(w, [verify(2, "ws01")]);
	await assert.rejects(land({ reason }), /2026-11-06-a.*deploy #1/); untouched();
	const evidence = join(w.root, "skipped.log"); writeFileSync(evidence, "not deployed");
	await land({ reason, notDeployed: { steps: [1], evidence } });
});

test("a second receipt cannot hide the first train's deployment from a no-release landing", async () => {
	const { w, head, commit, untouched } = await riding([], "carrier"), booked = "2026-11-06-a";
	const car = { project, app, head };
	w.book.noteTrain({ ...w.book.trainOf(project, CODE)!, code: booked, session: "former", pane: "gone" });
	writeBoard(w.stateDir, buildBoard({ project, app, code: booked, writer: { session: "former", pid: 111, started: when(w, -1000) }, now: w.now(), rows: [], cars: [] }));
	const gate: GateFile = { v: 1, project, app, train: booked, kind: "deploy", name: "publish", step: 7, state: "passed", since: when(w), updated: when(w), pid: 111, waits: [], message: "ok", exit: 0, spec: "a".repeat(64) };
	writeFileSync(gatePath(w, 7, booked), JSON.stringify(gate));
	await w.integ.set({ state: "received", car, fields: { train: CODE, departs: "now" } });
	await assert.rejects(w.integ.set({ state: "landed", car, fields: { commit, reason } }), /2026-11-06-a.*deploy #7/); untouched();
	const file = w.book.viewOf(project, app, head)!.file, saved = plainCar(file);
	assert.deepEqual(validateCarFile(file), []);
	assert.deepEqual(saved.later?.priorTrains, [booked]);
	assert.ok(!("priorTrains" in saved.file));
	assert.deepEqual(wholeCar(saved.file, saved.later), file);
	await w.integ.set({ state: "landed", car, fields: { commit, version } });
});

test("a restart resend keeps every previous receipt except the new train, until the car ends", async () => {
	const { w, head } = await riding([]), current = w.book.viewOf(project, app, head)!.file;
	const old = structuredClone(current), first = "2026-11-06-a", second = "2026-11-06-b";
	old.priorTrains = [first, CODE]; old.states[0]!.train = second;
	const prior = { project, key: head, file: old }, next = { file: structuredClone(current) };
	sameCargo(next, prior, w.now()); sameCargo(next, prior, w.now());
	assert.deepEqual(next.file.priorTrains, [first, second]);
	sameCargo({ file: current }, { ...prior, endedAt: when(w) }, w.now());
	assert.equal(current.priorTrains, undefined);
});

test("a unique step accepts the qualified name only for the right train", async () => {
	const { w, land } = await riding([], "carrier");
	publish(w, [verify(1, "ws01", version, { kind: "deploy" })]);
	const evidence = join(w.root, "jobs.log"); writeFileSync(evidence, "skipped");
	const confirm = (steps: (string | number)[]) => land({ reason, notDeployed: { steps, evidence } });
	await assert.rejects(confirm(["2026-11-06-a#1"]), /deploy #1/);
	await assert.rejects(confirm([1, `${CODE}#1`]), /only the blocking/);
	await confirm([`${CODE}#1`]);
});

test("both trains must be named when their blocking step numbers collide", async () => {
	const { w, land, untouched, head } = await riding([], "carrier"), booked = "2026-11-06-a";
	publish(w, [verify(1, "ws01", version, { kind: "deploy" })]);
	writeBoard(w.stateDir, buildBoard({ project, app, code: booked, writer: { session: TRAIN, pid: 222, started: when(w, -1000) }, now: w.now(), rows: [], cars: [] }));
	writeFileSync(gatePath(w, 1, booked), JSON.stringify({ ...JSON.parse(readFileSync(gatePath(w, 1), "utf8")), train: booked }));
	const evidence = join(w.root, "jobs.log"); writeFileSync(evidence, "both skipped");
	const confirm = (steps: (string | number)[]) => land({ reason, notDeployed: { steps, evidence } });
	const steps = [`${CODE}#1`, `${booked}#1`];
	await assert.rejects(confirm([1]), new RegExp(`${CODE}#1.*${booked}#1`));
	await assert.rejects(confirm([steps[0]]), new RegExp(`${booked}#1`));
	await assert.rejects(confirm([...steps, 1]), /only the blocking/); untouched();
	await confirm(steps);
	assert.deepEqual(w.book.viewOf(project, app, head)?.file.states.at(-1)?.notDeployed, { steps, evidence });
	assert.ok(w.logs.some(line => line.includes("notDeployed") && line.includes(steps.join(","))));
});

for (const scenario of ["no target on rollback", "dropped target", "no required targets"]) test(`verified redeployment: ${scenario}`, async () => {
	const { w, land } = await riding(scenario === "no required targets" ? [] : ["ws01"]);
	const rollback = verify(1, scenario === "dropped target" ? "ws04" : "ws01", version, { kind: "rollback" });
	if (scenario === "no target on rollback") rollback.metadata!.sb = sb({ kind: "rollback", result: result() }, { check: runCheck() });
	const round = scenario === "dropped target" ? 2 : 1;
	publish(w, [rollback, verify(2, "ws01", version, { kind: "deploy", round }), verify(3, "ws01", version, { round })]);
	await land();
});

for (const file of ["missing", "overwritten"]) test(`a frozen rollback spec that is ${file} cannot move its gate to a different target`, async () => {
	const { w, land, untouched } = await riding(["ws01"]);
	const rows = [verify(1, "ws04", version, { kind: "rollback" }), verify(2, "ws04"), verify(3, "ws01")];
	publish(w, rows);
	if (file === "missing") unlinkSync(stepFile(w.stateDir, project, CODE, 1));
	else {
		const gate = gatePath(w, 1), ran = verify(1, "ws01", version, { kind: "rollback" });
		writeFileSync(gate, JSON.stringify({ ...JSON.parse(readFileSync(gate, "utf8")), spec: specHash(ran.metadata!.sb as Json) }));
	}
	await assert.rejects(land(), /rollback/); untouched();
});

test("a deploy row alone cannot legitimize a mistyped rollback target", async () => {
	const { w, land, untouched } = await riding(["ws01"]);
	publish(w, [verify(1, "ws1", version, { kind: "deploy" }), verify(2, "ws01"), verify(3, "ws1", version, { kind: "rollback" })]);
	await assert.rejects(land(), /rollback/); untouched();
});

for (const round of [1, 2]) for (const edit of [false, true]) test(`rollback ${edit ? "edited after run" : "with unknown target"} blocks a read-back in round ${round}`, async () => {
	const { w, land, untouched } = await riding(["ws01"]);
	const rollback = verify(1, edit ? "ws01" : "ws1", version, { kind: "rollback" });
	const rows = [rollback, verify(2, "ws04"), verify(3, "ws01", version, { round })];
	publish(w, rows);
	if (edit) {
		rows[0] = verify(1, "ws04", version, { kind: "rollback", result: result({ outcome: "failed" }) });
		writeBoard(w.stateDir, buildBoard({ project, app, code: CODE, writer: { session: TRAIN, pid: 222, started: when(w, -1000) }, now: w.now(), rows, cars: [] }));
	}
	await assert.rejects(land(), /rollback/); untouched();
	publish(w, [rollback, verify(2, "ws01", version, { kind: "deploy", round }), verify(3, "ws01", version, { round })]);
	await land();
});

test("a missing rollback row cannot clear its gate for a required target", async () => {
	const { w, land } = await riding(["ws01"]);
	publish(w, [verify(1, "ws01", version, { kind: "rollback" })]); publish(w, [verify(2, "ws01")]);
	await assert.rejects(land(), /unresolved rollback #1/);
});

test("only a later round's passed deploy resolves a legacy rollback without a gate", async () => {
	const { w, land } = await riding(["ws01"]);
	for (const round of [1, 2]) {
		publish(w, [verify(1, "ws01", version, { kind: "rollback" }), verify(2, "ws01", version, { kind: "deploy", round }), verify(3, "ws01", version, { round })]);
		unlinkSync(gatePath(w, 1));
		if (round === 1) await assert.rejects(land(), /rollback/); else await land();
	}
});

test("an earlier rollback needs a later deploy before a new round can land a version", async () => {
	const { w, land, untouched } = await riding(["ws01"]), old = "4.1.0";
	const rows = [verify(1, "ws01", version, { kind: "deploy" }), verify(2, "ws01", old, { kind: "rollback" })];
	publish(w, [...rows, verify(3, "ws01", old, { round: 2 })]);
	await assert.rejects(land({ version: old }), /rollback.*pipeline.*deploy job/); untouched();
	publish(w, [...rows, verify(3, "ws01", version, { kind: "deploy" }), verify(4, "ws01", version, { round: 2 })]);
	await land();
});

test("no-target refusal explains why the board cannot be used", async () => {
	const { w, land } = await riding([]); publish(w, [verify(1, "ws01", version, { kind: "deploy" })], "wrong");
	await assert.rejects(land({ reason }), /deploy #1/);
	publish(w, [], "wrong");
	await assert.rejects(land({ reason }), /deploy #1/);
	writeFileSync(join(w.stateDir, "trainboard", project, CODE, "board.json"), "{");
	await assert.rejects(land({ reason }), /board.*JSON/i);
	await land();
});

test("old round, wrong writer, prose, newer failure, void, redeploy or rollback cannot stand for a current pass", async () => {
	const { w, land, untouched } = await riding();
	const newer = (over: Json) => [...both(), verify(3, "ws04", version, over)];
	for (const rows of [
		[verify(1, "ws01", version, { round: 2 }), verify(2, "ws04")],
		[verify(1, "ws01"), verify(2, "ws04", version, { spec: { holds: { target: "ws04" }, on: { target: "ws04", version }, check: runCheck() }, result: result({ evidence: `ws04 ${version} passed` }) })],
		newer({ result: result({ outcome: "failed" }) }), newer({ result: result({ outcome: "void", why: "superseded" }) }),
		newer({ kind: "deploy" }), newer({ kind: "rollback" }),
	]) {
		publish(w, rows); await assert.rejects(land(), /ws04|deploy-verify|rollback/); untouched();
	}
	publish(w, both(), "another-train"); await assert.rejects(land(), /train|writer/); untouched();
});

test("a rollback read-back cannot land a car; deploying again and then verifying can", async () => {
	const { w, land, untouched } = await riding(["ws01"]), old = "4.1.0";
	const rolled = [verify(1, "ws01", version, { kind: "deploy" }), verify(2, "ws01"), verify(3, "ws01", old, { kind: "rollback" }), verify(4, "ws01", old)];
	publish(w, rolled);
	await assert.rejects(land({ version: old }), /rollback/); untouched();
	publish(w, [...rolled, verify(5, "ws01", version, { kind: "deploy", result: result({ outcome: "failed" }) }), verify(6, "ws01")]);
	await assert.rejects(land(), /rollback|deploy/); untouched();
	publish(w, [...rolled, verify(5, "ws01", version, { kind: "deploy" }), verify(6, "ws01")]); await land();
});

test("a lower-id step run later supersedes a higher-id pass, including a rollback run after a redeploy", async () => {
	const { w, land, untouched } = await riding(["ws01"]);
	for (const kind of ["deploy", "deploy-verify", "rollback"]) {
		const rows = [verify(1, "ws01", version, { kind }), verify(2, "ws01", version, { kind: "deploy" }), verify(3, "ws01")];
		publish(w, rows);
		const file = join(w.stateDir, "trainboard", project, CODE, "gate-1.json");
		writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), updated: when(w, 1) }));
		w.tick(2);
		writeBoard(w.stateDir, buildBoard({ project, app, code: CODE, writer: { session: TRAIN, pid: 222, started: when(w, -1000) }, now: w.now(), rows, cars: [] }));
		await assert.rejects(land(), /ws01/); untouched();
	}
});

test("a passed board row needs the matching wrapper outcome, not a stale or unrelated gate", async () => {
	const { w, land, untouched } = await riding(); publish(w, both());
	const file = join(w.stateDir, "trainboard", project, CODE, "gate-2.json"), good = JSON.parse(readFileSync(file, "utf8"));
	for (const bad of [{ spec: "0".repeat(64) }, { state: "failed" }, { exit: 1 }, { train: "2026-11-06-z" }, { updated: when(w, -2000) }]) {
		writeFileSync(file, JSON.stringify({ ...good, ...bad })); await assert.rejects(land(), /ws04/); untouched();
	}
});

test("a revived train reruns its checks; a verified build label is compared literally", async () => {
	const { w, land, untouched } = await riding(["ws01"]), version = "app/web@4.2.0 build 3";
	const rows = [verify(1, "ws01", version, { kind: "deploy" }), verify(2, "ws01", version)]; publish(w, rows);
	const writer = { session: TRAIN, pid: 333, started: when(w) };
	writeBoard(w.stateDir, buildBoard({ project, app, code: CODE, writer, now: w.now(), rows, cars: [] }));
	await assert.rejects(land({ version }), /restart.*rerun/); untouched();
	// Rerun the read-back alone; never repeat an external deployment for a new writer pid.
	w.tick(1000);
	const file = join(w.stateDir, "trainboard", project, CODE, "gate-2.json");
	writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), since: when(w), updated: when(w) }));
	writeBoard(w.stateDir, buildBoard({ project, app, code: CODE, writer, now: w.now(), rows, cars: [] }));
	await land({ version });
});

test("an unknown plan is not merge-only; an explicit no-release reason survives the journal and notice without a fake version", async () => {
	const { w, land, head, untouched } = await riding([]), train = w.book.trainOf(project, CODE)!;
	const plan = train.deployment!; delete train.deployment;
	await assert.rejects(land(), /departure targets/); untouched(); train.deployment = plan;
	await assert.rejects(land({}), /version|reason/);
	await assert.rejects(land({ version: "none (no release)" }), /version|reason/);
	await assert.rejects(land({ reason, version }), /version|reason/); untouched();
	await land({ reason });
	const file = w.book.viewOf(project, app, head)!.file, end = file.states.at(-1)!;
	assert.deepEqual(validateCarFile(file), []); assert.equal(end.version, undefined);
	assert.match(stateLine(file, end), /landed.*merge only: documentation/);
});

test("reject an uncheckable deploy-verify at creation and tell the train how to submit a read-back", () => {
	for (const spec of [{ check: runCheck() }, { check: runCheck({ verify: "v", expect: "success" }), holds: { target: "ws01" }, on: { target: "ws01", version } }]) {
		assert.match(validateStep(sb({ kind: "deploy-verify" }, spec)).join(" "), /deploy-verify.*expect/);
	}
	const prompt = readFileSync("prompts/train.md", "utf8");
	assert.match(prompt, /`ci`.*no `kind=deploy` step until a release is known/);
	const integrator = readFileSync("prompts/integrator.md", "utf8");
	assert.match(prompt, /`rollback`.*spec.holds.target/);
	assert.match(integrator, /ask or tell how it goes/);
	assert.match(integrator, /after the train's read-backs passed/);
	for (const text of [prompt, integrator]) {
		assert.match(text, /notDeployed.*steps.*evidence/);
		assert.doesNotMatch(text, /No targets and no release/i);
	}
	for (const term of ["spec.on", "expect", "verify", "reason", "no release", "rerun after restart", "Rollback verification never lands"]) assert.ok(prompt.includes(term), term);
});

test("a wall clock that stepped forward since the read-back does not make the train's writer a later process; another process's old proof still does not count", async () => {
	const { w, land, untouched } = await riding(["ws01"]), row = verify(1, "ws01"), birth = "boot:93";
	publish(w, [row], TRAIN, { birth });
	publish(w, [row], TRAIN, { birth: "boot:4711", started: when(w, 60_000) });
	await assert.rejects(land(), /rerun deploy-verify/); untouched();
	publish(w, [row], TRAIN, { birth });
	publish(w, [row], TRAIN, { birth, started: when(w, 60_000) }); // the same process, as `ps` tells its start after the step
	await land();
});
