import { describe, expect, it } from 'vitest';
import { handlePost, type SyncDeps, type TaskRecord } from '../src/handler';

const SHA_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const SHA_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const SHA_C = 'cccccccccccccccccccccccccccccccccccccccc';
const SHA_X = '1111111111111111111111111111111111111111';
const SHA_Y = '2222222222222222222222222222222222222222';
const ZERO = '0000000000000000000000000000000000000000';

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
	it('rejects missing body, invalid JSON, bad repo, and invalid newSha', () => {
		const h = makeHarness();
		expect(handlePost(undefined, h.deps)).toEqual({ ok: false, error: 'missing_body' });
		expect(handlePost('{not-json', h.deps)).toEqual({ ok: false, error: 'invalid_json' });
		expect(handlePost('null', h.deps)).toEqual({ ok: false, error: 'invalid_json' });
		expect(h.post({ secret: 's3cr3t', repo: 'not-owner-repo', oldSha: SHA_A, newSha: SHA_B })).toEqual({
			ok: false,
			error: 'invalid_repo',
		});
		expect(h.post({ secret: 's3cr3t', repo: 'Malix-Labs/dotfiles', oldSha: SHA_A, newSha: 'short' })).toEqual({
			ok: false,
			error: 'invalid_new_sha',
		});
		expect(h.post({ secret: 's3cr3t', repo: 'Malix-Labs/dotfiles', oldSha: SHA_A, newSha: ZERO })).toEqual({
			ok: false,
			error: 'invalid_new_sha',
		});
	});

	it('fails closed when WEBHOOK_SECRET is unset or mismatched', () => {
		const unconfigured = makeHarness({ props: {} });
		expect(
			unconfigured.post({ secret: 'anything', repo: 'Malix-Labs/dotfiles', oldSha: SHA_A, newSha: SHA_B }),
		).toEqual({
			ok: false,
			error: 'server_misconfigured',
		});

		const h = makeHarness();
		expect(h.post({ secret: 'wrong', repo: 'Malix-Labs/dotfiles', oldSha: SHA_A, newSha: SHA_B })).toEqual({
			ok: false,
			error: 'unauthorized',
		});
		expect(h.tasks).toHaveLength(0);
	});

	it('preserves original old SHA per repo, merges across repos, and resets after completion', () => {
		const h = makeHarness();

		const first = h.post({
			secret: 's3cr3t',
			repo: 'Malix-Labs/dotfiles',
			oldSha: SHA_A,
			newSha: SHA_B,
		});
		expect(first).toEqual({ ok: true, action: 'created', taskId: 't1', count: 1 });
		expect(h.tasks[0]?.title).toBe('Sync Gemini Web Skills');
		expect(h.tasks[0]?.notes).toBe(
			[
				'https://gemini.google.com/customize/skills',
				'',
				'Malix-Labs/dotfiles',
				`old: ${SHA_A}`,
				`new: ${SHA_B}`,
				`https://github.com/Malix-Labs/dotfiles/compare/${SHA_A}...${SHA_B}`,
			].join('\n'),
		);

		const second = h.post({
			secret: 's3cr3t',
			repo: 'Malix-Labs/dotfiles',
			oldSha: SHA_B,
			newSha: SHA_C,
		});
		expect(second).toEqual({ ok: true, action: 'updated', taskId: 't1', count: 1 });
		expect(h.tasks[0]?.notes).toContain(`old: ${SHA_A}\nnew: ${SHA_C}`);
		expect(h.tasks[0]?.notes).toContain(
			`https://github.com/Malix-Labs/dotfiles/compare/${SHA_A}...${SHA_C}`,
		);

		const otherRepo = h.post({
			secret: 's3cr3t',
			repo: 'Malix-Labs/dotfiles-private',
			oldSha: SHA_X,
			newSha: SHA_Y,
		});
		expect(otherRepo).toEqual({ ok: true, action: 'updated', taskId: 't1', count: 2 });
		expect(h.tasks[0]?.notes).toContain(
			`https://github.com/Malix-Labs/dotfiles-private/compare/${SHA_X}...${SHA_Y}`,
		);

		h.tasks[0]!.status = 'completed';
		const next = h.post({
			secret: 's3cr3t',
			repo: 'Malix-Labs/dotfiles',
			oldSha: SHA_C,
			newSha: SHA_X,
		});
		expect(next).toEqual({ ok: true, action: 'created', taskId: 't2', count: 1 });
		expect(h.tasks[1]?.notes).toContain(`old: ${SHA_C}\nnew: ${SHA_X}`);
		expect(h.getReleased()).toBe(4);
	});

	it('handles missing/zero oldSha as unknown without compare link, and adopts real oldSha later', () => {
		const h = makeHarness();
		const dispatch = h.post({
			secret: 's3cr3t',
			repo: 'Malix-Labs/dotfiles',
			oldSha: ZERO,
			newSha: SHA_A,
		});
		expect(dispatch).toEqual({ ok: true, action: 'created', taskId: 't1', count: 1 });
		expect(h.tasks[0]?.notes).toBe(
			['https://gemini.google.com/customize/skills', '', 'Malix-Labs/dotfiles', 'old: unknown', `new: ${SHA_A}`].join(
				'\n',
			),
		);

		const push = h.post({
			secret: 's3cr3t',
			repo: 'Malix-Labs/dotfiles',
			oldSha: SHA_A,
			newSha: SHA_B,
		});
		expect(push).toEqual({ ok: true, action: 'updated', taskId: 't1', count: 1 });
		expect(h.tasks[0]?.notes).toContain(`old: ${SHA_A}\nnew: ${SHA_B}`);
		expect(h.tasks[0]?.notes).toContain(
			`https://github.com/Malix-Labs/dotfiles/compare/${SHA_A}...${SHA_B}`,
		);
	});

	it('returns lock_timeout without mutating tasks when lock is unavailable', () => {
		const h = makeHarness({ tryLock: () => false });
		expect(
			h.post({ secret: 's3cr3t', repo: 'Malix-Labs/dotfiles', oldSha: SHA_A, newSha: SHA_B }),
		).toEqual({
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
			title: 'Sync Gemini Web Skills',
			notes: [
				'https://gemini.google.com/customize/skills',
				'',
				'Malix-Labs/dotfiles',
				`old: ${SHA_A}`,
				`new: ${SHA_B}`,
				`https://github.com/Malix-Labs/dotfiles/compare/${SHA_A}...${SHA_B}`,
			].join('\n'),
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
			oldSha: SHA_B,
			newSha: SHA_C,
		});
		expect(calls).toBe(2);
		expect(res).toEqual({ ok: true, action: 'updated', taskId: 'p2', count: 1 });
		expect(existing.notes).toContain(`old: ${SHA_A}\nnew: ${SHA_C}`);
	});
});
