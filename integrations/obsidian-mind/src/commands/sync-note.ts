import { Notice, TFile } from 'obsidian';
import type MindPlugin from '../main';
import { errorMessage } from '../api';
import { collectTags } from '../format';

/** Send the active note to MIND as a private entry. Re-sending replaces the earlier copy. */
export async function syncActiveNote(plugin: MindPlugin, file: TFile): Promise<void> {
	const content = await plugin.app.vault.cachedRead(file);
	if (!content.trim()) {
		new Notice('This note is empty, so there is nothing to send to MIND.');
		return;
	}
	const frontmatter = plugin.app.metadataCache.getFileCache(file)?.frontmatter;
	const tags = collectTags(plugin.settings.syncTags, frontmatter?.tags);
	const previous = plugin.settings.syncedNotes[file.path];
	const notice = new Notice(
		previous
			? `Updating "${file.basename}" in MIND… This can take up to a minute.`
			: `Sending "${file.basename}" to MIND…`,
		0,
	);
	try {
		const entry = await plugin.client.remember(file.basename, content, tags, previous?.entryId);
		const entryId = entry.entry_id ?? entry.id;
		if (entryId) {
			plugin.settings.syncedNotes[file.path] = { entryId, syncedAt: new Date().toISOString() };
			await plugin.saveSettings();
		}
		notice.hide();
		new Notice(previous ? `Updated "${file.basename}" in MIND.` : `Sent "${file.basename}" to MIND.`);
	} catch (err) {
		notice.hide();
		new Notice(`MIND sync failed: ${errorMessage(err)}`, 8000);
	}
}

/** Keep the note-to-entry link when a note is renamed or moved. */
export async function onRename(plugin: MindPlugin, file: TFile, oldPath: string): Promise<void> {
	const link = plugin.settings.syncedNotes[oldPath];
	if (!link) return;
	delete plugin.settings.syncedNotes[oldPath];
	plugin.settings.syncedNotes[file.path] = link;
	await plugin.saveSettings();
}
