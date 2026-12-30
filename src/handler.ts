const GEMINI_SKILLS_URL = 'https://gemini.google.com/customize/skills';
const DEFAULT_TASK_TITLE = 'Sync Gemini Skills';
const DEFAULT_TASK_LIST_ID = '@default';
const MAX_FILES_PER_REQUEST = 50;
const LOCK_TIMEOUT_MS = 15000;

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
	nowIso(): string;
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
	if (!repo || repo.length > 200) {
		return { ok: false, error: 'invalid_repo' };
	}

	const rawFiles = Array.isArray(payload.files) ? payload.files : [];
	const incomingFiles = rawFiles
		.filter((f): f is string => typeof f === 'string' && f.trim().length > 0 && f.length <= 300)
		.map((f) => f.trim().replace(/[\r\n]/g, ' '))
		.slice(0, MAX_FILES_PER_REQUEST);

	if (incomingFiles.length === 0) {
		return { ok: false, error: 'no_files' };
	}

	const commitUrl =
		typeof payload.commitUrl === 'string' && /^https:\/\/github\.com\//.test(payload.commitUrl)
			? payload.commitUrl.trim()
			: '';
	const taskTitle = deps.getProperty('TASK_TITLE') || DEFAULT_TASK_TITLE;
	const taskListId = deps.getProperty('TASK_LIST_ID') || DEFAULT_TASK_LIST_ID;

	if (!deps.tryLock(LOCK_TIMEOUT_MS)) {
		return { ok: false, error: 'lock_timeout' };
	}

	try {
		const existing = findOpenTask(deps, taskListId, taskTitle);
		const pending = parsePendingEntries(existing?.notes);
		for (const file of incomingFiles) {
			pending.add(`${repo}: ${file}`);
		}

		const notes = buildNotes(Array.from(pending).sort(), commitUrl, deps.nowIso());
		if (existing && existing.id) {
			const updated = deps.patchTask({ notes }, taskListId, existing.id);
			return { ok: true, action: 'updated', taskId: updated.id, count: pending.size };
		}

		const created = deps.insertTask({ title: taskTitle, notes }, taskListId);
		return { ok: true, action: 'created', taskId: created.id, count: pending.size };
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

export function parsePendingEntries(notes: string | undefined): Set<string> {
	const entries = new Set<string>();
	if (!notes) {
		return entries;
	}
	for (const line of notes.split('\n')) {
		const match = line.match(/^- ([^:\s]+): (.+)$/);
		if (match) {
			entries.add(`${match[1]}: ${match[2]}`);
		}
	}
	return entries;
}

function buildNotes(entries: string[], commitUrl: string, timestamp: string): string {
	const lines = [
		'Upload updated skills/instructions in Gemini Web:',
		GEMINI_SKILLS_URL,
		'',
		'Pending changes:',
		...entries.map((entry) => `- ${entry}`),
	];
	lines.push('', commitUrl ? `Last push: ${commitUrl} (${timestamp})` : `Last push: ${timestamp}`);
	return lines.join('\n');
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
