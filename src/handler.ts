const GEMINI_SKILLS_URL = 'https://gemini.google.com/customize/skills';
const DEFAULT_TASK_TITLE = 'Sync Gemini Web Skills';
const DEFAULT_TASK_LIST_ID = '@default';
const LOCK_TIMEOUT_MS = 15000;
const FULL_SHA_RE = /^[0-9a-f]{40}$/i;
const ZERO_SHA = '0000000000000000000000000000000000000000';
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export interface TaskRecord {
	id?: string;
	title?: string;
	notes?: string;
	status?: string;
}

export interface TaskListResponse {
	items?: TaskRecord[];
	nextPageToken?: string;
}

export interface HandlerResponse {
	ok: boolean;
	action?: 'created' | 'updated';
	taskId?: string;
	count?: number;
	error?: string;
	detail?: string;
}

export interface RepoDiffEntry {
	repo: string;
	old: string;
	newSha: string;
}

export interface SyncDeps {
	getProperty(key: string): string | null;
	tryLock(timeoutMs: number): boolean;
	releaseLock(): void;
	listTasks(
		taskListId: string,
		params: {
			showCompleted: boolean;
			showHidden: boolean;
			maxResults: number;
			pageToken?: string;
		},
	): TaskListResponse;
	insertTask(task: { title: string; notes: string }, taskListId: string): TaskRecord;
	patchTask(task: { notes: string }, taskListId: string, taskId: string): TaskRecord;
}

function normalizeSha(value: unknown): string | null {
	if (typeof value !== 'string') {
		return null;
	}
	const trimmed = value.trim().toLowerCase();
	if (!FULL_SHA_RE.test(trimmed)) {
		return null;
	}
	return trimmed;
}

export function handlePost(rawBody: string | null | undefined, deps: SyncDeps): HandlerResponse {
	if (!rawBody) {
		return { ok: false, error: 'missing_body' };
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(rawBody);
	} catch {
		return { ok: false, error: 'invalid_json' };
	}

	if (typeof parsed !== 'object' || parsed === null) {
		return { ok: false, error: 'invalid_json' };
	}

	const payload = parsed as Record<string, unknown>;
	const expectedSecret = deps.getProperty('WEBHOOK_SECRET');
	if (!expectedSecret) {
		return { ok: false, error: 'server_misconfigured' };
	}
	if (!secretsEqual(payload.secret, expectedSecret)) {
		return { ok: false, error: 'unauthorized' };
	}

	const repo = typeof payload.repo === 'string' ? payload.repo.trim() : '';
	if (!REPO_RE.test(repo)) {
		return { ok: false, error: 'invalid_repo' };
	}

	const newSha = normalizeSha(payload.newSha);
	if (!newSha || newSha === ZERO_SHA) {
		return { ok: false, error: 'invalid_new_sha' };
	}

	const rawOld = normalizeSha(payload.oldSha);
	const incomingOld = rawOld && rawOld !== ZERO_SHA ? rawOld : 'unknown';

	const taskTitle = deps.getProperty('TASK_TITLE') || DEFAULT_TASK_TITLE;
	const taskListId = deps.getProperty('TASK_LIST_ID') || DEFAULT_TASK_LIST_ID;

	if (!deps.tryLock(LOCK_TIMEOUT_MS)) {
		return { ok: false, error: 'lock_timeout' };
	}

	try {
		const existing = findOpenTask(deps, taskListId, taskTitle);
		const entries = parseRepoEntries(existing?.notes);
		const previous = entries.get(repo);
		const old = previous && previous.old !== 'unknown' ? previous.old : incomingOld;
		entries.set(repo, { repo, old, newSha });

		const sorted = Array.from(entries.values()).sort((a, b) => a.repo.localeCompare(b.repo));
		const notes = buildNotes(sorted);
		if (existing && existing.id) {
			const updated = deps.patchTask({ notes }, taskListId, existing.id);
			return { ok: true, action: 'updated', taskId: updated.id, count: sorted.length };
		}

		const created = deps.insertTask({ title: taskTitle, notes }, taskListId);
		return { ok: true, action: 'created', taskId: created.id, count: sorted.length };
	} catch (err) {
		const detail = err instanceof Error ? err.message : String(err);
		return { ok: false, error: 'tasks_error', detail };
	} finally {
		deps.releaseLock();
	}
}

function findOpenTask(deps: SyncDeps, taskListId: string, title: string): TaskRecord | null {
	let pageToken: string | undefined;
	do {
		const params: {
			showCompleted: boolean;
			showHidden: boolean;
			maxResults: number;
			pageToken?: string;
		} = { showCompleted: false, showHidden: false, maxResults: 100 };
		if (pageToken) {
			params.pageToken = pageToken;
		}
		const res = deps.listTasks(taskListId, params);
		for (const task of res.items || []) {
			if (task.status === 'needsAction' && task.title === title) {
				return task;
			}
		}
		pageToken = res.nextPageToken;
	} while (pageToken);
	return null;
}

export function parseRepoEntries(notes: string | undefined): Map<string, RepoDiffEntry> {
	const entries = new Map<string, RepoDiffEntry>();
	if (!notes) {
		return entries;
	}
	const pattern =
		/^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\nold: ([0-9a-f]{40}|unknown)\nnew: ([0-9a-f]{40})$/gm;
	for (const match of notes.matchAll(pattern)) {
		const repo = match[1];
		const old = match[2];
		const newSha = match[3];
		if (repo && old && newSha) {
			entries.set(repo, { repo, old, newSha });
		}
	}
	return entries;
}

function buildNotes(entries: RepoDiffEntry[]): string {
	const blocks = entries.map((entry) => {
		const lines = [entry.repo, `old: ${entry.old}`, `new: ${entry.newSha}`];
		if (entry.old !== 'unknown') {
			lines.push(`https://github.com/${entry.repo}/compare/${entry.old}...${entry.newSha}`);
		}
		return lines.join('\n');
	});
	return [GEMINI_SKILLS_URL, ...blocks].join('\n\n');
}

function secretsEqual(a: unknown, b: string): boolean {
	if (typeof a !== 'string' || a.length === 0 || b.length === 0) {
		return false;
	}
	const maxLen = Math.max(a.length, b.length);
	let diff = a.length ^ b.length;
	for (let i = 0; i < maxLen; i += 1) {
		diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
	}
	return diff === 0;
}
