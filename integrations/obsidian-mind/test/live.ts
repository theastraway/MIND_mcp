// Live smoke test against the MIND API with the plugin's real client.
// Usage: MIND_API_KEY=... node test/live.mjs  (built by `npm run test:live`)
// Creates one test entry, re-sends it (superseding the first), asks a question,
// lists today's to-dos, and prints the entry ids so the caller can clean them up.
import { MindClient } from '../src/api';
import { addDays, localDate, splitToday } from '../src/format';
import { DEFAULT_SETTINGS } from '../src/settings';


async function main(): Promise<void> {
	const apiKey = process.env.MIND_API_KEY ?? '';
	if (!apiKey) throw new Error('MIND_API_KEY is not set');
	const client = new MindClient({ ...DEFAULT_SETTINGS, apiKey, baseUrl: process.env.MIND_BASE_URL ?? DEFAULT_SETTINGS.baseUrl });

	const title = 'Obsidian plugin live test note';
	const first = await client.remember(title, 'Obsidian plugin live test, first version. Safe to delete.', ['obsidian', 'test']);
	const firstId = first.entry_id ?? first.id;
	console.log('send ok', firstId);

	const second = await client.remember(title, 'Obsidian plugin live test, second version. Safe to delete.', ['obsidian', 'test'], firstId);
	const secondId = second.entry_id ?? second.id;
	console.log('resend ok', secondId, 'supersedes', firstId, JSON.stringify((second as Record<string, unknown>).superseded ?? null));

	const answer = await client.query('What is the MIND Raycast extension and which commands does it have?');
	console.log('ask ok', (answer.response ?? '').slice(0, 160).replace(/\n/g, ' '), '| sources', (answer.sources ?? []).length);

	const now = new Date();
	const todos = await client.todosDueBefore(localDate(addDays(now, 1)));
	const split = splitToday(todos, localDate(now));
	console.log('todos ok fetched', todos.length, 'today', split.today.length, 'overdue', split.overdue.length);

	console.log(`CLEANUP ${firstId} ${secondId}`);
}

main().catch((err: unknown) => {
	console.error('LIVE TEST FAILED', err);
	process.exit(1);
});
