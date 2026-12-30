import { handlePost, type SyncDeps } from './handler';

function getTasksService() {
	const service = Tasks?.Tasks;
	if (!service) {
		throw new Error('Google Tasks advanced service (Tasks v1) is not enabled');
	}
	return service;
}

function createGasDeps(): SyncDeps {
	const props = PropertiesService.getScriptProperties();
	const lock = LockService.getScriptLock();

	return {
		getProperty: (key) => props.getProperty(key),
		tryLock: (timeoutMs) => lock.tryLock(timeoutMs),
		releaseLock: () => {
			if (lock.hasLock()) {
				lock.releaseLock();
			}
		},
		listTasks: (taskListId, params) => getTasksService().list(taskListId, params),
		insertTask: (task, taskListId) => getTasksService().insert(task, taskListId),
		patchTask: (task, taskListId, taskId) => getTasksService().patch(task, taskListId, taskId),
		nowIso: () => new Date().toISOString(),
	};
}

export function doPost(e: GoogleAppsScript.Events.DoPost): GoogleAppsScript.Content.TextOutput {
	const result = handlePost(e?.postData?.contents, createGasDeps());
	return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(
		ContentService.MimeType.JSON,
	);
}
