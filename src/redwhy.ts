import { PRESSURE, type PressureReading } from "./capacity.ts";

// Why a device is red, in words (boss 2026-12-09: the Mac stayed red 54 minutes on swap growth alone while its load read 6.7 on 14 cores, and the refusal led with the load, so the gate looked broken).
// Red leaves only once every reading is under its clear figure (`PRESSURE.redOut`) for 10 minutes, so a reading at or over its clear figure is what holds red now: it is named first, with its red and
// clear figures, memory signals before the CPU; the known readings under their clear figures follow. An unknown reading is left out, as `pressureOf` counts it green.

/** The readings of a device row that can hold red: the load per core, or the busy share where it is read (Windows), memory available, swap growth, and Linux PSI full. */
export type RedReading = Pick<PressureReading, "load1" | "cores" | "busyPct" | "memPct" | "swapGrowPct" | "psiFull60">;
export interface RedWhy { /** At or over its clear figure, with its figures. */ holding: string[]; /** Known and under its clear figure. */ clear: string[]; /** The holding readings in short, for the device line. */ short: string[] }
/** How red ends. A function, as `PRESSURE` is read only at a call: capacity.ts imports this module for its device line. */
export const redClears = () => `Red leaves to amber once every reading stays under its clear figure for ${PRESSURE.redMs / 60_000} min.`;
/** Which memory figure `memPct` is: on 12-09 it read 19.2 % while macOS `memory_pressure` said "free 45%" at the same minute. */
export const MEMORY_METRIC = "Memory available is Node's process.availableMemory() (MemAvailable on Linux) as a share of RAM; macOS memory_pressure counts its free percentage otherwise and reads higher.";

const known = (v: number | undefined): v is number => typeof v === "number" && Number.isFinite(v);
const n = (v: number, places = 1) => `${Math.round(v * 10 ** places) / 10 ** places}`;

/** The readings of `r` that hold red and those that do not; `ramBytes` gives the swap growth in GB too. */
export function redWhy(r: RedReading, ramBytes?: number): RedWhy {
	const out: RedWhy = { holding: [], clear: [], short: [] }, red = PRESSURE.red, out_ = PRESSURE.redOut;
	const put = (holds: boolean, text: string, figures: string, short: string, detail?: string) => {
		if (holds) (out.holding.push(`${text} (${[detail, figures].filter(Boolean).join("; ")})`), out.short.push(short));
		else out.clear.push(detail ? `${text} (${detail})` : text);
	};
	if (known(r.swapGrowPct)) put(r.swapGrowPct >= out_.signals.swapGrowPct, `swap grew ${n(r.swapGrowPct)} % of RAM${ramBytes ? ` (${n((r.swapGrowPct / 100) * (ramBytes / 2 ** 30))} GB)` : ""} in 10 min`, `red ≥ ${red.signals.swapGrowPct}, clears < ${out_.signals.swapGrowPct}`, `swap +${n(r.swapGrowPct)} % RAM/10 min`);
	if (known(r.psiFull60)) put(r.psiFull60 >= out_.signals.psiFull60, `memory PSI full avg60 ${n(r.psiFull60)}`, `red ≥ ${red.signals.psiFull60}, clears < ${out_.signals.psiFull60}`, `PSI full ${n(r.psiFull60)}`);
	if (known(r.memPct)) put(r.memPct < out_.mem, `memory available ${n(r.memPct)} %`, `red < ${red.mem}, clears ≥ ${out_.mem}`, `memory ${n(r.memPct)} % available`);
	// The CPU as `pressureOf` reads it: the busy share when there is one, else the load per core.
	if (known(r.busyPct)) put(r.busyPct >= out_.busy, `CPU busy ${n(r.busyPct)} %`, `red ≥ ${red.busy}, clears < ${out_.busy}`, `CPU ${n(r.busyPct)} %`);
	else if (known(r.load1) && known(r.cores) && r.cores > 0) put(r.load1 / r.cores >= out_.perCore, `load ${n(r.load1)} on ${r.cores} cores`, `red ≥ ${red.perCore}, clears < ${out_.perCore}`, `load ${n(r.load1 / r.cores, 2)}/core`, `${n(r.load1 / r.cores, 2)} per core`);
	return out;
}

/** The red in sentences: what holds it, how it clears, the readings under their clear figures, and which memory figure they are. */
export function redText(r: RedReading, ramBytes?: number): string {
	const why = redWhy(r, ramBytes);
	return [why.holding.length ? `Holding it red: ${why.holding.join("; ")}.` : "No reading holds it red now.", redClears(), ...(why.clear.length ? [`Under their clear figures: ${why.clear.join("; ")}.`] : []), ...(known(r.memPct) ? [MEMORY_METRIC] : [])].join(" ");
}
