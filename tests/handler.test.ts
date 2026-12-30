import { describe, expect, it } from 'vitest';
import { handlePost, type SyncDeps, type TaskRecord } from '../src/handler';

function makeHarness(overrides?: Partial<SyncDeps> & { props?: Record<string, string> }) {
	const tasks: TaskRecord[] = [];
	const props: Record<string, string> = overrides?.props ?? { WEBHOOK_SECRET: 's3cr3t' };
	let released = 0;

	const deps: SyncDeps = {
		getProperty: (k) => props[k] ?? null,
		tryLock: () => true,
		releaseLock: () => {
			released += 1;
		},
		listTasks: () => ({ items: tasks.filter((t) => t.status === 'needsAction') }),
		insertTask: (task) => {
			const created: TaskRecord = { id: `t${tasks.length + 1}`, status: 'needsAction', ...task };
			tasks.push(created);
			return created;
		},
		patchTask: (task, _listId, id) => {
			const existing = tasks.find((t) => t.id === id);
			if (!existing) {
				throw new Error(`task not found: ${id}`);
			}
			existing.notes = task.notes;
			return existing;
		},
		nowIso: () => '2026-12-30T11:30:00.000Z',
		...overrides,
	};

	return {
		tasks,
		deps,
		getReleased: () => released,
		post: (body: unknown) => handlePost(JSON.stringify(body), deps),
	};
}

describe('handlePost', () => {
	it('rejects missing body and invalid JSON', () => {
		const h = makeHarness();
		expect(handlePost(undefined, h.deps)).toEqual({ ok: false, error: 'missing_body' });
		expect(handlePost('{not-json', h.deps)).toEqual({ ok: false, error: 'invalid_json' });
		expect(handlePost('null', h.deps)).toEqual({ ok: false, error: 'invalid_json' });
	});

	it('fails closed when WEBHOOK_SECRET is unset or mismatched', () => {
		const unconfigured = makeHarness({ props: {} });
		expect(unconfigured.post({ secret: 'anything', repo: 'r', files: ['a'] })).toEqual({
			ok: false,
			error: 'server_misconfigured',
		});

		const h = makeHarness();
		expect(h.post({ secret: 'wrong', repo: 'r', files: ['a'] })).toEqual({
			ok: false,
			error: 'unauthorized',
		});
		expect(h.tasks).toHaveLength(0);
	});

	it('creates one task, merges across repos, deduplicates, and resets after completion', () => {
		const h = makeHarness();

		const created = h.post({
			secret: 's3cr3t',
			repo: 'Malix-Labs/dotfiles',
			files: ['agents/AGENTS.md'],
			commitUrl: 'https://github.com/Malix-Labs/dotfiles/commit/aaa',
		});
		expect(created).toEqual({ ok: true, action: 'created', taskId: 't1', count: 1 });

		const merged = h.post({
			secret: 's3cr3t',
			repo: 'Malix-Labs/dotfiles-private',
			files: ['skills/personal/SKILL.md'],
			commitUrl: 'https://github.com/Malix-Labs/dotfiles-private/commit/bbb',
		});
		expect(merged).toEqual({ ok: true, action: 'updated', taskId: 't1', count: 2 });

		const deduped = h.post({
			secret: 's3cr3t',
			repo: 'Malix-Labs/dotfiles',
			files: ['agents/AGENTS.md'],
		});
		expect(deduped).toEqual({ ok: true, action: 'updated', taskId: 't1', count: 2 });
		expect(h.tasks).toHaveLength(1);
		expect(h.tasks[0]?.notes).toContain('https://gemini.google.com/customize/skills');
		expect(h.tasks[0]?.notes).toContain('- Malix-Labs/dotfiles: agents/AGENTS.md');
		expect(h.tasks[0]?.notes).toContain('- Malix-Labs/dotfiles-private: skills/personal/SKILL.md');

		h.tasks[0]!.status = 'completed';
		const next = h.post({
			secret: 's3cr3t',
			repo: 'Malix-Labs/dotfiles',
			files: ['agents/skills/decisions/SKILL.md'],
		});
		expect(next).toEqual({ ok: true, action: 'created', taskId: 't2', count: 1 });
		expect(h.tasks).toHaveLength(2);
		expect(h.getReleased()).toBe(4);
	});

	it('returns lock_timeout without mutating tasks when lock is unavailable', () => {
		const h = makeHarness({ tryLock: () => false });
		expect(h.post({ secret: 's3cr3t', repo: 'Malix-Labs/dotfiles', files: ['agents/AGENTS.md'] })).toEqual({
			ok: false,
			error: 'lock_timeout',
		});
		expect(h.tasks).toHaveLength(0);
		expect(h.getReleased()).toBe(0);
	});

	it('follows nextPageToken when searching for an open task', () => {
		let calls = 0;
		const existing: TaskRecord = {
			id: 'p2',
			status: 'needsAction',
			title: 'Sync Gemini Skills',
			notes: 'Pending changes:\n- Malix-Labs/dotfiles: agents/AGENTS.md',
		};
		const h = makeHarness({
			listTasks: (_lid, params) => {
				calls += 1;
				if (!params.pageToken) {
					return {
						items: [{ id: 'p1', status: 'needsAction', title: 'Other task' }],
						nextPageToken: 'page-2',
					};
				}
				return { items: [existing] };
			},
			patchTask: (task, _lid, id) => {
				existing.notes = task.notes;
				return { ...existing, id };
			},
		});

		const res = h.post({
			secret: 's3cr3t',
			repo: 'Malix-Labs/dotfiles',
			files: ['agents/skills/engineering/SKILL.md'],
		});
		expect(calls).toBe(2);
		expect(res).toEqual({ ok: true, action: 'updated', taskId: 'p2', count: 2 });
	});
});
