import { baseName, type Proc } from "../procs/proc.ts";

// Programs whose work runs in a process that is not below them: a virtual machine, a daemon that outlives them, a server they share. Their own tree stands still while that works, so a heavy-slot holder with one
// of them in its tree is never called asleep (server/slotuse.ts). The one list: a program that joins the heavy table (heavy.ts `match`) is looked at here too, and tests/heavy-outside.test.ts names each.

const OUTSIDE: ReadonlySet<string> = new Set([
	// Container clients: the build runs in the engine, on macOS inside its virtual machine.
	"docker", "com.docker.cli", "docker-buildx", "docker-compose", "buildctl", "podman", "podman-remote", "nerdctl", "container",
	// A shell or a command in such a machine.
	"limactl", "colima", "orb", "orbctl",
	// Gradle builds in its daemon. Its client is a plain `java`, which only its command line tells from Maven's, and no command line is read: every `java` counts.
	"java", "mvnd",
	// MSBuild's worker nodes and the compiler server (VBCSCompiler) stay after a build, and the next `dotnet` gives them its work.
	"dotnet",
	// The test host and the simulator run under launchd.
	"xcodebuild", "simctl",
	// The build server, and the compiler cache's.
	"bazel", "bazelisk", "buck2", "sccache",
]);
/** By the name `ps` gives, and on Linux by the program's file too (`named`). */
export const worksOutside = (p: Pick<Proc, "comm" | "exe">) => OUTSIDE.has(baseName(p.comm)) || (p.exe !== undefined && OUTSIDE.has(p.exe));
