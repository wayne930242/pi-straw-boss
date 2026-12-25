import { readFileSync } from "node:fs";
import { readProcWith } from "./procstart.ts";

// The disk behind procstart.ts. What reads a process's start (startof.ts, the two process tables, the guard of a turn's program) imports these from here, so /proc can be read wherever a start is known.
readProcWith((path) => readFileSync(path, "latin1"));
export { linux, withStarts } from "./procstart.ts";
