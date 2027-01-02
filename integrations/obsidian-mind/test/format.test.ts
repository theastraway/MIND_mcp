import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays, answerCallout, collectTags, localDate, splitToday, todosMarkdown } from '../src/format.ts';

test('localDate and addDays use the local calendar', () => {
	const d = new Date(2026, 11, 31, 23, 30);
	assert.equal(localDate(d), '2026-12-31');
	assert.equal(localDate(addDays(d, 1)), '2027-01-01');
});

test('collectTags merges settings and frontmatter tags without duplicates', () => {
	assert.deepEqual(collectTags('obsidian, inbox', ['#inbox', 'work']), ['obsidian', 'inbox', 'work']);
	assert.deepEqual(collectTags('', 'a, b c'), ['a', 'b', 'c']);
	assert.deepEqual(collectTags(' , ', undefined), []);
});

test('answerCallout quotes every line and lists sources', () => {
	const out = answerCallout('What is X?', 'Line one\n\nLine two', ['[1] Doc']);
	assert.equal(out, '> [!info] MIND: What is X?\n> Line one\n>\n> Line two\n>\n> **Sources**\n> - [1] Doc\n');
	assert.match(answerCallout('q', '', []), /empty answer/);
});

test('splitToday separates today and overdue and skips done', () => {
	const todos = [
		{ title: 'a', status: 'open', due_date: '2026-12-04' },
		{ title: 'b', status: 'done', due_date: '2026-12-04' },
		{ title: 'c', status: 'in_progress', due_date: '2026-12-01T00:00:00' },
		{ title: 'd', status: 'open', due_date: null },
	];
	const s = splitToday(todos, '2026-12-04');
	assert.deepEqual(s.today.map((t) => t.title), ['a']);
	assert.deepEqual(s.overdue.map((t) => t.title), ['c']);
	const md = todosMarkdown(s, '2026-12-04');
	assert.match(md, /^## MIND to-dos for 2026-12-04/);
	assert.match(md, /- \[ \] a\n/);
	assert.match(md, /### Overdue \(1\)\n\n- \[ \] c \(in progress\) \(due 2026-12-01\)/);
	assert.match(todosMarkdown({ today: [], overdue: [] }, '2026-12-04'), /Nothing due today/);
});
