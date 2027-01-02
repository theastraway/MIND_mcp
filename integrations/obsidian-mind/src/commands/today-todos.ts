import { Editor, Notice } from 'obsidian';
import type MindPlugin from '../main';
import { errorMessage } from '../api';
import { addDays, localDate, splitToday, todosMarkdown } from '../format';

/**
 * Fetch today's MIND to-dos. With an open editor the list is inserted at the cursor
 * as a checklist; otherwise it is shown in a notice.
 */
export async function todayTodos(plugin: MindPlugin, editor: Editor | null): Promise<void> {
	const now = new Date();
	const today = localDate(now);
	const notice = new Notice('Loading today\'s to-dos from MIND…', 0);
	try {
		const todos = await plugin.client.todosDueBefore(localDate(addDays(now, 1)));
		const split = splitToday(todos, today);
		notice.hide();
		if (editor) {
			editor.replaceRange(todosMarkdown(split, today), editor.getCursor());
			return;
		}
		if (!split.today.length) {
			new Notice(`Nothing due today in MIND.${split.overdue.length ? ` ${split.overdue.length} overdue.` : ''}`, 8000);
			return;
		}
		const shown = split.today.slice(0, 10).map((t) => `• ${t.title}`);
		if (split.today.length > 10) shown.push(`…and ${split.today.length - 10} more`);
		new Notice(`Due today in MIND (${split.today.length}):\n${shown.join('\n')}`, 15000);
	} catch (err) {
		notice.hide();
		new Notice(`Could not load to-dos: ${errorMessage(err)}`, 8000);
	}
}
