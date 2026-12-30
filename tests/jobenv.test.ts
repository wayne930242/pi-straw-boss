import assert from 'node:assert/strict';
import { test } from 'node:test';
import { jobThreads, noteAdmitted, topExports } from '../src/host/jobenv.ts';
import { isIdentity } from '../src/server/client.ts';
import { HerdrSurfaceProvider } from '../src/host/herdr/herdr-surface-provider.ts';
import { scriptText } from '../src/host/herdr/terminal.ts';

test('thread count uses cores, memory and configured slots or threads', () => {
	assert.equal(jobThreads({}, 14, 48), 4);
	assert.equal(jobThreads({}, 14, 12), 14);
	assert.equal(jobThreads({ heavySlots: 2 }, 14, 48), 7);
	assert.equal(jobThreads({ jobThreads: 0 }, 14, 48), 0);
});

test('bash scripts default each variable; only workers renice, never on Windows', () => {
	for (const platform of ['darwin', 'win32'] as const) for (const kind of ['worker', 'scout', 'planner', 'reviewer', 'visual-tester']) {
		const host = new HerdrSurfaceProvider({ paneConfig: {} as never, platform, workerNice: () => 10, jobThreads: () => 7 });
		const command = `PI_SUBAGENT_AGENT='${kind}' pi`;
		const text = scriptText(command, { before: host.launchLines(command) });
		assert.equal(text.includes('renice'), kind === 'worker' && platform !== 'win32');
		for (const name of 'SB_JOB_THREADS VITEST_MAX_THREADS VITEST_MAX_FORKS VITEST_MAX_WORKERS PYTEST_XDIST_AUTO_NUM_WORKERS DOTNET_PROCESSOR_COUNT GOMAXPROCS CARGO_BUILD_JOBS CMAKE_BUILD_PARALLEL_LEVEL MAKEFLAGS RAYON_NUM_THREADS OMP_NUM_THREADS UV_THREADPOOL_SIZE'.split(' ')) {
			assert.ok(text.includes(`: "\${${name}:=${name === 'MAKEFLAGS' ? '-j7' : name === 'UV_THREADPOOL_SIZE' ? 4 : 7}}"; export ${name}`), name);
		}
		assert.equal(host.launchLines('pi'), undefined);
	}
	const off = new HerdrSurfaceProvider({ paneConfig: {} as never, jobThreads: () => 0 });
	assert.equal(off.launchLines("PI_SUBAGENT_AGENT='scout' pi"), undefined);
});

test('a worker launch the admission noted exports SB_TIER and SB_TODO, with the thread exports off too', () => {
	noteAdmitted('env-w', 'high', 't_eeeeeeeeee');
	const host = new HerdrSurfaceProvider({ paneConfig: {} as never, platform: 'darwin', workerNice: () => 0, jobThreads: () => 0 });
	assert.equal(host.launchLines("cd '/w' && PI_SUBAGENT_NAME='env-w' PI_SUBAGENT_AGENT='worker' pi"), "export SB_TIER=high\nexport SB_TODO='t_eeeeeeeeee'");
	assert.equal(host.launchLines("PI_SUBAGENT_NAME='env-other' PI_SUBAGENT_AGENT='worker' pi"), undefined, 'no note: nothing');
	noteAdmitted("env-it's", 'low', 'not a uid');
	assert.equal(host.launchLines("PI_SUBAGENT_NAME='env-it'\\''s' PI_SUBAGENT_AGENT='worker' pi"), 'export SB_TIER=low', 'a quoted name; a todo that is no uid is left out');
	const withThreads = new HerdrSurfaceProvider({ paneConfig: {} as never, platform: 'darwin', workerNice: () => 0, jobThreads: () => 4 });
	assert.match(withThreads.launchLines("PI_SUBAGENT_NAME='env-w' PI_SUBAGENT_AGENT='worker' pi") ?? '', /: "\$\{SB_JOB_THREADS:=4\}"; export SB_JOB_THREADS\n[\s\S]*\nexport SB_TIER=high\nexport SB_TODO='t_eeeeeeeeee'$/);
});

test("a launch passes the top main's session on to the child, and through it to that child's own launches", () => {
	const line = "PI_SUBAGENT_NAME='env-top' PI_SUBAGENT_AGENT='worker' pi", was = process.env.SB_TOP_SESSION;
	try {
		process.env.SB_TOP_SESSION = "01a2a126-2056-766d-956e-8fc236181b7a";
		assert.equal(topExports(), "export SB_TOP_SESSION='01a2a126-2056-766d-956e-8fc236181b7a'");
		assert.ok(new HerdrSurfaceProvider({ paneConfig: {} as never, jobThreads: () => 0 }).launchLines(line)!.includes(topExports()!));
		process.env.SB_TOP_SESSION = "x'; rm -rf ~";
		assert.equal(topExports(), undefined, "only a session id");
	} finally { if (was === undefined) delete process.env.SB_TOP_SESSION; else process.env.SB_TOP_SESSION = was; }
	assert.equal(isIdentity("SB_TOP_SESSION"), true, "the detached server never inherits it");
});
