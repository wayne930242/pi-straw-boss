import type { Net } from "../src/contracts/snapshot.ts";
import type { LoanDeps, mountLoan } from "./loan.ts";

// The hook of the line «his Mac is lent to X»: its chunk (loan.ts, loan.css) loads with the first `net.loan`, and without one the page is as it was.

/** The function it gives draws the line from the newest snapshot, wherever the page's mode puts it; said again it changes only what differs. `came`: he pressed the phone's notice of that loan (pushdoor.ts). */
export function loanDoor(load: () => Promise<typeof mountLoan>, deps: LoanDeps) {
	let line: ReturnType<typeof mountLoan> | undefined, coming: Promise<unknown> | undefined, notice: string | undefined;
	const draw = (): void => {
		if (line) return line.draw();
		if (deps.net()?.loan) coming ??= load().then((mount) => ((line = mount(deps)), notice === undefined ? draw() : line.came(notice)), () => (coming = undefined)); // the next snapshot tries again
	};
	return Object.assign(draw, { came: (loan: string) => ((notice = loan), line ? line.came(loan) : draw()) });
}
