// Shared with the CLI's reply checks. Identifying the host must not load the CLI or Maestro.
export const text = (v: unknown): v is string => typeof v === "string" && !!v.trim() && !/[\x00-\x1f\x7f]/.test(v);
export const handle = (v: unknown): v is string => text(v) && /^term_[\w-]+$/.test(v);

export interface PaneContext {
	handle: string;
	worktreeId: string;
}

export interface ChatContext {
	sessionId: string | undefined;
	cwd: string;
}

export type OrcaContext = PaneContext | ChatContext;

/** After ruling out Herdr. */
export function orcaContext(env: NodeJS.ProcessEnv): OrcaContext | undefined {
	if (process.platform === "win32") return;
	const { ORCA_TERMINAL_HANDLE: id, ORCA_WORKTREE_ID: worktreeId, TERM_PROGRAM } = env;
	if (TERM_PROGRAM === "Orca" && handle(id) && text(worktreeId)) return { handle: id, worktreeId };
	// A malformed or conflicting chat still belongs to Orca. It cannot launch through either host.
	if (env.ORCA_STRUCTURED_SESSION === "1") {
		const chatOnly = TERM_PROGRAM === undefined && id === undefined && worktreeId === undefined;
		return { sessionId: chatOnly ? env.ORCA_AGENT_SESSION_ID : undefined, cwd: process.cwd() };
	}
}
