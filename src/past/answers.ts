import { readFileSync, statSync } from 'node:fs';
import { fieldsOf, stampedBody } from '../headerfields.ts';
import { answered, object, type Source, string } from './line.ts';

// Based on rules/said.ts. History groups the fields of a submission instead of recording isolated answers.
const str = (v: unknown): v is string => typeof v === 'string' && !!v.trim();
interface Question { label: string; choices: Map<string, string> }
function formQuestions(docs: readonly string[]): Map<string, Question> {
	const found = new Map<string, Question>();
	for (const doc of docs) for (const [, body] of doc.matchAll(/^```form[^\n]*\n([\s\S]*?)^```/gm)) try {
		const form = JSON.parse(body!) as Record<string,unknown>;
		for (const q of Array.isArray(form.questions) ? form.questions : []) if (object(q) && str(q.name)) found.set(q.name, { label: str(q.label) ? q.label : q.name, choices: new Map((Array.isArray(q.choices) ? q.choices : []).filter(object).flatMap((c) => (str(c.value) && str(c.label) ? [[c.value, c.label] as const] : []))) });
	} catch { /* another form language: the field's name stands */ }
	return found;
}
export function formAnswers(message: string, docs: readonly string[] = []): { text: string; about?: string }[] {
	const [body = '', other] = message.split('\n\nOther comments: '), [head = '', ...rest] = body.split('\n');
	const out: { text: string; about?: string }[] = [];
	const fields = () => rest.join('\n').split(/^- /m).slice(1).flatMap((part) => ((m) => (m ? [[m[1]!, m[2]!.trim()] as const] : []))(/^([^\n]*?): ([\s\S]*)$/.exec(part)));
	const pick = /^User picked "([\s\S]*?)"(?: for "([\s\S]*)")?\.$/.exec(body), review = /^User reviewed "(.*)":$/.exec(head), page = /^User feedback on the page "(.*)":$/.exec(head);
	if (head === 'User submitted a form in the HTML review pane:') {
		const asked = formQuestions(docs), entries = fields();
		// pi-better-show puts the title first, under the reserved name "form".
		const title = entries[0]?.[0] === 'form' ? entries.shift()![1] : 'Form';
		const replies: string[] = [];
		for (const [name, value] of entries) {
			if (!value || value === '(no answer)') continue;
			const question = asked.get(name);
			replies.push(`${question?.label ?? name}: ${question?.choices.get(value) ?? value}`);
		}
		if (other?.trim()) replies.push(`Other comments: ${other.trim()}`);
		return replies.length ? [{ about: title, text: replies.join('; ') }] : [];
	}
	const title = review?.[1] || page?.[1] || pick?.[2] || 'Pick';
	const about = (item?: string) => item ? `${title}: ${item}` : title;
	if (pick) out.push({ text: pick[1]!, about: title });
	else if (review) {
		for (const [, group, value] of body.matchAll(/^Picked(?: \((.*?)\))?: (.*)$/gm)) out.push({ text: value!, about: about(group) });
		for (const [item, comment] of fields()) if (comment) out.push({ text: comment, about: about(item) });
	} else if (page) for (const part of rest.join('\n').trim().split(/\n\n(?=> |Overall: )/)) {
		const lines = part.split('\n'), at = lines.findIndex(l => !l.startsWith('> ')), text = lines.slice(at).join('\n').replace(/^Overall: /, '').trim();
		if (at >= 0 && text) out.push({ text, about: about(lines.slice(0, at).map(l => l.slice(2)).join('\n')) });
	} else return [];
	if (other?.trim()) out.push({ text: other.trim(), about: title });
	return out.filter(a => a.text !== '(no answer)');
}
export function shown(paths: string[]) {
	return [...new Set(paths)].slice(-4).flatMap(path => {
		try {
			const s = statSync(path);
			return s.isFile() && s.size < 1 << 20 ? [readFileSync(path,'utf8')] : [];
		} catch { return []; }
	});
}
export const textOf = (content: unknown) => Array.isArray(content) ? content.filter(object).filter(c => c.type === 'text').map(c => string(c.text)).join('\n') : string(content);

export function* dialogLines(source: Source, id: string, d: unknown) {
	if (!object(d) || d.cancelled || d.canceled || d.ruled || !Array.isArray(d.answers)) return;
	for (const [i,a] of d.answers.entries()) {
		if (!object(a) || !str(a.question)) continue;
		const fields = [...(Array.isArray(a.selected) ? a.selected : []), a.answer, a.notes].filter(str);
		yield answered(source, `${id}:${a.questionIndex ?? i}`, a.question, [...new Set(fields)].join('; '));
	}
	if (str(d.globalNote)) yield answered(source, `${id}:note`, 'Note', d.globalNote);
}
export function rememberCards(cards: Map<string,string>, details: unknown, body: string) {
	if (object(details) && Array.isArray(details.waits)) for (const w of details.waits) {
		if (object(w) && str(w.card) && str(w.do)) cards.set(w.card,w.do);
	}
	for (const [,id,question] of body.matchAll(/\b(W\d+) «([^»]+)»/g)) cards.set(id!,question!);
}
export function* waitLines(source: Source, id: string, body: string, cards: Map<string,string>) {
	for (const line of body.split('\n')) {
		const match = /^(W\d+(?: \(.*?\)|@[^: ]+)?): (.*)$/.exec(line); if (!match) continue;
		const [,key,text] = match;
		const choice = /^(?:the boss chose|the boss replied to the tower:|answered elsewhere first: chose) "(.*?)"(?: \(then:| \(the wait|\.$|;|$)/.exec(text!);
		const declined = /^skipped by the boss(?:: "(.*?)")?;/.exec(text!), done = /^the boss did it \((.*)\);/.exec(text!);
		const answer = choice?.[1] ?? (declined ? declined[1] || 'Declined' : done ? 'Done' : '');
		if (answer) yield answered(source,`${id}:${key}`,cards.get(key!) ?? done?.[1] ?? `Wait ${key} (question unavailable)`,answer);
	}
}
/** A Q result acknowledges delivery. Only roundtext.ts's stamped server message contains the reply. */
export function* needLines(source: Source, details: unknown) {
	if (!object(details) || !object(details.from) || !object(details.message) || details.message.crossMachine) return;
	const message = details.message;
	const text = string(object(message.content) ? message.content.text : message.text), stamp = fieldsOf(text), body = stampedBody(text);
	if (!stamp?.id || stamp.id !== details.from.id || !/^sb-server-[\w-]+$/.test(stamp.id) || stamp.kind !== 'auto_notice' || stamp.origin || !body?.startsWith('The boss answered at ') || !body.includes('sent by sb from the card, word for word')) return;
	for (const [,key,question,value] of body.matchAll(/^(Q\d+) 「(.*?)」 → (.+)$/gm)) {
		const reply = /^(?:his own words )?「(.*?)」/.exec(value!), note = / His words: 「(.*?)」/.exec(value!);
		const answer = reply?.[1] ?? (value!.startsWith('DECLINED:') ? 'Declined' : '');
		if (answer) yield answered(source,JSON.stringify([source.session,key,question,answer,note?.[1]]),question!,[answer,note?.[1]].filter(Boolean).join('; '));
	}
}
