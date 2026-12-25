import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getStorageData, setStorageData } from '../setup.js';

const remoteFiles = new Map();
const remoteEtags = new Map();
const deleteCalls = [];
const putCalls = [];
const putOptions = [];
const getCalls = [];
const callOrder = [];
let nextPutOverride = null;
let etagCounter = 0;

vi.mock('../../scripts/shared/webdav-client.js', () => ({
    WebDAVClient: class {
        async ensureDir() {
            callOrder.push('ensureDir');
            return true;
        }
        async putFileWithStatus(filename, blob, options = {}) {
            callOrder.push(`put:${filename}`);
            putCalls.push(filename);
            putOptions.push(options);
            if (nextPutOverride) {
                const res = nextPutOverride(filename, blob, options);
                if (res !== undefined) return res;
            }
            const text = await blob.text();
            remoteFiles.set(filename, text);
            const etag = `"etag-${++etagCounter}"`;
            remoteEtags.set(filename, etag);
            return { ok: true, status: 201, etag };
        }
        async putFile(filename, blob, options = {}) {
            const res = await this.putFileWithStatus(filename, blob, options);
            return res.ok;
        }
        async getFileWithStatus(filename) {
            getCalls.push(filename);
            if (!remoteFiles.has(filename)) {
                return { ok: false, status: 404, blob: null, etag: '' };
            }
            const text = remoteFiles.get(filename);
            return {
                ok: true,
                status: 200,
                blob: new Blob([text], { type: 'application/json' }),
                etag: remoteEtags.get(filename) || ''
            };
        }
        async getFile(filename) {
            const res = await this.getFileWithStatus(filename);
            return res.ok ? res.blob : null;
        }
        async deleteFile(filename) {
            deleteCalls.push(filename);
            remoteFiles.delete(filename);
            remoteEtags.delete(filename);
            return true;
        }
    }
}));

import {
    LIGHT_SYNC_ALARM_PUSH,
    LIGHT_SYNC_LATEST_FILE,
    LIGHT_SYNC_MAX_HISTORY,
    LIGHT_SYNC_SCHEMA,
    LIGHT_SYNC_SCHEMA_VERSION,
    LIGHT_SYNC_STATE_KEY,
    WEBDAV_CONFIG_KEY,
    buildWebDAVTargetKey,
    checkRemoteSync,
    computeSyncContentHash,
    dismissRemoteSync,
    getHistoryFilename,
    getLightSyncState,
    isSafeSyncFilename,
    pushLightSync,
    restoreLightSync,
    stripVolatileSyncData,
    updateLightSyncConfig,
    validateSyncSnapshot
} from '../../scripts/platform/light-sync.js';

const VALID_WEBDAV = {
    baseUrl: 'https://dav.example.com',
    remoteDir: 'LycheeBackups',
    username: 'user',
    password: 'secret'
};

describe('light-sync', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.useRealTimers();
        remoteFiles.clear();
        remoteEtags.clear();
        deleteCalls.length = 0;
        putCalls.length = 0;
        putOptions.length = 0;
        getCalls.length = 0;
        callOrder.length = 0;
        nextPutOverride = null;
        etagCounter = 0;
        chrome.alarms = {
            clear: vi.fn(async () => true),
            create: vi.fn(async () => {})
        };
        setStorageData({}, 'sync');
        setStorageData({ [WEBDAV_CONFIG_KEY]: { ...VALID_WEBDAV } }, 'local');
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('computes identical content hashes regardless of key order or quicklinksRevision', async () => {
        const hashA = await computeSyncContentHash({
            b: 2,
            a: { y: 1, x: 0 },
            quicklinksRevision: 'rev_1'
        });
        const hashB = await computeSyncContentHash({
            quicklinksRevision: 'rev_2',
            a: { x: 0, y: 1 },
            b: 2
        });
        expect(hashA).toBe(hashB);
    });

    it('validates safe sync filenames and rejects traversal attempts', () => {
        expect(isSafeSyncFilename('lychee-sync.json')).toBe(true);
        expect(isSafeSyncFilename('lychee-sync-r12.json')).toBe(true);
        expect(isSafeSyncFilename('../secret.json')).toBe(false);
        expect(isSafeSyncFilename('lychee-backup_2026-01-01.zip')).toBe(false);
        expect(isSafeSyncFilename('lychee-sync-r1/evil.json')).toBe(false);
    });

    it('pushes initial snapshot with backgroundSettings and skips unchanged re-push', async () => {
        setStorageData({
            uiTheme: 'dark',
            quicklinksItems: ['qlink_1'],
            qlink_1: { title: 'GitHub', url: 'https://github.com' },
            backgroundSettings: { type: 'unsplash', blur: 8, brightness: 90 }
        }, 'sync');
        await updateLightSyncConfig({ enabled: true, deviceName: 'Office PC' });

        const first = await pushLightSync();
        expect(first.status).toBe('pushed');
        expect(first.state.baseRevision).toBe(1);
        expect(first.state.remoteHead?.filename).toBe(LIGHT_SYNC_LATEST_FILE);
        expect(first.state.remoteHead?.revision).toBe(1);
        expect(remoteFiles.has(LIGHT_SYNC_LATEST_FILE)).toBe(true);

        const uploaded = JSON.parse(remoteFiles.get(LIGHT_SYNC_LATEST_FILE));
        expect(uploaded.schema).toBe(LIGHT_SYNC_SCHEMA);
        expect(uploaded.schemaVersion).toBe(LIGHT_SYNC_SCHEMA_VERSION);
        expect(uploaded.deviceName).toBe('Office PC');
        expect(uploaded.data.backgroundSettings).toEqual({ type: 'unsplash', blur: 8, brightness: 90 });
        expect(uploaded.data.webdavConfig).toBeUndefined();
        expect(uploaded.data.lightSyncState).toBeUndefined();

        putCalls.length = 0;
        const second = await pushLightSync();
        expect(second.status).toBe('up_to_date');
        expect(putCalls).toHaveLength(0);
    });

    it('protects remote snapshot from being overwritten by an uninitialized empty device', async () => {
        remoteFiles.set(LIGHT_SYNC_LATEST_FILE, JSON.stringify({
            schema: LIGHT_SYNC_SCHEMA,
            schemaVersion: LIGHT_SYNC_SCHEMA_VERSION,
            revision: 5,
            updatedAt: '2026-12-25T01:00:00.000Z',
            deviceId: 'dev_office',
            deviceName: 'Office PC',
            contentHash: 'sha256:remote5',
            history: [],
            data: { uiTheme: 'dark', quicklinksItems: ['qlink_1'] }
        }));

        setStorageData({ uiTheme: 'light' }, 'sync');
        await updateLightSyncConfig({ enabled: true, deviceName: 'New Laptop' });

        const result = await pushLightSync();
        expect(result.status).toBe('remote_newer');
        expect(putCalls).toHaveLength(0);
        const state = await getLightSyncState();
        expect(state.pendingRemote?.revision).toBe(5);
        expect(state.pendingRemote?.deviceName).toBe('Office PC');
    });

    it('detects conflict when remote revision advances past baseRevision', async () => {
        setStorageData({
            [WEBDAV_CONFIG_KEY]: { ...VALID_WEBDAV },
            [LIGHT_SYNC_STATE_KEY]: {
                enabled: true,
                deviceId: 'dev_home',
                deviceName: 'Home PC',
                baseRevision: 2,
                lastPushedHash: 'sha256:old_local'
            }
        }, 'local');
        setStorageData({ uiTheme: 'light', quicklinksItems: ['qlink_home'] }, 'sync');
        remoteFiles.set(LIGHT_SYNC_LATEST_FILE, JSON.stringify({
            schema: LIGHT_SYNC_SCHEMA,
            schemaVersion: LIGHT_SYNC_SCHEMA_VERSION,
            revision: 3,
            updatedAt: '2026-12-25T02:00:00.000Z',
            deviceId: 'dev_office',
            deviceName: 'Office PC',
            contentHash: 'sha256:remote3',
            history: [],
            data: { uiTheme: 'dark', quicklinksItems: ['qlink_office'] }
        }));

        const pushRes = await pushLightSync();
        expect(pushRes.status).toBe('conflict');
        expect(putCalls).toHaveLength(0);
        expect(pushRes.state.pendingRemote?.reason).toBe('conflict');
    });

    it('archives previous snapshot and retains only 3 rollback copies', async () => {
        setStorageData({ uiTheme: 'light', step: 0 }, 'sync');
        await updateLightSyncConfig({ enabled: true, deviceName: 'Office PC' });

        for (let step = 1; step <= 5; step++) {
            setStorageData({ uiTheme: 'light', step }, 'sync');
            const res = await pushLightSync();
            expect(res.status).toBe('pushed');
            expect(res.state.baseRevision).toBe(step);
        }

        const latest = JSON.parse(remoteFiles.get(LIGHT_SYNC_LATEST_FILE));
        expect(latest.revision).toBe(5);
        expect(latest.history).toHaveLength(LIGHT_SYNC_MAX_HISTORY);
        expect(latest.history.map((h) => h.revision)).toEqual([4, 3, 2]);
        expect(remoteFiles.has(getHistoryFilename(4))).toBe(true);
        expect(remoteFiles.has(getHistoryFilename(3))).toBe(true);
        expect(remoteFiles.has(getHistoryFilename(2))).toBe(true);
        expect(remoteFiles.has(getHistoryFilename(1))).toBe(false);
        expect(deleteCalls).toContain(getHistoryFilename(1));
    });

    it('respects check cooldown and dismissedRevision', async () => {
        setStorageData({ uiTheme: 'light' }, 'sync');
        await updateLightSyncConfig({ enabled: true, deviceName: 'Phone' });

        remoteFiles.set(LIGHT_SYNC_LATEST_FILE, JSON.stringify({
            schema: LIGHT_SYNC_SCHEMA,
            schemaVersion: LIGHT_SYNC_SCHEMA_VERSION,
            revision: 4,
            updatedAt: '2026-12-25T02:00:00.000Z',
            deviceId: 'dev_office',
            deviceName: 'Office PC',
            contentHash: 'sha256:remote4',
            history: [],
            data: { uiTheme: 'dark' }
        }));

        const firstCheck = await checkRemoteSync({ force: false });
        expect(firstCheck.status).toBe('remote_newer');
        expect(firstCheck.state.pendingRemote?.revision).toBe(4);

        getCalls.length = 0;
        const cooled = await checkRemoteSync({ force: false });
        expect(cooled.status).toBe('cooldown');
        expect(getCalls).toHaveLength(0);

        await dismissRemoteSync(4);
        const forced = await checkRemoteSync({ force: true });
        expect(forced.suppressed).toBe(false);
        expect(forced.state.pendingRemote?.revision).toBe(4);

        await dismissRemoteSync(4);
        // Simulate cooldown expired
        const current = await getLightSyncState();
        setStorageData({
            [WEBDAV_CONFIG_KEY]: { ...VALID_WEBDAV },
            [LIGHT_SYNC_STATE_KEY]: { ...current, lastCheckedAt: 0 }
        }, 'local');
        const suppressed = await checkRemoteSync({ force: false });
        expect(suppressed.suppressed).toBe(true);
        expect(suppressed.state.pendingRemote).toBeNull();
    });

    it('restores only chrome.storage.sync and preserves local webdavConfig and state', async () => {
        setStorageData({ uiTheme: 'light', staleKey: 'remove-me' }, 'sync');
        setStorageData({
            [WEBDAV_CONFIG_KEY]: { ...VALID_WEBDAV },
            localWallpaperFlag: 'keep-me'
        }, 'local');
        await updateLightSyncConfig({ enabled: true, deviceName: 'Phone' });

        const remotePayload = {
            uiTheme: 'dark',
            backgroundSettings: { type: 'color', color: '#111111' },
            quicklinksItems: ['qlink_9']
        };
        const remoteHash = await computeSyncContentHash(remotePayload);
        remoteFiles.set(LIGHT_SYNC_LATEST_FILE, JSON.stringify({
            schema: LIGHT_SYNC_SCHEMA,
            schemaVersion: LIGHT_SYNC_SCHEMA_VERSION,
            revision: 7,
            updatedAt: '2026-12-25T03:00:00.000Z',
            deviceId: 'dev_office',
            deviceName: 'Office PC',
            contentHash: remoteHash,
            history: [],
            data: remotePayload
        }));

        const res = await restoreLightSync();
        expect(res.success).toBe(true);

        const syncData = getStorageData('sync');
        expect(syncData.uiTheme).toBe('dark');
        expect(syncData.backgroundSettings).toEqual({ type: 'color', color: '#111111' });
        expect(syncData.quicklinksItems).toEqual(['qlink_9']);
        expect(syncData.staleKey).toBeUndefined();
        expect(syncData.quicklinksRevision).toMatch(/^sync_/);

        const localData = getStorageData('local');
        expect(localData[WEBDAV_CONFIG_KEY]).toEqual(VALID_WEBDAV);
        expect(localData.localWallpaperFlag).toBe('keep-me');
        expect(localData[LIGHT_SYNC_STATE_KEY].baseRevision).toBe(7);
        expect(localData[LIGHT_SYNC_STATE_KEY].lastAction).toBe('pulled');
    });

    it('keeps baseRevision at head when restoring a rollback copy so next push advances forward', async () => {
        setStorageData({ uiTheme: 'dark', v: 2 }, 'sync');
        await updateLightSyncConfig({ enabled: true, deviceName: 'Office PC' });
        await pushLightSync();
        setStorageData({ uiTheme: 'dark', v: 3 }, 'sync');
        await pushLightSync();

        const rollbackRes = await restoreLightSync(getHistoryFilename(1));
        expect(rollbackRes.success).toBe(true);
        expect(getStorageData('sync').v).toBe(2);
        expect(rollbackRes.state.baseRevision).toBe(2);

        const nextPush = await pushLightSync();
        expect(nextPush.status).toBe('pushed');
        expect(nextPush.state.baseRevision).toBe(3);
    });

    it('silently auto-pulls newer remote snapshot when local has not diverged', async () => {
        setStorageData({ uiTheme: 'light', showSeconds: false }, 'sync');
        await updateLightSyncConfig({ enabled: true, deviceName: 'Home PC' });
        const pushRes = await pushLightSync();
        expect(pushRes.state.baseRevision).toBe(1);

        const remoteData = { uiTheme: 'dark', showSeconds: true };
        remoteFiles.set(LIGHT_SYNC_LATEST_FILE, JSON.stringify({
            schema: LIGHT_SYNC_SCHEMA,
            schemaVersion: LIGHT_SYNC_SCHEMA_VERSION,
            revision: 2,
            updatedAt: '2026-12-25T04:00:00.000Z',
            deviceId: 'dev_phone',
            deviceName: 'Phone · Android',
            contentHash: await computeSyncContentHash(remoteData),
            history: [],
            data: remoteData
        }));

        const checkRes = await checkRemoteSync({ force: true });
        expect(checkRes.status).toBe('auto_pulled');
        expect(checkRes.state.pendingRemote).toBeNull();
        expect(checkRes.state.baseRevision).toBe(2);
        expect(getStorageData('sync').uiTheme).toBe('dark');
        expect(getStorageData('sync').showSeconds).toBe(true);
    });

    it('shows conflict banner instead of auto-pulling when both local and remote diverged', async () => {
        setStorageData({ uiTheme: 'light', showSeconds: false }, 'sync');
        await updateLightSyncConfig({ enabled: true, deviceName: 'Home PC' });
        await pushLightSync();

        // Local change after r1
        setStorageData({ uiTheme: 'light', showSeconds: true, localEdit: true }, 'sync');
        // Remote change to r2
        const remoteData = { uiTheme: 'dark', showSeconds: false };
        remoteFiles.set(LIGHT_SYNC_LATEST_FILE, JSON.stringify({
            schema: LIGHT_SYNC_SCHEMA,
            schemaVersion: LIGHT_SYNC_SCHEMA_VERSION,
            revision: 2,
            updatedAt: '2026-12-25T04:00:00.000Z',
            deviceId: 'dev_phone',
            deviceName: 'Phone · Android',
            contentHash: await computeSyncContentHash(remoteData),
            history: [],
            data: remoteData
        }));

        const checkRes = await checkRemoteSync({ force: true });
        expect(checkRes.status).toBe('conflict');
        expect(checkRes.state.pendingRemote?.reason).toBe('conflict');
        expect(getStorageData('sync').localEdit).toBe(true);
        expect(getStorageData('sync').uiTheme).toBe('light');
    });

    it('C1: re-uploads revision 1 when remote file was deleted even if localHash equals lastPushedHash', async () => {
        const syncData = { uiTheme: 'dark', quicklinksItems: ['q1'] };
        setStorageData(syncData, 'sync');
        await updateLightSyncConfig({ enabled: true, deviceName: 'Office PC' });

        const first = await pushLightSync();
        expect(first.status).toBe('pushed');
        expect(first.state.baseRevision).toBe(1);

        // Simulate remote deletion
        remoteFiles.clear();
        remoteEtags.clear();
        putCalls.length = 0;

        const second = await pushLightSync();
        expect(second.status).toBe('pushed');
        expect(second.state.baseRevision).toBe(1);
        expect(putCalls).toContain(LIGHT_SYNC_LATEST_FILE);
        expect(remoteFiles.has(LIGHT_SYNC_LATEST_FILE)).toBe(true);
    });

    it('C1: resets sync anchors when WebDAV target (baseUrl or remoteDir) changes', async () => {
        setStorageData({ uiTheme: 'dark' }, 'sync');
        await updateLightSyncConfig({ enabled: true, deviceName: 'Office PC' });
        const pushed = await pushLightSync();
        expect(pushed.state.baseRevision).toBe(1);
        expect(pushed.state.targetKey).toBe(buildWebDAVTargetKey(VALID_WEBDAV));

        // Switch remote directory where a newer snapshot already exists
        const otherConfig = { ...VALID_WEBDAV, remoteDir: 'OtherBackups' };
        setStorageData({
            ...getStorageData('local'),
            [WEBDAV_CONFIG_KEY]: otherConfig
        }, 'local');
        remoteFiles.set(LIGHT_SYNC_LATEST_FILE, JSON.stringify({
            schema: LIGHT_SYNC_SCHEMA,
            schemaVersion: LIGHT_SYNC_SCHEMA_VERSION,
            revision: 3,
            updatedAt: '2026-12-25T05:00:00.000Z',
            deviceId: 'dev_other',
            deviceName: 'Other PC',
            contentHash: 'sha256:other',
            history: [],
            data: { uiTheme: 'light' }
        }));

        putCalls.length = 0;
        const result = await pushLightSync();
        expect(result.status).toBe('remote_newer');
        expect(putCalls).toHaveLength(0);
        const state = await getLightSyncState();
        expect(state.targetKey).toBe(buildWebDAVTargetKey(otherConfig));
        expect(state.baseRevision).toBe(0);
        expect(state.lastPushedHash).toBe('');
    });

    it('H1: persists pulled guard before writing chrome.storage.sync and clears push alarm', async () => {
        const remoteData = { uiTheme: 'dark', showSeconds: true };
        remoteFiles.set(LIGHT_SYNC_LATEST_FILE, JSON.stringify({
            schema: LIGHT_SYNC_SCHEMA,
            schemaVersion: LIGHT_SYNC_SCHEMA_VERSION,
            revision: 2,
            updatedAt: '2026-12-25T05:00:00.000Z',
            deviceId: 'dev_phone',
            deviceName: 'Phone',
            contentHash: await computeSyncContentHash(remoteData),
            history: [],
            data: remoteData
        }));

        let observedStateDuringWrite = null;
        const origSet = chrome.storage.sync.set;
        chrome.storage.sync.set = vi.fn(async (items) => {
            observedStateDuringWrite = getStorageData('local')[LIGHT_SYNC_STATE_KEY];
            return origSet(items);
        });

        try {
            const res = await restoreLightSync();
            expect(res.success).toBe(true);
            expect(observedStateDuringWrite?.lastAction).toBe('pulled');
            expect(observedStateDuringWrite?.lastSyncedAt).toBeGreaterThan(0);
            expect(chrome.alarms.clear).toHaveBeenCalledWith(LIGHT_SYNC_ALARM_PUSH);
        } finally {
            chrome.storage.sync.set = origSet;
        }
    });

    it('H2: sends If-Match etag on overwrite and maps 412 to conflict', async () => {
        setStorageData({ uiTheme: 'light', step: 1 }, 'sync');
        await updateLightSyncConfig({ enabled: true, deviceName: 'Office PC' });
        await pushLightSync();
        const savedEtag = remoteEtags.get(LIGHT_SYNC_LATEST_FILE);
        expect(savedEtag).toBeTruthy();

        setStorageData({ uiTheme: 'light', step: 2 }, 'sync');
        putOptions.length = 0;
        nextPutOverride = (filename) => {
            if (filename === LIGHT_SYNC_LATEST_FILE) {
                return { ok: false, status: 412, error: 'precondition_failed' };
            }
            return undefined;
        };

        const res = await pushLightSync();
        expect(res.status).toBe('conflict');
        expect(putOptions[putOptions.length - 1]?.ifMatch).toBe(savedEtag);
        expect(res.state.lastAction).toBe('conflict');
        expect(res.state.pendingRemote?.reason).toBe('conflict');
    });

    it('H2: detects conflict when remote has same revision as baseRevision from another device with different hash', async () => {
        setStorageData({ uiTheme: 'light', local: true }, 'sync');
        setStorageData({
            [WEBDAV_CONFIG_KEY]: { ...VALID_WEBDAV },
            [LIGHT_SYNC_STATE_KEY]: {
                enabled: true,
                deviceId: 'dev_home',
                deviceName: 'Home PC',
                targetKey: buildWebDAVTargetKey(VALID_WEBDAV),
                baseRevision: 3,
                lastPushedHash: 'sha256:old'
            }
        }, 'local');

        remoteFiles.set(LIGHT_SYNC_LATEST_FILE, JSON.stringify({
            schema: LIGHT_SYNC_SCHEMA,
            schemaVersion: LIGHT_SYNC_SCHEMA_VERSION,
            revision: 3,
            updatedAt: '2026-12-25T05:00:00.000Z',
            deviceId: 'dev_office',
            deviceName: 'Office PC',
            contentHash: 'sha256:other',
            history: [],
            data: { uiTheme: 'dark', office: true }
        }));

        const res = await checkRemoteSync({ force: true });
        expect(res.status).toBe('conflict');
        expect(res.state.pendingRemote?.reason).toBe('conflict');
    });

    it('H4: preserves exact HTTP/network error codes from putFileWithStatus', async () => {
        const cases = [
            [{ ok: false, status: 401 }, 'auth_failed'],
            [{ ok: false, status: 403 }, 'auth_failed'],
            [{ ok: false, status: 404 }, 'not_found'],
            [{ ok: false, status: 507 }, 'insufficient_storage'],
            [{ ok: false, status: 503 }, 'http_503'],
            [{ ok: false, status: 0, error: 'timeout' }, 'timeout'],
            [{ ok: false, status: 0, error: 'network_error' }, 'network_error']
        ];

        for (const [mockRes, expectedError] of cases) {
            remoteFiles.clear();
            remoteEtags.clear();
            setStorageData({ uiTheme: 'dark', caseKey: expectedError }, 'sync');
            await updateLightSyncConfig({ enabled: true, deviceName: 'Office PC' });
            nextPutOverride = () => mockRes;

            const result = await pushLightSync();
            expect(result.status).toBe('error');
            expect(result.error).toBe(expectedError);
        }
    });

    it('M2: always recomputes remote contentHash locally instead of trusting remote contentHash field', async () => {
        const localData = { uiTheme: 'light' };
        setStorageData(localData, 'sync');
        const localHash = await computeSyncContentHash(localData);

        remoteFiles.set(LIGHT_SYNC_LATEST_FILE, JSON.stringify({
            schema: LIGHT_SYNC_SCHEMA,
            schemaVersion: LIGHT_SYNC_SCHEMA_VERSION,
            revision: 2,
            updatedAt: '2026-12-25T05:00:00.000Z',
            deviceId: 'dev_office',
            deviceName: 'Office PC',
            contentHash: localHash, // spoofed to match local even though data differs
            history: [],
            data: { uiTheme: 'dark', tampered: true }
        }));

        await updateLightSyncConfig({ enabled: true, deviceName: 'Home PC' });
        const checkRes = await checkRemoteSync({ force: true });
        expect(checkRes.status).toBe('remote_newer');
        expect(checkRes.state.pendingRemote?.contentHash).not.toBe(localHash);
    });

    it('M3: rolls back chrome.storage.sync and restores lightSyncState if restore write fails', async () => {
        const originalSync = { uiTheme: 'light', keep: 'original' };
        setStorageData(originalSync, 'sync');
        await updateLightSyncConfig({ enabled: true, deviceName: 'Home PC' });
        const prevState = await getLightSyncState();

        remoteFiles.set(LIGHT_SYNC_LATEST_FILE, JSON.stringify({
            schema: LIGHT_SYNC_SCHEMA,
            schemaVersion: LIGHT_SYNC_SCHEMA_VERSION,
            revision: 2,
            updatedAt: '2026-12-25T05:00:00.000Z',
            deviceId: 'dev_office',
            deviceName: 'Office PC',
            contentHash: 'sha256:x',
            history: [],
            data: { uiTheme: 'dark', added: 'new' }
        }));

        const origSet = chrome.storage.sync.set;
        let failOnce = true;
        chrome.storage.sync.set = vi.fn(async (items) => {
            if (failOnce) {
                failOnce = false;
                await origSet(items);
                throw new Error('QUOTA_BYTES exceeded');
            }
            return origSet(items);
        });

        try {
            await expect(restoreLightSync()).rejects.toThrow('QUOTA_BYTES exceeded');
            expect(getStorageData('sync').keep).toBe('original');
            expect(getStorageData('sync').added).toBeUndefined();
            const restoredState = await getLightSyncState();
            expect(restoredState.lastAction).toBe(prevState.lastAction);
        } finally {
            chrome.storage.sync.set = origSet;
        }
    });

    it('Low: validates schemaVersion >= 1, strips prototype keys, and calls ensureDir before archiving', async () => {
        expect(validateSyncSnapshot({
            schema: LIGHT_SYNC_SCHEMA,
            schemaVersion: 0,
            revision: 1,
            data: {}
        }).valid).toBe(false);

        const malicious = Object.create(null);
        malicious.safe = 1;
        malicious['__proto__'] = { polluted: true };
        malicious.constructor = 'bad';
        malicious.prototype = 'bad';
        malicious.quicklinksRevision = 'rev_1';
        const cleaned = stripVolatileSyncData(malicious);
        expect(cleaned).toEqual({ safe: 1 });
        expect(Object.hasOwn(cleaned, '__proto__')).toBe(false);
        expect(Object.hasOwn(cleaned, 'constructor')).toBe(false);
        expect(Object.hasOwn(cleaned, 'prototype')).toBe(false);

        setStorageData({ uiTheme: 'light', step: 1 }, 'sync');
        await updateLightSyncConfig({ enabled: true, deviceName: 'Office PC' });
        await pushLightSync();

        callOrder.length = 0;
        setStorageData({ uiTheme: 'light', step: 2 }, 'sync');
        await pushLightSync();
        expect(callOrder[0]).toBe('ensureDir');
        expect(callOrder[1]).toBe(`put:${getHistoryFilename(1)}`);
        expect(callOrder[2]).toBe(`put:${LIGHT_SYNC_LATEST_FILE}`);
    });
});
