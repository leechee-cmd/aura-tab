import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setStorageData } from '../setup.js';

const mocks = vi.hoisted(() => ({
    toast: vi.fn(),
    testConnection: vi.fn(),
    ensureDir: vi.fn(),
    checkRemoteSync: vi.fn(),
    getLightSyncState: vi.fn(),
    pushLightSync: vi.fn(),
    restoreLightSync: vi.fn(),
    updateLightSyncConfig: vi.fn(),
    confirmDialog: vi.fn(),
    t: vi.fn((key) => key)
}));

vi.mock('../../scripts/platform/i18n.js', () => ({ t: mocks.t }));
vi.mock('../../scripts/shared/toast.js', () => ({ toast: mocks.toast }));
vi.mock('../../scripts/shared/confirm-dialog.js', () => ({ confirmDialog: mocks.confirmDialog }));
vi.mock('../../scripts/shared/webdav-client.js', () => ({
    WebDAVClient: class {
        testConnection() { return mocks.testConnection(); }
        ensureDir() { return mocks.ensureDir(); }
    },
    formatFileSize: (bytes) => `${bytes} B`,
    formatDateTime: (value) => value
}));
vi.mock('../../scripts/platform/light-sync.js', () => ({
    checkRemoteSync: (...args) => mocks.checkRemoteSync(...args),
    getLightSyncState: () => mocks.getLightSyncState(),
    pushLightSync: (...args) => mocks.pushLightSync(...args),
    restoreLightSync: (...args) => mocks.restoreLightSync(...args),
    updateLightSyncConfig: (...args) => mocks.updateLightSyncConfig(...args)
}));

async function flushAsync(rounds = 4) {
    for (let i = 0; i < rounds; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

async function renderData(win) {
    let renderer = null;
    win.registerContentRenderer = vi.fn((key, fn) => {
        if (key === 'data') renderer = fn;
    });
    const { registerDataContent } = await import('../../scripts/domains/settings/content-data.js');
    registerDataContent(win);
    const container = document.createElement('div');
    document.body.appendChild(container);
    await renderer(container, { isCurrent: () => false });
    await flushAsync();
    return container;
}

function fillWebDavForm(container, { url = 'https://dav.example.com' } = {}) {
    container.querySelector('#webdavServerUrl').value = url;
    container.querySelector('#webdavRemoteDir').value = 'LycheeBackups';
    container.querySelector('#webdavUsername').value = 'user';
    container.querySelector('#webdavPassword').value = 'password';
}

const DEFAULT_STATE = {
    enabled: false,
    deviceName: 'Office PC',
    baseRevision: 0,
    lastCheckedAt: 0,
    lastSyncedAt: 0,
    lastError: '',
    pendingRemote: null,
    remoteHead: null,
    history: []
};

describe('Unified WebDAV connect and restore flow', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        document.body.innerHTML = '';
        setStorageData({}, 'local');
        mocks.t.mockImplementation((key) => key);
        mocks.testConnection.mockResolvedValue({ success: true });
        mocks.ensureDir.mockResolvedValue(true);
        mocks.getLightSyncState.mockResolvedValue({ ...DEFAULT_STATE });
        mocks.checkRemoteSync.mockImplementation(async () => {
            mocks.getLightSyncState.mockResolvedValue({
                ...DEFAULT_STATE,
                remoteHead: {
                    filename: 'lychee-sync.json',
                    revision: 5,
                    updatedAt: '2026-12-25T03:04:05Z',
                    deviceName: 'Home PC',
                    size: 2048
                },
                history: [
                    {
                        filename: 'lychee-sync-r4.json',
                        revision: 4,
                        updatedAt: '2026-12-24T03:04:05Z',
                        deviceName: 'Office PC',
                        size: 1024
                    }
                ]
            });
            return { status: 'remote_newer' };
        });
    });

    afterEach(() => {
        document.body.innerHTML = '';
    });

    it('connect checks remote snapshot, shows latest and rollback versions, and scrolls into view', async () => {
        const container = await renderData({});
        fillWebDavForm(container);
        const section = container.querySelector('#lightSyncVersionsSection');
        const scroll = vi.fn();
        section.scrollIntoView = scroll;
        const connectBtn = container.querySelector('#webdavTestConnection');

        expect(section.style.display).toBe('none');
        connectBtn.click();
        await flushAsync();

        expect(mocks.testConnection).toHaveBeenCalledTimes(1);
        expect(mocks.ensureDir).toHaveBeenCalledTimes(1);
        expect(mocks.checkRemoteSync).toHaveBeenCalledWith({ force: true, requireEnabled: false, autoPull: false });
        expect(section.style.display).toBe('');
        expect(container.querySelectorAll('.webdav-version-item')).toHaveLength(2);
        expect(container.querySelectorAll('.light-sync-version-badge')[0]?.textContent).toBe('lightSyncLatestBadge');
        expect(container.querySelectorAll('.light-sync-version-badge')[1]?.textContent).toBe('lightSyncRollbackBadge');
        expect(scroll).toHaveBeenCalledWith({ block: 'nearest', behavior: 'smooth' });
        expect(mocks.toast).toHaveBeenCalledWith('webdavConnectionSuccess', { type: 'success' });
        expect(connectBtn.disabled).toBe(false);
    });

    it('connect with no remote snapshot shows the empty state and prompts accordingly', async () => {
        mocks.checkRemoteSync.mockResolvedValue({ status: 'empty' });
        const container = await renderData({});
        fillWebDavForm(container);
        const scroll = vi.fn();
        container.querySelector('#lightSyncVersionsSection').scrollIntoView = scroll;

        container.querySelector('#webdavTestConnection').click();
        await flushAsync();

        expect(container.querySelector('.webdav-empty')?.textContent).toBe('webdavNoVersions');
        expect(scroll).toHaveBeenCalledWith({ block: 'nearest', behavior: 'smooth' });
        expect(mocks.toast).toHaveBeenCalledWith('webdavConnectedNoVersions', { type: 'success' });
    });

    it('rendered restore button opens confirmation for the chosen rollback snapshot', async () => {
        mocks.confirmDialog.mockResolvedValue(false);
        const container = await renderData({});
        fillWebDavForm(container);
        container.querySelector('#lightSyncVersionsSection').scrollIntoView = vi.fn();

        container.querySelector('#webdavTestConnection').click();
        await flushAsync();
        const restoreButtons = container.querySelectorAll('.webdav-restore-btn');
        restoreButtons[1].click();
        await flushAsync();

        expect(mocks.confirmDialog).toHaveBeenCalledWith('lightSyncHistoryRestoreConfirm', { confirmLabel: 'webdavRestore' });
    });

    it('invalid config does not connect or reveal the versions section', async () => {
        const container = await renderData({});
        fillWebDavForm(container, { url: '' });

        container.querySelector('#webdavTestConnection').click();
        await flushAsync();

        expect(mocks.testConnection).not.toHaveBeenCalled();
        expect(container.querySelector('#lightSyncVersionsSection').style.display).toBe('none');
        expect(mocks.toast).toHaveBeenCalledWith('webdavInvalidUrl', { type: 'error' });
    });

    it('aborts testConnection handling when container detaches before response resolves', async () => {
        let resolveTest;
        mocks.testConnection.mockImplementationOnce(() => new Promise((resolve) => { resolveTest = resolve; }));

        const container = await renderData({});
        fillWebDavForm(container);

        container.querySelector('#webdavTestConnection').click();
        await flushAsync();
        container.remove();
        resolveTest({ success: true });
        await flushAsync();

        expect(mocks.ensureDir).not.toHaveBeenCalled();
        expect(mocks.toast).not.toHaveBeenCalled();
    });

    it('suppresses scroll and toast when container detaches during remote check', async () => {
        let resolveCheck;
        mocks.checkRemoteSync.mockImplementationOnce(() => new Promise((resolve) => { resolveCheck = resolve; }));

        const container = await renderData({});
        fillWebDavForm(container);
        const scroll = vi.fn();
        container.querySelector('#lightSyncVersionsSection').scrollIntoView = scroll;

        container.querySelector('#webdavTestConnection').click();
        await flushAsync();
        container.remove();
        resolveCheck({ status: 'remote_newer' });
        await flushAsync();

        expect(scroll).not.toHaveBeenCalled();
        expect(mocks.toast).not.toHaveBeenCalledWith('webdavConnectionSuccess', { type: 'success' });
    });
});
