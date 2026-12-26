/** pi-intercom's report of a session's location. A report need not locate a pane. */
export interface Location {
	status: string;
	workspace?: { id: string; label: string };
	tab?: { id: string; label: string };
	paneId?: string;
}

/** A live pi-intercom session; `status` is idle, thinking, or tool:<name>. */
export interface Session {
	id: string;
	pid?: number;
	model?: string;
	startedAt?: number;
	name?: string;
	status?: string;
	herdrLocation?: Location;
	/** The folder pi-intercom says the session runs in. */
	cwd?: string;
}
