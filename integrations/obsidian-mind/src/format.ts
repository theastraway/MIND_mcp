// Pure helpers with no Obsidian imports, so they can be tested in plain Node.

export interface TodoLike {
	title: string;
	status: string;
	due_date?: string | null;
	priority?: string | null;
	project_title?: string | null;
}

/** Local calendar date as YYYY-MM-DD. */
export function localDate(d: Date): string {
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function addDays(d: Date, days: number): Date {
	const copy = new Date(d.getTime());
	copy.setDate(copy.getDate() + days);
	return copy;
}

/** Merge settings tags and frontmatter tags into one clean, de-duplicated list. */
export function collectTags(settingTags: string, frontmatterTags: unknown): string[] {
	const raw: string[] = settingTags.split(',');
	if (Array.isArray(frontmatterTags)) {
		for (const t of frontmatterTags) if (typeof t === 'string') raw.push(t);
	} else if (typeof frontmatterTags === 'string') {
		raw.push(...frontmatterTags.split(/[,\s]+/));
	}
	const seen = new Set<string>();
	for (const t of raw) {
		const clean = t.trim().replace(/^#/, '');
		if (clean) seen.add(clean);
	}
	return [...seen];
}

/** Format MIND's answer as an Obsidian callout block. */
export function answerCallout(question: string, answer: string, sources: string[]): string {
	const quote = (text: string) =>
		text
			.split('\n')
			.map((line) => (line.length ? `> ${line}` : '>'))
			.join('\n');
	const parts = [`> [!info] MIND: ${question.replace(/\n+/g, ' ')}`, quote(answer.trim() || '_MIND returned an empty answer._')];
	const clean = sources.filter(Boolean);
	if (clean.length) {
		parts.push('>', '> **Sources**', ...clean.map((s) => `> - ${s}`));
	}
	return `${parts.join('\n')}\n`;
}

/** Split to-dos into due-today and overdue, skipping finished ones. */
export function splitToday<T extends TodoLike>(todos: T[], today: string): { today: T[]; overdue: T[] } {
	const live = todos.filter((t) => t.status !== 'done' && t.due_date);
	return {
		today: live.filter((t) => (t.due_date ?? '').slice(0, 10) === today),
		overdue: live.filter((t) => (t.due_date ?? '').slice(0, 10) < today),
	};
}

function todoLine(t: TodoLike): string {
	const bits: string[] = [];
	if (t.status === 'in_progress') bits.push('in progress');
	if (t.status === 'blocked') bits.push('blocked');
	if (t.priority && t.priority !== 'none') bits.push(`${t.priority} priority`);
	if (t.project_title) bits.push(t.project_title);
	const title = t.title.replace(/\s+/g, ' ').trim();
	return `- [ ] ${title}${bits.length ? ` (${bits.join(', ')})` : ''}`;
}

/** Markdown checklist of today's MIND to-dos, with an overdue section when there is one. */
export function todosMarkdown(split: { today: TodoLike[]; overdue: TodoLike[] }, today: string, maxOverdue = 25): string {
	const lines = [`## MIND to-dos for ${today}`, ''];
	if (split.today.length) lines.push(...split.today.map(todoLine));
	else lines.push('Nothing due today.');
	if (split.overdue.length) {
		const sorted = [...split.overdue].sort((a, b) => (b.due_date ?? '').localeCompare(a.due_date ?? ''));
		lines.push('', `### Overdue (${split.overdue.length})`, '');
		lines.push(...sorted.slice(0, maxOverdue).map((t) => `${todoLine(t)} (due ${(t.due_date ?? '').slice(0, 10)})`));
		if (sorted.length > maxOverdue) lines.push(`- …and ${sorted.length - maxOverdue} more in MIND`);
	}
	return `${lines.join('\n')}\n`;
}
