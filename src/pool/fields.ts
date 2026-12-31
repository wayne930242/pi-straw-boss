// Check the selected form before any side effects (including a ticket claim).
const forms: Record<string, string> = {
	help: 'topic', drain: 'device until', rule: 'device text', accept: 'item why',
	answer: 'keep back why', list: 'all', promote: 'item project', offer: 'item for',
	done: 'item why', return: 'item why', drop: 'item why', unplaceable: 'item why', claim: 'item',
};
export function checkPoolFields(p: Record<string, unknown>, role?: 'tower' | 'child') {
	const action = String(p.action), waits = 'waitsOn after until';
	let fields = forms[action];
	if (action === 'wait') fields = p.line !== undefined && role !== 'child' ? 'item line est cap' : `item ${waits}`;
	if (role === 'tower' && ['claim','wait','return','done','drop','unplaceable'].includes(action)) fields += ' project';
	if (action === 'post') {
		const directed = role === 'tower' && p.for !== undefined && p.every === undefined && p.device === undefined;
		const task = directed ? 'what check' : 'what check points ticket';
		fields = role === 'child' ? `what ${waits}` : p.to !== undefined ? `${task} project device to brief replaces urgent model name branch base limits files line est cap ${waits}` :
			`project ${directed ? '' : 'device worker '}for every ${waits} ${p.move !== undefined ? 'move' : task + (p.worker !== undefined && !directed ? ' brief' : '')}`;
		const extra = typeof p.worker === 'object' && p.worker ? Object.keys(p.worker).filter(k => !['branch','base','model'].includes(k)) : [];
		if (extra.length) throw Error(`worker takes branch, base and model, not ${extra.join(', ')}${extra.includes('brief') ? '; brief stands beside worker' : ''}`);
		if (p.task !== undefined && role !== 'child') throw Error('post takes what, check, points and ticket instead of task');
	}
	if ((action === 'post' && p.item !== undefined) || (action === 'claim' && p.device !== undefined)) fields = 'item device';
	if (typeof fields !== 'string') return;
	const unused = Object.keys(p).filter(k => p[k] !== undefined && k !== 'action' && !fields.split(' ').includes(k));
	if (unused.length) throw Error(`${unused.join(', ')} unused for pool ${action}; omit it or use only ${fields} for this form.${action === 'post' && unused.includes('brief') ? ' For a longer text move a todo: its description goes with it.' : ''}`);
}
