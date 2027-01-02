import { MarkdownView, Plugin, TFile } from 'obsidian';
import { MindClient } from './api';
import { DEFAULT_SETTINGS, MindSettings, MindSettingTab } from './settings';
import { askMind } from './commands/ask-mind';
import { ApiKeyModal } from './commands/set-api-key';
import { onRename, syncActiveNote } from './commands/sync-note';
import { todayTodos } from './commands/today-todos';

export default class MindPlugin extends Plugin {
	settings!: MindSettings;
	client!: MindClient;

	async onload(): Promise<void> {
		await this.loadSettings();
		this.client = new MindClient(this.settings);
		this.addSettingTab(new MindSettingTab(this.app, this));

		this.addCommand({
			id: 'sync-active-note',
			name: 'Sync active note',
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				if (!file || file.extension !== 'md') return false;
				if (!checking) void syncActiveNote(this, file);
				return true;
			},
		});

		this.addCommand({
			id: 'ask',
			name: 'Ask a question and insert the answer',
			editorCallback: (editor) => askMind(this, editor),
		});

		this.addCommand({
			id: 'today-todos',
			name: 'Get today\'s to-dos',
			callback: () => {
				const view = this.app.workspace.getActiveViewOfType(MarkdownView);
				void todayTodos(this, view?.getMode() === 'source' ? view.editor : null);
			},
		});

		this.addCommand({
			id: 'set-api-key',
			name: 'Set API key',
			callback: () => new ApiKeyModal(this.app, this).open(),
		});

		this.registerEvent(
			this.app.vault.on('rename', (file, oldPath) => {
				if (file instanceof TFile) void onRename(this, file, oldPath);
			}),
		);
	}

	onunload(): void {
		// Nothing to clean up: commands, events and the settings tab are released by Obsidian.
	}

	async loadSettings(): Promise<void> {
		const saved = ((await this.loadData()) ?? {}) as Partial<MindSettings>;
		this.settings = { ...DEFAULT_SETTINGS, ...saved, syncedNotes: { ...(saved.syncedNotes ?? {}) } };
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}
}
