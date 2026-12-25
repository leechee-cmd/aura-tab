import { t } from './i18n.js';
import { confirmDialog } from '../shared/confirm-dialog.js';
import { toast, TOAST_ICONS } from '../shared/toast.js';
import {
    LIGHT_SYNC_STATE_KEY,
    LIGHT_SYNC_UPDATED_MESSAGE,
    checkRemoteSync,
    dismissRemoteSync,
    getLightSyncState,
    restoreLightSync
} from './light-sync.js';

const BANNER_ID = 'lightSyncBanner';
let _initialized = false;
let _restoreInProgress = false;

function formatTemplate(template, vars = {}) {
    return String(template || '').replace(/\{(\w+)\}/g, (_match, key) => {
        return Object.hasOwn(vars, key) ? String(vars[key]) : '';
    });
}

function getBannerText(pending) {
    const device = pending.deviceName || t('lightSyncUnknownDevice') || 'Another device';
    const revision = `r${pending.revision}`;
    if (pending.reason === 'conflict') {
        const template = t('lightSyncBannerConflict') || 'Sync conflict detected ({device}, {rev})';
        return formatTemplate(template, { device, rev: revision });
    }
    const template = t('lightSyncBannerNewer') || 'New sync snapshot available from {device} ({rev})';
    return formatTemplate(template, { device, rev: revision });
}

function removeBanner() {
    const existing = document.getElementById(BANNER_ID);
    if (existing) {
        existing.remove();
    }
}

function renderBanner(pending) {
    if (!pending || !pending.revision) {
        removeBanner();
        return;
    }

    const doc = document;
    let banner = doc.getElementById(BANNER_ID);
    const isConflict = pending.reason === 'conflict';

    if (!banner) {
        banner = doc.createElement('div');
        banner.id = BANNER_ID;
        banner.setAttribute('role', 'status');
        banner.setAttribute('aria-live', 'polite');
        doc.body.appendChild(banner);
    }

    banner.className = `light-sync-banner${isConflict ? ' is-conflict' : ''}`;
    banner.dataset.revision = String(pending.revision);

    const content = doc.createElement('div');
    content.className = 'toast-content';

    const iconWrapper = doc.createElement('span');
    iconWrapper.className = 'toast-icon';
    iconWrapper.innerHTML = isConflict ? TOAST_ICONS.warning : TOAST_ICONS.info;

    const text = doc.createElement('span');
    text.className = 'toast-text';
    text.textContent = getBannerText(pending);
    content.append(iconWrapper, text);

    const actions = doc.createElement('div');
    actions.className = 'light-sync-banner__actions';

    const restoreBtn = doc.createElement('button');
    restoreBtn.type = 'button';
    restoreBtn.className = 'toast-action light-sync-banner__btn--primary';
    restoreBtn.textContent = t('lightSyncRestoreAction') || 'Restore';
    restoreBtn.addEventListener('click', () => {
        void handleBannerRestore(pending);
    });

    const dismissBtn = doc.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'toast-action light-sync-banner__btn--dismiss';
    dismissBtn.textContent = t('lightSyncDismissAction') || 'Ignore';
    dismissBtn.addEventListener('click', () => {
        void dismissRemoteSync(pending.revision)
            .then(() => removeBanner())
            .catch((error) => {
                console.warn('[LightSyncUI] dismiss failed:', error);
            });
    });

    actions.append(restoreBtn, dismissBtn);
    banner.replaceChildren(content, actions);
}

async function handleBannerRestore(pending) {
    if (_restoreInProgress || !pending) return;

    const device = pending.deviceName || t('lightSyncUnknownDevice') || 'Another device';
    const confirmKey = pending.reason === 'conflict' ? 'lightSyncConflictConfirm' : 'lightSyncRestoreConfirm';
    const fallback = pending.reason === 'conflict'
        ? `Remote snapshot (${device}, r${pending.revision}) conflicts with local changes. Overwrite local links and settings with remote?`
        : `Restore links and settings from ${device} (r${pending.revision})? Local wallpapers and icon cache will stay untouched.`;
    const confirmed = await confirmDialog(
        formatTemplate(t(confirmKey) || fallback, { device, rev: `r${pending.revision}` }),
        { confirmLabel: t('lightSyncRestoreAction') || 'Restore' }
    );
    if (!confirmed) return;

    _restoreInProgress = true;
    try {
        toast(t('lightSyncRestoring') || 'Restoring sync snapshot...', { type: 'info', duration: 4000 });
        const result = await restoreLightSync();
        if (result.success) {
            removeBanner();
            toast(t('lightSyncRestoreSuccess') || 'Sync snapshot restored, reloading...', { type: 'success' });
            setTimeout(() => {
                try {
                    window.location.reload();
                } catch {
                    chrome.runtime.reload();
                }
            }, 800);
        } else {
            toast(t('lightSyncRestoreFailed') || 'Failed to restore sync snapshot', { type: 'error' });
        }
    } catch (error) {
        console.error('[LightSyncUI] restore failed:', error);
        toast(t('lightSyncRestoreFailed') || 'Failed to restore sync snapshot', { type: 'error' });
    } finally {
        _restoreInProgress = false;
    }
}

export async function refreshLightSyncBanner() {
    try {
        const state = await getLightSyncState();
        if (!state.enabled || !state.pendingRemote) {
            removeBanner();
            return;
        }
        if (state.pendingRemote.revision === state.dismissedRevision) {
            removeBanner();
            return;
        }
        renderBanner(state.pendingRemote);
    } catch (error) {
        console.warn('[LightSyncUI] refresh failed:', error);
    }
}

function notifyAutoPulled(deviceName, revision) {
    const device = deviceName || t('lightSyncUnknownDevice') || 'Another device';
    const message = formatTemplate(
        t('lightSyncAutoPulled') || 'Auto-synced from {device} ({rev})',
        { device, rev: `r${revision}` }
    );
    toast(message, { type: 'info', duration: 2200 });
}

export function initLightSyncUI() {
    if (_initialized) return;
    _initialized = true;

    void refreshLightSyncBanner();
    void checkRemoteSync({ force: false })
        .then((res) => {
            if (res?.status === 'auto_pulled' && res.snapshot) {
                notifyAutoPulled(res.snapshot.deviceName, res.snapshot.revision);
            }
            return refreshLightSyncBanner();
        })
        .catch(() => {});

    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible') return;
        void checkRemoteSync({ force: false })
            .then((res) => {
                if (res?.status === 'auto_pulled' && res.snapshot) {
                    notifyAutoPulled(res.snapshot.deviceName, res.snapshot.revision);
                }
                return refreshLightSyncBanner();
            })
            .catch(() => {});
    });

    if (chrome?.storage?.onChanged?.addListener) {
        chrome.storage.onChanged.addListener((changes, areaName) => {
            if (areaName !== 'local' || !changes[LIGHT_SYNC_STATE_KEY]) return;
            void refreshLightSyncBanner();
        });
    }

    if (chrome?.runtime?.onMessage?.addListener) {
        chrome.runtime.onMessage.addListener((message) => {
            if (message?.type !== LIGHT_SYNC_UPDATED_MESSAGE) return;
            if (message.status === 'auto_pulled' && message.revision) {
                notifyAutoPulled(message.deviceName, message.revision);
            }
            void refreshLightSyncBanner();
        });
    }
}
