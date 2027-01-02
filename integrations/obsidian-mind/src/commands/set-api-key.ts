import { App, Modal, Notice, Setting } from 'obsidian';
import type MindPlugin from '../main';

/** Small modal to paste the MIND API key without hunting through settings. */
export class ApiKeyModal extends Modal {
	private value: string;

	constructor(
		app: App,
		private plugin: MindPlugin,
	) {
		super(app);
		this.value = plugin.settings.apiKey;
	}

	onOpen(): void {
		this.titleEl.setText('MIND API key');
		this.contentEl.createEl('p', {
			text: 'Paste your MIND API key. Create one at m-i-n-d.ai → Settings → Developer → API keys.',
		});
		const save = async () => {
			this.plugin.settings.apiKey = this.value.trim();
			await this.plugin.saveSettings();
			this.close();
			new Notice(this.plugin.settings.apiKey ? 'MIND API key saved.' : 'MIND API key cleared.');
		};
		new Setting(this.contentEl).setName('API key').addText((text) => {
			text.inputEl.type = 'password';
			text.inputEl.autocomplete = 'off';
			text.setPlaceholder('Paste your key').setValue(this.value).onChange((v) => (this.value = v));
			text.inputEl.addEventListener('keydown', (evt: KeyboardEvent) => {
				if (evt.key === 'Enter') {
					evt.preventDefault();
					void save();
				}
			});
		});
		new Setting(this.contentEl).addButton((b) => b.setButtonText('Save').setCta().onClick(() => void save()));
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
