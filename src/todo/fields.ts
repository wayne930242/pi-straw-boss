import { isGraph } from "../duty.ts";

// The newer optional fields in pi-todo-ledger's public schema. A delta must produce a valid v1
// snapshot even for a reader that still admits old checkpoints under its original, smaller schema.
type Json = Record<string, unknown>;
const record = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const opt = (v: unknown, ok: (v: unknown) => boolean) => v === undefined || ok(v);
const string = (v: unknown): v is string => typeof v === "string";
const nonempty = (v: unknown) => string(v) && v.length > 0;
const matches = (pattern: RegExp) => (v: unknown) => string(v) && pattern.test(v);
const list = (ok: (v: unknown) => boolean) => (v: unknown) => Array.isArray(v) && v.every(ok);

export const UID = /^t_[a-z2-7]{10}$/;
export const moveId = matches(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
const moved = (v: unknown) => record(v) && moveId(v.moveId) && nonempty(v.from) && nonempty(v.to)
	&& matches(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/)(v.at) && string(v.status) && ["pending", "in_progress", "completed"].includes(v.status);
const verdict = (v: unknown): v is Json => record(v) && string(v.kind) && ["review", "visual", "acceptance", "other"].includes(v.kind) && nonempty(v.text);
const recorded = (v: unknown) => verdict(v) && nonempty(v.who) && (v.result === "pass" || v.result === "fail") && string(v.at) && opt(v.head, matches(/^[0-9a-f]{7,64}$/));
const check = (v: unknown) => record(v) && opt(v.setup, list(nonempty)) && opt(v.commands, list(nonempty)) && opt(v.verdicts, list(verdict))
	&& opt(v.new, list(n => typeof n === "number" && Number.isInteger(n) && n >= 0)) && opt(v.recorded, list(recorded))
	&& opt(v.reanchor, r => record(r) && list(string)(r.from) && string(r.at) && nonempty(r.why))
	&& opt(v.runner, matches(/^[a-z][a-z0-9-]*$/)) && opt(v.result, matches(/^metadata(\.[A-Za-z_][A-Za-z0-9_-]*)+$/));

export const deltaFields = (t: Json) => opt(t.uid, matches(UID)) && opt(t.graph, isGraph) && opt(t.check, check)
	&& opt(t.origin, v => record(v) && nonempty(v.session) && opt(v.id, n => typeof n === "number" && Number.isInteger(n) && n >= 1))
	&& opt(t.moved, v => t.status === "deleted" && moved(v))
	&& opt(t.evidence, list(e => record(e) && opt(e.ref, ref => string(ref) && [...ref].length <= 64 && !/\s/.test(ref))));
