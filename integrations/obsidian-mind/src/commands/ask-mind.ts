import { App, Editor, Modal, Notice, Setting } from 'obsidian';
import type MindPlugin from '../main';
import { errorMessage } from '../api';
import { answerCallout } from '../format';

class QuestionModal extends Modal {
	private question: string;

	constructor(
		app: App,
		initial: string,
		private onSubmit: (question: string) => void,
	) {
		super(app);
		this.question = initial;
	}

	onOpen(): void {
		this.titleEl.setText('Ask MIND');
		const submit = () => {
			const q = this.question.trim();
			if (!q) return;
			this.close();
			this.onSubmit(q);
		};
		new Setting(this.contentEl).setName('Question').addTextArea((text) => {
			text.inputEl.rows = 3;
			text.setPlaceholder('Ask about your notes, people or projects').setValue(this.question).onChange((v) => (this.question = v));
			text.inputEl.addEventListener('keydown', (evt: KeyboardEvent) => {
				if (evt.key === 'Enter' && !evt.shiftKey) {
					evt.preventDefault();
					submit();
				}
			});
			window.setTimeout(() => text.inputEl.focus(), 0);
		});
		new Setting(this.contentEl).addButton((b) => b.setButtonText('Ask').setCta().onClick(submit));
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

/** Ask MIND a question (prefilled with the selection) and insert the answer at the cursor. */
export function askMind(plugin: MindPlugin, editor: Editor): void {
	const selection = editor.getSelection();
	new QuestionModal(plugin.app, selection, (question) => {
		void runQuery(plugin, editor, question, selection.length > 0);
	}).open();
}

async function runQuery(plugin: MindPlugin, editor: Editor, question: string, hadSelection: boolean): Promise<void> {
	const notice = new Notice('Asking MIND…', 0);
	try {
		const result = await plugin.client.query(question);
		const block = answerCallout(question, result.response ?? '', result.sources ?? []);
		if (hadSelection) {
			// Keep the selected text and put the answer under it.
			const end = editor.getCursor('to');
			editor.setCursor(end);
			editor.replaceRange(`\n\n${block}`, end);
		} else {
			const cursor = editor.getCursor();
			const prefix = cursor.ch > 0 ? '\n\n' : '';
			editor.replaceRange(`${prefix}${block}`, cursor);
		}
		notice.hide();
	} catch (err) {
		notice.hide();
		new Notice(`MIND could not answer: ${errorMessage(err)}`, 8000);
	}
}
