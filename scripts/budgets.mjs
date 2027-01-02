import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

// A script named by index.html and its static imports load at start; dynamic imports do not.
export function pageAssets(dir) {
	const html = readFileSync(join(dir, 'index.html'), 'utf8');
	const assets = readdirSync(join(dir, 'assets'));
	const entry = /assets\/(index-[\w-]+\.js)/.exec(html)?.[1];
	assert.ok(entry, 'index.html loads one entry script');
	const eager = new Set();
	function reach(name) {
		if (eager.has(name)) return;
		eager.add(name);
		const js = readFileSync(join(dir, 'assets', name), 'utf8');
		for (const [, dependency] of js.matchAll(/(?:from|import)\s*["']\.\/([\w.-]+\.js)["']/g)) reach(dependency);
	}
	reach(entry);
	for (const [, name] of html.matchAll(/<script\b[^>]*\bsrc="\.\/assets\/([\w.-]+\.js)"/g)) reach(name);
	const chunks = assets.filter(name => name.endsWith('.js') && !eager.has(name));
	const css = assets.filter(name => name.endsWith('.css'));
	return { eager, chunks, css };
}

function sizes(files) {
	let raw = 0, gz = 0;
	for (const name of files) {
		const bytes = readFileSync(name);
		raw += bytes.length;
		if (/\.(css|js)$/.test(name)) gz += gzipSync(bytes).length;
	}
	return { raw, gz };
}

export function measureBudgets(dir) {
	const themes = join(dir, 'themes');
	const rows = Object.fromEntries(readdirSync(themes).map(view => {
		const folder = join(themes, view);
		const files = readdirSync(folder, { recursive: true, withFileTypes: true }).filter(e => e.isFile());
		return [view, sizes(files.map(e => join(e.parentPath, e.name)))];
	}));
	const { eager, chunks, css } = pageAssets(dir);
	const assets = join(dir, 'assets');
	assert.ok(chunks.length && css.length, 'expected lazy JavaScript chunks and stylesheets');
	// ADE's own page (gui/ade.ts, and the sheets gui/ade*.css) loads only in that mode, as Zen's theme does: a row of its own. Its ceiling went from 100,500 to 102,000 for the documents in the conversation, the line of 留到早上 and the order of the list (12/31), to 103,500 when the door of paused work and the rows of the ship list came together in it (1/2), and to 105,500 for the line at the list's foot with its menu 更多 (1/3).
	// The context breakdown is a second lazy boundary: not even entering ADE loads this sheet.
	const ade = [...chunks, ...css].filter(name => /^ade(?!menu)/.test(name)), loaded = [...chunks, ...css].filter(name => /^loaded-/.test(name));
	// So is the page of his rules and preferences (gui/rules.ts).
	const rules = [...chunks, ...css].filter(name => /^rules-/.test(name));
	// And that of the unattended machines (gui/machines.ts).
	const machines = [...chunks, ...css].filter(name => /^machines-/.test(name));
	// And that of the questions kept for him (gui/need.ts), which loads with the first of them.
	const need = [...chunks, ...css].filter(name => /^need-/.test(name));
	// And 上線清單 (gui/ship.ts) with what ADE's list and the Dashboard show of it (gui/shiplines.ts), which load with the first ship list in a snapshot. Its ceiling went from 75,000 to 80,000 for the answers that wait for sb's list, the escapes in commands and the names in Chinese sentences (1/1), and to 82,000 for what the joined lane and the deploys both say there, and the order he says yes to (1/2).
	const ship = [...chunks, ...css].filter(name => /^ship(lines)?-/.test(name));
	// And the pane of paused work (gui/paused.ts), which loads when its door is first pressed.
	const paused = [...chunks, ...css].filter(name => /^paused-/.test(name));
	// And the line of the lent Mac (gui/loan.ts), which loads with the first `net.loan`. Its ceiling went from 11,000 to 12,000 for the way from the phone's notice to it (1/3).
	const loan = [...chunks, ...css].filter(name => /^loan-/.test(name));
	// And the row of the phone's notices (gui/push.ts), which loads with the settings on a phone. The worker (`sw.js`) is no part of a page.
	const push = [...chunks, ...css].filter(name => /^push-/.test(name));
	const rest = names => Array.from(names).filter(name => ![ade, loaded, rules, need, machines, ship, paused, loan, push].some(own => own.includes(name)));
	for (const [name, files] of [['eager', eager], ['chat', rest(chunks)], ['stylesheet', rest(css)], ['ade', ade], ['loaded', loaded], ['rules', rules], ['need', need], ['machines', machines], ['ship', ship], ['paused', paused], ['loan', loan], ['push', push]]) {
		assert.ok(!(name in rows), `theme name collides with page budget: ${name}`);
		rows[name] = sizes(Array.from(files, file => join(assets, file)));
	}
	return rows;
}

if (import.meta.main) {
	const root = join(import.meta.dirname, '..');
	const figures = measureBudgets(join(root, 'dist/gui'));
	console.table(figures);
	if (process.argv.includes('--write') || process.env.npm_config_write === 'true') {
		const path = join(root, 'tests/budgets.json');
		const recorded = JSON.parse(readFileSync(path, 'utf8'));
		assert.deepEqual(Object.keys(figures).sort(), Object.keys(recorded).sort(), 'set a design ceiling for each budget');
		const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
		for (const [name, { raw, gz }] of Object.entries(figures)) {
			const { ceiling } = recorded[name];
			assert.ok(Number.isSafeInteger(ceiling) && raw <= ceiling, `${name}: ${raw} raw bytes exceed ceiling ${ceiling}`);
			recorded[name] = { ceiling, raw, gz, sha };
		}
		writeFileSync(path, JSON.stringify(recorded, null, 2) + '\n');
	}
}
