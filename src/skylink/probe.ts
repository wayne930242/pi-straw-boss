import { readFileSync, statfsSync } from "node:fs";
import { availableParallelism, freemem, loadavg, totalmem } from "node:os";

export function unavailable(now = new Date(), disk = statfsSync("."), load = loadavg()[0]!, free = available()) {
	if (disk.bavail < 0.1 * disk.blocks || disk.bavail * disk.bsize < 20e9) return "low disk";
	const minutes = now.getHours() * 60 + now.getMinutes();
	if (minutes >= 225 && minutes < 345) return "03:45–05:45 maintenance";
	if (load > availableParallelism() / 2) return "high load";
	if (free < totalmem() * 0.15) return "low memory";
}
function available() {
	if (process.platform === "linux") {
		const n = /^MemAvailable:\s+(\d+)/m.exec(readFileSync("/proc/meminfo", "utf8"));
		if (n) return Number(n[1]) * 1024;
	}
	return freemem();
}
