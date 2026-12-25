import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    toast: vi.fn(),
    confirmDialog: vi.fn(),
    getLightSyncState: vi.fn(),
    checkRemoteSync: vi.fn(),
    dismissRemoteSync: vi.fn(),
    restoreLightSync: vi.fn(),
    t: vi.fn((key) => {
        const table = {
            lightSyncBannerNewer: 'New snapshot from {device} ({rev})',
            lightSyncBannerConflict: 'Conflict with {device} ({rev})',
            lightSyncRestoreAction: 'Restore',
            lightSyncDismissAction: 'Ignore',
            lightSyncUnknownDevice: 'Another device',
            lightSyncAutoPulled: 'Auto-synced from {device} ({rev})',
            lightSyncRestoring: 'Restoring...',
            lightSyncRestoreSuccess: 'Restored!',
            lightSyncRestoreFailed: 'Restore failed'
        };
        return table[key] ?? key;
    })
}));

vi.mock('../../scripts/platform/i18n.js', () => ({ t: mocks.t }));
vi.mock('../../scripts/shared/toast.js', () => ({
    toast: mocks.toast,
    TOAST_ICONS: { info: '<svg/>', warning: '<svg/>' }
}));
vi.mock('../../scripts/shared/confirm-dialog.js', () => ({
    confirmDialog: mocks.confirmDialog
}));
vi.mock('../../scripts/platform/light-sync.js', () => ({
    LIGHT_SYNC_STATE_KEY: 'lightSyncState',
    LIGHT_SYNC_UPDATED_MESSAGE: 'lightSyncUpdated',
    getLightSyncState: mocks.getLightSyncState,
    checkRemoteSync: mocks.checkRemoteSync,
    dismissRemoteSync: mocks.dismissRemoteSync,
    restoreLightSync: mocks.restoreLightSync
}));

import { initLightSyncUI, refreshLightSyncBanner } from '../../scripts/platform/light-sync-ui.js';

async function flush() {
    for (let i = 0; i < 4; i++) {
        await new Promise((resolve) => setTimeout(resolve, 0));
    }
}

describe('light-sync-ui', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        document.body.innerHTML = '';
        mocks.dismissRemoteSync.mockResolvedValue({});
        mocks.checkRemoteSync.mockResolvedValue({ status: 'up_to_date' });
        mocks.getLightSyncState.mockResolvedValue({
            enabled: true,
            dismissedRevision: 0,
            pendingRemote: null
        });
    });

    afterEach(() => {
        document.body.innerHTML = '';
    });

    it('renders new-snapshot banner and hides it when dismissed', async () => {
        mocks.getLightSyncState.mockResolvedValue({
            enabled: true,
            dismissedRevision: 0,
            pendingRemote: {
                revision: 5,
                deviceName: 'Office PC',
                reason: 'remote_newer'
            }
        });

        await refreshLightSyncBanner();
        const banner = document.getElementById('lightSyncBanner');
        expect(banner).toBeTruthy();
        expect(banner.classList.contains('is-conflict')).toBe(false);
        expect(banner.textContent).toContain('New snapshot from Office PC (r5)');

        banner.querySelector('.light-sync-banner__btn--dismiss').click();
        await flush();

        expect(mocks.dismissRemoteSync).toHaveBeenCalledWith(5);
        expect(document.getElementById('lightSyncBanner')).toBeNull();
    });

    it('handles dismissRemoteSync rejection gracefully without unhandled rejection', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        mocks.dismissRemoteSync.mockRejectedValueOnce(new Error('storage failed'));
        mocks.getLightSyncState.mockResolvedValue({
            enabled: true,
            dismissedRevision: 0,
            pendingRemote: {
                revision: 6,
                deviceName: 'Laptop',
                reason: 'conflict'
            }
        });

        await refreshLightSyncBanner();
        const banner = document.getElementById('lightSyncBanner');
        expect(banner.classList.contains('is-conflict')).toBe(true);
        expect(banner.textContent).toContain('Conflict with Laptop (r6)');

        banner.querySelector('.light-sync-banner__btn--dismiss').click();
        await flush();

        expect(warnSpy).toHaveBeenCalled();
    });

    it('suppresses banner when pendingRemote revision matches dismissedRevision', async () => {
        mocks.getLightSyncState.mockResolvedValue({
            enabled: true,
            dismissedRevision: 5,
            pendingRemote: {
                revision: 5,
                deviceName: 'Office PC',
                reason: 'remote_newer'
            }
        });

        await refreshLightSyncBanner();
        expect(document.getElementById('lightSyncBanner')).toBeNull();
    });

    it('restores remote snapshot after confirmation and reports errors on failure', async () => {
        mocks.getLightSyncState.mockResolvedValue({
            enabled: true,
            dismissedRevision: 0,
            pendingRemote: {
                revision: 8,
                deviceName: 'Phone',
                reason: 'remote_newer'
            }
        });
        mocks.confirmDialog.mockResolvedValueOnce(true);
        mocks.restoreLightSync.mockResolvedValueOnce({ success: false, error: 'network_error' });

        await refreshLightSyncBanner();
        document.querySelector('.light-sync-banner__btn--primary').click();
        await flush();

        expect(mocks.confirmDialog).toHaveBeenCalledTimes(1);
        expect(mocks.restoreLightSync).toHaveBeenCalledTimes(1);
        expect(mocks.toast).toHaveBeenCalledWith('Restore failed', { type: 'error' });
    });

    it('notifies auto-pull on initLightSyncUI', async () => {
        mocks.checkRemoteSync.mockResolvedValueOnce({
            status: 'auto_pulled',
            snapshot: { deviceName: 'Home PC', revision: 9 }
        });

        initLightSyncUI();
        await flush();

        expect(mocks.toast).toHaveBeenCalledWith('Auto-synced from Home PC (r9)', {
            type: 'info',
            duration: 2200
        });
    });
});
