import { App, PluginSettingTab, Setting } from 'obsidian';
import type MindPlugin from './main';

export const DEFAULT_BASE_URL = 'https://m-i-n-d.ai';

/** One synced note: the MIND entry that currently holds its content. */
export interface SyncedNote {
	entryId: string;
	syncedAt: string;
}

export interface MindSettings {
	apiKey: string;
	baseUrl: string;
	/** Comma-separated tags added to every synced note. */
	syncTags: string;
	/** Vault path -> latest MIND entry id, so a re-sync replaces the earlier copy. */
	syncedNotes: Record<string, SyncedNote>;
}

export const DEFAULT_SETTINGS: MindSettings = {
	apiKey: '',
	baseUrl: DEFAULT_BASE_URL,
	syncTags: 'obsidian',
	syncedNotes: {},
};

export class MindSettingTab extends PluginSettingTab {
	plugin: MindPlugin;

	constructor(app: App, plugin: MindPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl)
			.setName('API key')
			.setDesc(
				'Your MIND API key (starts with mind_). Create one at m-i-n-d.ai → Settings → Developer → API keys. It is stored in this vault\'s plugin data.',
			)
			.addText((text) => {
				text.inputEl.type = 'password';
				text.inputEl.autocomplete = 'off';
				text
					.setPlaceholder('Paste your key')
					.setValue(this.plugin.settings.apiKey)
					.onChange(async (value) => {
						this.plugin.settings.apiKey = value.trim();
						await this.plugin.saveSettings();
					});
			});

		new Setting(containerEl)
			.setName('Server URL')
			.setDesc('Leave as is unless you self-host.')
			.addText((text) =>
				text
					.setPlaceholder(DEFAULT_BASE_URL)
					.setValue(this.plugin.settings.baseUrl)
					.onChange(async (value) => {
						this.plugin.settings.baseUrl = value.trim() || DEFAULT_BASE_URL;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName('Tags for synced notes')
			.setDesc('Comma-separated tags added to every note you sync. Tags in the note\'s frontmatter are added too.')
			.addText((text) =>
				text
					.setPlaceholder('For example: inbox, reading')
					.setValue(this.plugin.settings.syncTags)
					.onChange(async (value) => {
						this.plugin.settings.syncTags = value;
						await this.plugin.saveSettings();
					}),
			);

		const synced = Object.keys(this.plugin.settings.syncedNotes).length;
		new Setting(containerEl)
			.setName('Synced notes')
			.setDesc(
				`${synced} note${synced === 1 ? '' : 's'} linked to MIND entries. Forgetting the links makes the next sync create new entries instead of replacing the earlier ones. Nothing is deleted from MIND.`,
			)
			.addButton((button) =>
				button.setButtonText('Forget links').onClick(async () => {
					this.plugin.settings.syncedNotes = {};
					await this.plugin.saveSettings();
					this.display();
				}),
			);
	}
}
