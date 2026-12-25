import { WebDAVClient } from '../shared/webdav-client.js';
import { setStorageInChunks } from '../shared/storage.js';

export const LIGHT_SYNC_SCHEMA = 'lychee-light-sync';
export const LIGHT_SYNC_SCHEMA_VERSION = 1;
export const LIGHT_SYNC_STATE_KEY = 'lightSyncState';
export const WEBDAV_CONFIG_KEY = 'webdavConfig';
export const LIGHT_SYNC_LATEST_FILE = 'lychee-sync.json';
export const LIGHT_SYNC_MAX_HISTORY = 3;
export const LIGHT_SYNC_CHECK_COOLDOWN_MS = 3 * 60 * 1000;
export const LIGHT_SYNC_REQUEST_TIMEOUT_MS = 15000;
export const LIGHT_SYNC_RETRY_COUNT = 1;
export const LIGHT_SYNC_ALARM_CHECK = 'lightSyncCheck';
export const LIGHT_SYNC_ALARM_PUSH = 'lightSyncPush';
export const LIGHT_SYNC_UPDATED_MESSAGE = 'lightSyncUpdated';

export const VOLATILE_SYNC_KEYS = new Set(['quicklinksRevision']);
const DANGEROUS_SYNC_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SAFE_SYNC_FILENAME_RE = /^lychee-sync(?:-r\d+)?\.json$/;

let _syncQueue = Promise.resolve();

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function enqueueSyncTask(task) {
    const run = () => {
        const locks = globalThis.navigator?.locks;
        if (locks?.request) {
            return locks.request('lychee:light-sync', { mode: 'exclusive' }, task);
        }
        return task();
    };
    const next = _syncQueue.then(run, run);
    _syncQueue = next.catch(() => {});
    return next;
}

function generateDeviceId() {
    try {
        if (globalThis.crypto?.randomUUID) {
            return `dev_${globalThis.crypto.randomUUID().slice(0, 12)}`;
        }
    } catch { /* fallback below */ }
    return `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function detectDefaultDeviceName() {
    try {
        const ua = globalThis.navigator?.userAgent || '';
        const browser = /Edg\//.test(ua)
            ? 'Edge'
            : /Chrome\//.test(ua)
                ? 'Chrome'
                : /Firefox\//.test(ua)
                    ? 'Firefox'
                    : /Safari\//.test(ua)
                        ? 'Safari'
                        : 'Browser';
        const os = /Android/i.test(ua)
            ? 'Android'
            : /iPhone|iPad|iPod/i.test(ua)
                ? 'iOS'
                : /Windows/i.test(ua)
                    ? 'Win'
                    : /Mac OS X|Macintosh/i.test(ua)
                        ? 'Mac'
                        : /Linux/i.test(ua)
                            ? 'Linux'
                            : '';
        return os ? `${browser} · ${os}` : browser;
    } catch {
        return 'Browser';
    }
}

export function createDefaultLightSyncState() {
    return {
        enabled: false,
        deviceId: '',
        deviceName: '',
        targetKey: '',
        baseRevision: 0,
        lastPushedHash: '',
        lastCheckedAt: 0,
        lastSyncedAt: 0,
        lastError: '',
        lastAction: '',
        dismissedRevision: 0,
        pendingRemote: null,
        remoteHead: null,
        history: []
    };
}

function normalizeTargetBaseUrl(baseUrl) {
    const raw = String(baseUrl || '').trim();
    if (!raw) return '';
    try {
        const url = new URL(raw);
        url.search = '';
        url.hash = '';
        return url.toString().replace(/\/+$/, '');
    } catch {
        return raw.replace(/[?#].*$/, '').replace(/\/+$/, '');
    }
}

function sanitizeTargetRemoteDir(dir) {
    if (!dir || typeof dir !== 'string') return 'LycheeBackups';
    const segments = dir
        .split('/')
        .map((seg) => seg.replace(/\\/g, '').replace(/[<>:"|?*]/g, '').trim())
        .filter((seg) => seg && seg !== '.' && seg !== '..');
    return segments.length > 0 ? segments.join('/') : 'LycheeBackups';
}

export function buildWebDAVTargetKey(config) {
    if (!config || typeof config !== 'object') return '';
    const baseUrl = normalizeTargetBaseUrl(config.baseUrl);
    if (!baseUrl) return '';
    return `${baseUrl}|${sanitizeTargetRemoteDir(config.remoteDir)}`;
}

function resetSyncAnchors(state, targetKey = state.targetKey) {
    return {
        ...state,
        targetKey,
        baseRevision: 0,
        lastPushedHash: '',
        dismissedRevision: 0,
        pendingRemote: null,
        remoteHead: null,
        history: []
    };
}

function normalizeRemoteEntry(item, { allowLatest = false } = {}) {
    if (!item || typeof item !== 'object') return null;
    const filename = typeof item.filename === 'string' ? item.filename : '';
    const revision = Number(item.revision);
    if (!isSafeSyncFilename(filename)) return null;
    if (!allowLatest && filename === LIGHT_SYNC_LATEST_FILE) return null;
    if (!Number.isFinite(revision) || revision < (allowLatest ? 1 : 0)) return null;
    return {
        filename,
        revision: Math.floor(revision),
        updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : '',
        deviceName: typeof item.deviceName === 'string' ? item.deviceName : '',
        size: Number.isFinite(item.size) && item.size >= 0 ? item.size : 0
    };
}

function normalizeHistoryEntries(entries) {
    if (!Array.isArray(entries)) return [];
    const seen = new Set();
    const out = [];
    for (const item of entries) {
        const entry = normalizeRemoteEntry(item, { allowLatest: false });
        if (!entry || seen.has(entry.revision)) continue;
        seen.add(entry.revision);
        out.push(entry);
    }
    out.sort((a, b) => b.revision - a.revision);
    return out;
}

function buildRemoteHeadEntry(snapshot, rawSize = 0) {
    return normalizeRemoteEntry({
        filename: LIGHT_SYNC_LATEST_FILE,
        revision: snapshot.revision,
        updatedAt: snapshot.updatedAt,
        deviceName: snapshot.deviceName,
        size: rawSize
    }, { allowLatest: true });
}

export function isSafeSyncFilename(filename) {
    return typeof filename === 'string' && SAFE_SYNC_FILENAME_RE.test(filename);
}

export function getHistoryFilename(revision) {
    return `lychee-sync-r${Math.max(0, Math.floor(Number(revision) || 0))}.json`;
}

export function isValidWebDAVConfig(config) {
    if (!config || typeof config !== 'object') return false;
    if (!config.baseUrl || !config.username) return false;
    try {
        const parsed = new URL(config.baseUrl);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
        return false;
    }
}

function canonicalizeValue(value) {
    if (Array.isArray(value)) {
        return value.map(canonicalizeValue);
    }
    if (isPlainObject(value)) {
        const sorted = {};
        for (const key of Object.keys(value).sort()) {
            const entry = value[key];
            if (typeof entry === 'undefined') continue;
            sorted[key] = canonicalizeValue(entry);
        }
        return sorted;
    }
    return value;
}

export function stripVolatileSyncData(data) {
    if (!isPlainObject(data)) return {};
    const cleaned = {};
    for (const key of Object.keys(data)) {
        if (VOLATILE_SYNC_KEYS.has(key) || DANGEROUS_SYNC_KEYS.has(key)) continue;
        if (typeof data[key] === 'undefined') continue;
        cleaned[key] = data[key];
    }
    return cleaned;
}

function fnv1aHex(str) {
    let hash = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
        hash ^= str.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
}

export async function computeSyncContentHash(data) {
    const payload = JSON.stringify(canonicalizeValue(stripVolatileSyncData(data)));
    try {
        if (globalThis.crypto?.subtle?.digest && typeof TextEncoder !== 'undefined') {
            const bytes = new TextEncoder().encode(payload);
            const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
            const hex = Array.from(new Uint8Array(digest))
                .map((b) => b.toString(16).padStart(2, '0'))
                .join('');
            return `sha256:${hex}`;
        }
    } catch { /* fall through to deterministic hash */ }
    return `fnv1a:${fnv1aHex(payload)}:${payload.length}`;
}

export function validateSyncSnapshot(raw) {
    if (!isPlainObject(raw)) {
        return { valid: false, error: 'invalid_snapshot' };
    }
    if (raw.schema !== LIGHT_SYNC_SCHEMA) {
        return { valid: false, error: 'wrong_schema' };
    }
    const version = Number(raw.schemaVersion);
    if (!Number.isFinite(version) || version < 1) {
        return { valid: false, error: 'invalid_snapshot' };
    }
    if (version > LIGHT_SYNC_SCHEMA_VERSION) {
        return { valid: false, error: 'version_too_new' };
    }
    const revision = Number(raw.revision);
    if (!Number.isFinite(revision) || revision < 1) {
        return { valid: false, error: 'invalid_revision' };
    }
    if (!isPlainObject(raw.data)) {
        return { valid: false, error: 'invalid_data' };
    }
    return {
        valid: true,
        snapshot: {
            schema: LIGHT_SYNC_SCHEMA,
            schemaVersion: version,
            revision: Math.floor(revision),
            updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
            deviceId: typeof raw.deviceId === 'string' ? raw.deviceId : '',
            deviceName: typeof raw.deviceName === 'string' ? raw.deviceName : '',
            contentHash: typeof raw.contentHash === 'string' ? raw.contentHash : '',
            history: normalizeHistoryEntries(raw.history),
            data: raw.data
        }
    };
}

function normalizeState(raw) {
    const defaults = createDefaultLightSyncState();
    if (!isPlainObject(raw)) return defaults;
    return {
        enabled: Boolean(raw.enabled),
        deviceId: typeof raw.deviceId === 'string' ? raw.deviceId : '',
        deviceName: typeof raw.deviceName === 'string' ? raw.deviceName : '',
        targetKey: typeof raw.targetKey === 'string' ? raw.targetKey : '',
        baseRevision: Number.isFinite(raw.baseRevision) && raw.baseRevision >= 0 ? Math.floor(raw.baseRevision) : 0,
        lastPushedHash: typeof raw.lastPushedHash === 'string' ? raw.lastPushedHash : '',
        lastCheckedAt: Number.isFinite(raw.lastCheckedAt) && raw.lastCheckedAt >= 0 ? raw.lastCheckedAt : 0,
        lastSyncedAt: Number.isFinite(raw.lastSyncedAt) && raw.lastSyncedAt >= 0 ? raw.lastSyncedAt : 0,
        lastError: typeof raw.lastError === 'string' ? raw.lastError : '',
        lastAction: typeof raw.lastAction === 'string' ? raw.lastAction : '',
        dismissedRevision: Number.isFinite(raw.dismissedRevision) && raw.dismissedRevision >= 0
            ? Math.floor(raw.dismissedRevision)
            : 0,
        pendingRemote: isPlainObject(raw.pendingRemote) && Number.isFinite(raw.pendingRemote.revision)
            ? {
                revision: Math.floor(raw.pendingRemote.revision),
                updatedAt: typeof raw.pendingRemote.updatedAt === 'string' ? raw.pendingRemote.updatedAt : '',
                deviceId: typeof raw.pendingRemote.deviceId === 'string' ? raw.pendingRemote.deviceId : '',
                deviceName: typeof raw.pendingRemote.deviceName === 'string' ? raw.pendingRemote.deviceName : '',
                contentHash: typeof raw.pendingRemote.contentHash === 'string' ? raw.pendingRemote.contentHash : '',
                reason: raw.pendingRemote.reason === 'conflict' ? 'conflict' : 'remote_newer'
            }
            : null,
        remoteHead: normalizeRemoteEntry(raw.remoteHead, { allowLatest: true }),
        history: normalizeHistoryEntries(raw.history)
    };
}

export async function getLightSyncState() {
    const result = await chrome.storage.local.get({ [LIGHT_SYNC_STATE_KEY]: null });
    return normalizeState(result[LIGHT_SYNC_STATE_KEY]);
}

async function saveLightSyncState(state) {
    const normalized = normalizeState(state);
    await chrome.storage.local.set({ [LIGHT_SYNC_STATE_KEY]: normalized });
    return normalized;
}

async function ensureDeviceIdentity(state) {
    let changed = false;
    const next = { ...state };
    if (!next.deviceId) {
        next.deviceId = generateDeviceId();
        changed = true;
    }
    if (!next.deviceName) {
        next.deviceName = detectDefaultDeviceName();
        changed = true;
    }
    if (changed) {
        return saveLightSyncState(next);
    }
    return next;
}

export async function updateLightSyncConfig(patch = {}) {
    return enqueueSyncTask(async () => {
        const current = await ensureDeviceIdentity(await getLightSyncState());
        const next = { ...current };
        if (typeof patch.enabled === 'boolean') {
            next.enabled = patch.enabled;
        }
        if (typeof patch.deviceName === 'string') {
            next.deviceName = patch.deviceName.trim().slice(0, 48) || detectDefaultDeviceName();
        }
        if (!next.enabled) {
            next.lastError = '';
        }
        return saveLightSyncState(next);
    });
}

async function getWebDAVClient() {
    const result = await chrome.storage.local.get({ [WEBDAV_CONFIG_KEY]: null });
    const config = result[WEBDAV_CONFIG_KEY];
    if (!isValidWebDAVConfig(config)) {
        return { client: null, error: 'webdav_not_configured', targetKey: '' };
    }
    return {
        client: new WebDAVClient(config),
        error: null,
        targetKey: buildWebDAVTargetKey(config)
    };
}

async function reconcileTargetKey(state, targetKey) {
    if (!targetKey) return state;
    if (state.targetKey && state.targetKey !== targetKey) {
        return saveLightSyncState(resetSyncAnchors(state, targetKey));
    }
    if (!state.targetKey) {
        return saveLightSyncState({ ...state, targetKey });
    }
    return state;
}

function getRequestOptions() {
    return {
        timeoutMs: LIGHT_SYNC_REQUEST_TIMEOUT_MS,
        retryCount: LIGHT_SYNC_RETRY_COUNT,
        retryDelayMs: 600
    };
}

function mapHttpError(status, fallback) {
    if (status === 401 || status === 403) return 'auth_failed';
    if (status === 404) return 'not_found';
    if (status === 412) return 'precondition_failed';
    if (status === 507) return 'insufficient_storage';
    if (fallback === 'timeout') return 'timeout';
    if (fallback === 'network_error') return 'network_error';
    if (fallback === 'precondition_failed') return 'precondition_failed';
    if (status >= 500) return `http_${status}`;
    if (status === 0) return 'network_error';
    return `http_${status}`;
}

async function fetchRemoteSnapshot(client, filename = LIGHT_SYNC_LATEST_FILE) {
    if (!isSafeSyncFilename(filename)) {
        return { status: 'error', error: 'invalid_filename' };
    }
    const response = await client.getFileWithStatus(filename, getRequestOptions());
    if (!response.ok) {
        if (response.status === 404) {
            return { status: 'empty' };
        }
        return { status: 'error', error: mapHttpError(response.status, response.error) };
    }
    try {
        const rawText = await response.blob.text();
        const parsed = JSON.parse(rawText);
        const validation = validateSyncSnapshot(parsed);
        if (!validation.valid) {
            return { status: 'error', error: validation.error };
        }
        return { status: 'ok', snapshot: validation.snapshot, rawText, etag: response.etag || '' };
    } catch {
        return { status: 'error', error: 'invalid_json' };
    }
}

function buildPendingRemote(snapshot, reason) {
    return {
        revision: snapshot.revision,
        updatedAt: snapshot.updatedAt,
        deviceId: snapshot.deviceId,
        deviceName: snapshot.deviceName,
        contentHash: snapshot.contentHash,
        reason
    };
}

async function notifyPagesOfSyncUpdate(payload) {
    try {
        if (!chrome?.runtime?.sendMessage) return;
        await chrome.runtime.sendMessage({
            type: LIGHT_SYNC_UPDATED_MESSAGE,
            ...payload
        });
    } catch (error) {
        const msg = error?.message || String(error || '');
        if (
            msg.includes('Could not establish connection') ||
            msg.includes('Receiving end does not exist') ||
            msg.includes('The message port closed')
        ) {
            return;
        }
        console.warn('[LightSync] notify error:', error);
    }
}

async function smartRestoreSyncArea(newData) {
    const currentData = await chrome.storage.sync.get(null);
    const currentKeys = Object.keys(currentData || {});
    const cleaned = stripVolatileSyncData(newData);
    const nextData = {
        ...cleaned,
        quicklinksRevision: `sync_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
    };
    try {
        await setStorageInChunks('sync', nextData);
        const nextKeys = new Set(Object.keys(nextData));
        const keysToRemove = currentKeys.filter((key) => !nextKeys.has(key));
        if (keysToRemove.length > 0) {
            await chrome.storage.sync.remove(keysToRemove);
        }
        return cleaned;
    } catch (error) {
        try {
            const writtenKeys = Object.keys((await chrome.storage.sync.get(null)) || {});
            const originalKeys = new Set(currentKeys);
            const extraKeys = writtenKeys.filter((key) => !originalKeys.has(key));
            if (currentKeys.length > 0) {
                await setStorageInChunks('sync', currentData);
            }
            if (extraKeys.length > 0) {
                await chrome.storage.sync.remove(extraKeys);
            }
        } catch (rollbackError) {
            console.error('[LightSync] rollback failed:', rollbackError);
        }
        throw error;
    }
}

async function restoreWithLoopGuard(state, targetData, buildFinalFields, now) {
    const prevState = { ...state };
    await saveLightSyncState({
        ...state,
        lastAction: 'pulled',
        lastSyncedAt: now
    });
    try {
        const restoredData = await smartRestoreSyncArea(targetData);
        const restoredHash = await computeSyncContentHash(restoredData);
        const nextState = await saveLightSyncState({
            ...state,
            ...buildFinalFields(restoredHash),
            lastCheckedAt: now,
            lastSyncedAt: Date.now(),
            lastError: '',
            lastAction: 'pulled',
            dismissedRevision: 0,
            pendingRemote: null
        });
        try {
            await chrome.alarms?.clear?.(LIGHT_SYNC_ALARM_PUSH);
        } catch { /* ignore if alarms API unavailable */ }
        return nextState;
    } catch (error) {
        await saveLightSyncState(prevState).catch(() => {});
        throw error;
    }
}

export async function checkRemoteSync({ force = false, requireEnabled = true, autoPull = true } = {}) {
    return enqueueSyncTask(async () => {
        const now = Date.now();
        let state = await ensureDeviceIdentity(await getLightSyncState());
        if (requireEnabled && !state.enabled) {
            return { status: 'disabled', state };
        }
        if (!force && state.lastCheckedAt > 0 && now - state.lastCheckedAt < LIGHT_SYNC_CHECK_COOLDOWN_MS) {
            return { status: 'cooldown', state };
        }

        const { client, error: configError, targetKey } = await getWebDAVClient();
        if (!client) {
            state = await saveLightSyncState({ ...state, lastCheckedAt: now, lastError: configError });
            return { status: 'error', error: configError, state };
        }
        state = await reconcileTargetKey(state, targetKey);

        const remote = await fetchRemoteSnapshot(client, LIGHT_SYNC_LATEST_FILE);
        if (remote.status === 'error') {
            state = await saveLightSyncState({ ...state, lastCheckedAt: now, lastError: remote.error });
            return { status: 'error', error: remote.error, state };
        }

        if (remote.status === 'empty') {
            state = await saveLightSyncState({
                ...state,
                lastCheckedAt: now,
                lastError: '',
                lastAction: state.lastAction || 'empty',
                pendingRemote: null,
                remoteHead: null,
                history: []
            });
            return { status: 'empty', state };
        }

        const remoteSnap = remote.snapshot;
        const remoteHead = buildRemoteHeadEntry(remoteSnap, remote.rawText?.length || 0);
        const localData = await chrome.storage.sync.get(null);
        const localHash = await computeSyncContentHash(localData);
        const remoteHash = await computeSyncContentHash(remoteSnap.data);

        if (remoteHash === localHash) {
            state = await saveLightSyncState({
                ...state,
                baseRevision: Math.max(state.baseRevision, remoteSnap.revision),
                lastPushedHash: localHash,
                lastCheckedAt: now,
                lastError: '',
                lastAction: 'up_to_date',
                pendingRemote: null,
                remoteHead,
                history: remoteSnap.history
            });
            return { status: 'up_to_date', state, snapshot: remoteSnap };
        }

        if (remoteSnap.revision > state.baseRevision) {
            const localDiverged = Boolean(state.lastPushedHash && localHash !== state.lastPushedHash);
            const canSilentAutoPull = (
                autoPull &&
                state.enabled &&
                state.baseRevision > 0 &&
                Boolean(state.lastPushedHash) &&
                !localDiverged
            );

            if (canSilentAutoPull) {
                state = await restoreWithLoopGuard(
                    state,
                    remoteSnap.data,
                    (restoredHash) => ({
                        baseRevision: remoteSnap.revision,
                        lastPushedHash: restoredHash,
                        remoteHead,
                        history: remoteSnap.history
                    }),
                    now
                );
                await notifyPagesOfSyncUpdate({
                    status: 'auto_pulled',
                    deviceName: remoteSnap.deviceName,
                    revision: remoteSnap.revision
                });
                return { status: 'auto_pulled', state, snapshot: remoteSnap };
            }

            const reason = localDiverged ? 'conflict' : 'remote_newer';
            const suppressed = !force && state.dismissedRevision === remoteSnap.revision;
            state = await saveLightSyncState({
                ...state,
                lastCheckedAt: now,
                lastError: '',
                lastAction: reason,
                pendingRemote: suppressed ? null : buildPendingRemote({ ...remoteSnap, contentHash: remoteHash }, reason),
                remoteHead,
                history: remoteSnap.history
            });
            if (!suppressed) {
                await notifyPagesOfSyncUpdate({ status: reason, pendingRemote: state.pendingRemote });
            }
            return { status: reason, suppressed, state, snapshot: remoteSnap };
        }

        if (remoteSnap.revision === state.baseRevision && remoteSnap.deviceId !== state.deviceId) {
            const suppressed = !force && state.dismissedRevision === remoteSnap.revision;
            state = await saveLightSyncState({
                ...state,
                lastCheckedAt: now,
                lastError: '',
                lastAction: 'conflict',
                pendingRemote: suppressed ? null : buildPendingRemote({ ...remoteSnap, contentHash: remoteHash }, 'conflict'),
                remoteHead,
                history: remoteSnap.history
            });
            if (!suppressed) {
                await notifyPagesOfSyncUpdate({ status: 'conflict', pendingRemote: state.pendingRemote });
            }
            return { status: 'conflict', suppressed, state, snapshot: remoteSnap };
        }

        state = await saveLightSyncState({
            ...state,
            lastCheckedAt: now,
            lastError: '',
            remoteHead,
            history: remoteSnap.history
        });
        return { status: 'local_ahead', state, snapshot: remoteSnap };
    });
}

export async function pushLightSync({ forceOverwrite = false, requireEnabled = true } = {}) {
    return enqueueSyncTask(async () => {
        const now = Date.now();
        let state = await ensureDeviceIdentity(await getLightSyncState());
        if (requireEnabled && !state.enabled) {
            return { status: 'disabled', state };
        }

        const { client, error: configError, targetKey } = await getWebDAVClient();
        if (!client) {
            state = await saveLightSyncState({ ...state, lastCheckedAt: now, lastError: configError });
            return { status: 'error', error: configError, state };
        }
        state = await reconcileTargetKey(state, targetKey);

        const localData = stripVolatileSyncData(await chrome.storage.sync.get(null));
        const localHash = await computeSyncContentHash(localData);

        const remote = await fetchRemoteSnapshot(client, LIGHT_SYNC_LATEST_FILE);
        if (remote.status === 'error') {
            state = await saveLightSyncState({ ...state, lastCheckedAt: now, lastError: remote.error });
            return { status: 'error', error: remote.error, state };
        }

        let nextRevision = 1;
        let nextHistory = [];
        let evictedHistory = [];
        let remoteEtag = '';

        if (remote.status === 'ok') {
            const remoteSnap = remote.snapshot;
            const remoteHead = buildRemoteHeadEntry(remoteSnap, remote.rawText?.length || 0);
            const remoteHash = await computeSyncContentHash(remoteSnap.data);
            remoteEtag = remote.etag || '';

            if (!forceOverwrite && remoteHash === localHash) {
                state = await saveLightSyncState({
                    ...state,
                    baseRevision: Math.max(state.baseRevision, remoteSnap.revision),
                    lastPushedHash: localHash,
                    lastCheckedAt: now,
                    lastError: '',
                    lastAction: 'up_to_date',
                    pendingRemote: null,
                    remoteHead,
                    history: remoteSnap.history
                });
                return { status: 'up_to_date', state };
            }

            if (!forceOverwrite && state.baseRevision === 0 && remoteSnap.revision > 0) {
                const pendingRemote = buildPendingRemote({ ...remoteSnap, contentHash: remoteHash }, 'remote_newer');
                state = await saveLightSyncState({
                    ...state,
                    lastCheckedAt: now,
                    lastError: '',
                    lastAction: 'remote_newer',
                    pendingRemote,
                    remoteHead,
                    history: remoteSnap.history
                });
                await notifyPagesOfSyncUpdate({ status: 'remote_newer', pendingRemote });
                return { status: 'remote_newer', state, snapshot: remoteSnap };
            }

            if (!forceOverwrite && remoteSnap.revision > state.baseRevision) {
                const pendingRemote = buildPendingRemote({ ...remoteSnap, contentHash: remoteHash }, 'conflict');
                state = await saveLightSyncState({
                    ...state,
                    lastCheckedAt: now,
                    lastError: '',
                    lastAction: 'conflict',
                    pendingRemote,
                    remoteHead,
                    history: remoteSnap.history
                });
                await notifyPagesOfSyncUpdate({ status: 'conflict', pendingRemote });
                return { status: 'conflict', state, snapshot: remoteSnap };
            }
        }

        const dirOk = await client.ensureDir();
        if (!dirOk) {
            state = await saveLightSyncState({ ...state, lastCheckedAt: now, lastError: 'dir_create_failed' });
            return { status: 'error', error: 'dir_create_failed', state };
        }

        if (remote.status === 'ok') {
            const remoteSnap = remote.snapshot;
            // Archive previous snapshot before overwriting latest so rollback copies are never lost on mid-push failure.
            const prevFilename = getHistoryFilename(remoteSnap.revision);
            const prevBlob = new Blob([remote.rawText], { type: 'application/json' });
            const archiveRes = await client.putFileWithStatus(prevFilename, prevBlob, getRequestOptions());
            if (!archiveRes.ok) {
                const archiveError = (archiveRes.status || archiveRes.error)
                    ? mapHttpError(archiveRes.status, archiveRes.error)
                    : 'history_backup_failed';
                state = await saveLightSyncState({ ...state, lastCheckedAt: now, lastError: archiveError });
                return { status: 'error', error: archiveError, state };
            }

            const prevEntry = {
                filename: prevFilename,
                revision: remoteSnap.revision,
                updatedAt: remoteSnap.updatedAt,
                deviceName: remoteSnap.deviceName,
                size: prevBlob.size
            };
            const combined = normalizeHistoryEntries([prevEntry, ...remoteSnap.history]);
            nextHistory = combined.slice(0, LIGHT_SYNC_MAX_HISTORY);
            evictedHistory = combined.slice(LIGHT_SYNC_MAX_HISTORY);
            nextRevision = Math.max(remoteSnap.revision, state.baseRevision) + 1;
        }

        const snapshot = {
            schema: LIGHT_SYNC_SCHEMA,
            schemaVersion: LIGHT_SYNC_SCHEMA_VERSION,
            revision: nextRevision,
            updatedAt: new Date(now).toISOString(),
            deviceId: state.deviceId,
            deviceName: state.deviceName,
            contentHash: localHash,
            history: nextHistory,
            data: localData
        };
        const blob = new Blob([JSON.stringify(snapshot)], { type: 'application/json' });
        const uploadOptions = {
            ...getRequestOptions(),
            ...(remoteEtag ? { ifMatch: remoteEtag } : {})
        };
        const uploadRes = await client.putFileWithStatus(LIGHT_SYNC_LATEST_FILE, blob, uploadOptions);
        if (!uploadRes.ok) {
            if (uploadRes.status === 412) {
                const latest = await fetchRemoteSnapshot(client, LIGHT_SYNC_LATEST_FILE);
                const pendingRemote = latest.status === 'ok'
                    ? buildPendingRemote({
                        ...latest.snapshot,
                        contentHash: await computeSyncContentHash(latest.snapshot.data)
                    }, 'conflict')
                    : state.pendingRemote;
                state = await saveLightSyncState({
                    ...state,
                    lastCheckedAt: now,
                    lastError: '',
                    lastAction: 'conflict',
                    pendingRemote,
                    ...(latest.status === 'ok'
                        ? {
                            remoteHead: buildRemoteHeadEntry(latest.snapshot, latest.rawText?.length || 0),
                            history: latest.snapshot.history
                        }
                        : {})
                });
                await notifyPagesOfSyncUpdate({ status: 'conflict', pendingRemote });
                return { status: 'conflict', state, ...(latest.status === 'ok' ? { snapshot: latest.snapshot } : {}) };
            }
            const uploadError = (uploadRes.status || uploadRes.error)
                ? mapHttpError(uploadRes.status, uploadRes.error)
                : 'upload_failed';
            state = await saveLightSyncState({ ...state, lastCheckedAt: now, lastError: uploadError });
            return { status: 'error', error: uploadError, state };
        }

        // Best-effort pruning of history files beyond MAX_HISTORY.
        for (const old of evictedHistory) {
            try {
                await client.deleteFile(old.filename, { timeoutMs: 10000 });
            } catch { /* ignore cleanup failure */ }
        }

        state = await saveLightSyncState({
            ...state,
            baseRevision: nextRevision,
            lastPushedHash: localHash,
            lastCheckedAt: now,
            lastSyncedAt: now,
            lastError: '',
            lastAction: 'pushed',
            dismissedRevision: 0,
            pendingRemote: null,
            remoteHead: buildRemoteHeadEntry(snapshot, blob.size),
            history: nextHistory
        });
        await notifyPagesOfSyncUpdate({ status: 'pushed', state });
        return { status: 'pushed', state, snapshot };
    });
}

export async function restoreLightSync(filename = LIGHT_SYNC_LATEST_FILE) {
    return enqueueSyncTask(async () => {
        const now = Date.now();
        let state = await ensureDeviceIdentity(await getLightSyncState());

        if (!isSafeSyncFilename(filename)) {
            return { success: false, error: 'invalid_filename', state };
        }

        const { client, error: configError, targetKey } = await getWebDAVClient();
        if (!client) {
            state = await saveLightSyncState({ ...state, lastError: configError });
            return { success: false, error: configError, state };
        }
        state = await reconcileTargetKey(state, targetKey);

        const target = await fetchRemoteSnapshot(client, filename);
        if (target.status !== 'ok') {
            const error = target.status === 'empty' ? 'not_found' : target.error;
            state = await saveLightSyncState({ ...state, lastError: error });
            return { success: false, error, state };
        }

        // When restoring a rollback copy, read latest metadata so baseRevision tracks the head and the next push advances cleanly.
        let headRevision = target.snapshot.revision;
        let history = target.snapshot.history;
        let remoteHead = buildRemoteHeadEntry(target.snapshot, target.rawText?.length || 0);
        if (filename !== LIGHT_SYNC_LATEST_FILE) {
            const latest = await fetchRemoteSnapshot(client, LIGHT_SYNC_LATEST_FILE);
            if (latest.status === 'ok') {
                headRevision = Math.max(latest.snapshot.revision, target.snapshot.revision);
                history = latest.snapshot.history;
                remoteHead = buildRemoteHeadEntry(latest.snapshot, latest.rawText?.length || 0);
            }
        }

        state = await restoreWithLoopGuard(
            state,
            target.snapshot.data,
            (restoredHash) => ({
                baseRevision: headRevision,
                lastPushedHash: filename === LIGHT_SYNC_LATEST_FILE ? restoredHash : '',
                remoteHead,
                history
            }),
            now
        );
        await notifyPagesOfSyncUpdate({ status: 'pulled', state });
        return { success: true, state, snapshot: target.snapshot };
    });
}

export async function dismissRemoteSync(revision) {
    return enqueueSyncTask(async () => {
        const current = await getLightSyncState();
        const rev = Number.isFinite(revision) && revision > 0 ? Math.floor(revision) : (current.pendingRemote?.revision || 0);
        return saveLightSyncState({
            ...current,
            dismissedRevision: Math.max(current.dismissedRevision, rev),
            pendingRemote: null
        });
    });
}
