export const MAIN_WAIT_MS = 60_000;

/** A limit was hit (a sender's one opened main at a time, an integrator's or a train's count): nothing opened, and the same request may be tried again once an opened main has finished. A folder pi must not start in (SettingsRefused) is refused the same way. */
export class OpenLimitError extends Error {}
/** A dispatched item whose repository another workspace holds and this one does not (docs/specs/2026-12-11-tower-dispatch.md M11): nothing opened, and the caller hands the item to that workspace's tower. */
export class DispatchHandOver extends Error { readonly workspace: string; readonly item: string; constructor(workspace: string, item: string) { super(`pool item ${item} is of a repository workspace ${workspace} holds`); this.workspace = workspace; this.item = item; } }
