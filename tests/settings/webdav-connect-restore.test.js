import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setStorageData } from '../setup.js';

const mocks = vi.hoisted(() => ({
    toast: vi.fn(),
    testConnection: vi.fn(),
    ensureDir: vi.fn(),
    listFiles: vi.fn(),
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
        listFiles() { return mocks.listFiles(); }
        getFile() { return Promise.resolve(null); }
        deleteFile() { return Promise.resolve(false); }
    },
    generateBackupFilename: () => 'lychee-backup_test.zip',
    formatFileSize: (bytes) => `${bytes} B`,
    formatDateTime: (value) => value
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

describe('WebDAV connect and restore flow', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        document.body.innerHTML = '';
        setStorageData({}, 'local');
        mocks.t.mockImplementation((key) => key);
        mocks.testConnection.mockResolvedValue({ success: true });
        mocks.ensureDir.mockResolvedValue(true);
        mocks.listFiles.mockResolvedValue([
            { filename: 'lychee-backup_2026-01-02_03-04-05.zip', lastModified: '2026-01-02T03:04:05Z', contentLength: 2048 },
            { filename: 'lychee-backup_2026-01-01_03-04-05.zip', lastModified: '2026-01-01T03:04:05Z', contentLength: 1024 }
        ]);
    });

    afterEach(() => {
        document.body.innerHTML = '';
    });

    it('connect loads remote versions, scrolls to them, and prompts to choose a backup', async () => {
        const win = {};
        const container = await renderData(win);
        fillWebDavForm(container);
        const section = container.querySelector('#webdavVersionsSection');
        const scroll = vi.fn();
        section.scrollIntoView = scroll;
        const connectBtn = container.querySelector('#webdavTestConnection');

        expect(section.style.display).toBe('none');
        connectBtn.click();
        await flushAsync();

        expect(mocks.testConnection).toHaveBeenCalledTimes(1);
        expect(mocks.ensureDir).toHaveBeenCalledTimes(1);
        expect(mocks.listFiles).toHaveBeenCalledTimes(1);
        expect(section.style.display).toBe('');
        expect(container.querySelectorAll('.webdav-version-item')).toHaveLength(2);
        expect(container.querySelector('.webdav-version-name')?.textContent).toBe('lychee-backup_2026-01-02_03-04-05.zip');
        expect(container.querySelectorAll('.webdav-restore-btn')).toHaveLength(2);
        expect(container.querySelectorAll('.webdav-delete-btn')).toHaveLength(2);
        expect(scroll).toHaveBeenCalledWith({ block: 'nearest', behavior: 'smooth' });
        expect(mocks.toast).toHaveBeenCalledWith('webdavConnectionSuccess', { type: 'success' });
        expect(connectBtn.disabled).toBe(false);
        expect(connectBtn.textContent).toBe('webdavTestConnection');
    });

    it('connect with no remote versions shows the empty list and a no-versions prompt', async () => {
        mocks.listFiles.mockResolvedValue([]);
        const win = {};
        const container = await renderData(win);
        fillWebDavForm(container);
        const scroll = vi.fn();
        container.querySelector('#webdavVersionsSection').scrollIntoView = scroll;

        container.querySelector('#webdavTestConnection').click();
        await flushAsync();

        expect(container.querySelector('.webdav-empty')?.textContent).toBe('webdavNoVersions');
        expect(scroll).toHaveBeenCalledWith({ block: 'nearest', behavior: 'smooth' });
        expect(mocks.toast).toHaveBeenCalledWith('webdavConnectedNoVersions', { type: 'success' });
    });

    it('rendered restore button opens confirmation for the chosen remote backup', async () => {
        mocks.confirmDialog.mockResolvedValue(false);
        const win = {};
        const container = await renderData(win);
        fillWebDavForm(container);
        container.querySelector('#webdavVersionsSection').scrollIntoView = vi.fn();

        container.querySelector('#webdavTestConnection').click();
        await flushAsync();
        const restoreButtons = container.querySelectorAll('.webdav-restore-btn');
        restoreButtons[1].click();
        await flushAsync();

        expect(mocks.confirmDialog).toHaveBeenCalledWith('webdavRestoreConfirm', { confirmLabel: 'webdavRestore' });
    });

    it('invalid config does not connect or reveal the versions section', async () => {
        const win = {};
        const container = await renderData(win);
        fillWebDavForm(container, { url: '' });

        container.querySelector('#webdavTestConnection').click();
        await flushAsync();

        expect(mocks.testConnection).not.toHaveBeenCalled();
        expect(container.querySelector('#webdavVersionsSection').style.display).toBe('none');
        expect(mocks.toast).toHaveBeenCalledWith('webdavInvalidUrl', { type: 'error' });
    });
});
