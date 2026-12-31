/** What `work` gives within `ms`; undefined when it is later than that. It goes on, and what it gives or throws then is nobody's concern here. */
export function soon<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<undefined>((done) => void (timer = setTimeout(done, ms, undefined)).unref?.());
	return Promise.race([work, late]).finally(() => clearTimeout(timer));
}
