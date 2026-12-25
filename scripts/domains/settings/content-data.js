import { t } from '../../platform/i18n.js';
import { confirmDialog } from '../../shared/confirm-dialog.js';

let _linkManagerInstance = null;
let _backupProtectionCount = 0;
let _backupProtectionOverlay = null;
let _backupProtectionBeforeUnload = null;
let _lightSyncStateListener = null;
let _lightSyncRestoreInProgress = false;

const WEBDAV_CONFIG_KEY = 'webdavConfig';
const LIGHT_SYNC_STATE_KEY = 'lightSyncState';

export function registerQuicklinksContent(window) {
    window.registerContentRenderer('quicklinks', async (container, context = {}) => {
        container.innerHTML = `
            <div class="data-page-layout">
                <section class="data-settings-section data-settings-section--manager">
                    <div class="data-settings-section__header">
                        <h3 class="data-settings-section__title" data-i18n="linkManagerTitle"></h3>
                        <p class="data-settings-section__desc" data-i18n="linkManagerSectionDesc"></p>
                    </div>
                    <div class="data-settings-section__body">
                        <div id="linkManagerContainer"></div>
                    </div>
                </section>

                <section class="data-settings-section data-settings-section--bookmarks">
                    <div class="data-settings-section__header">
                        <h3 class="data-settings-section__title" data-i18n="settingsQuicklinksSection"></h3>
                    </div>
                    <div class="data-settings-section__body data-settings-section__body--compact">
                        <div class="data-settings-inline-row">
                            <div class="data-settings-inline-row__copy">
                                <span class="data-settings-inline-row__title" data-i18n="macSettingsLinksImportExport"></span>
                                <span class="data-settings-inline-row__desc" data-i18n="macSettingsLinksDesc"></span>
                            </div>
                            <div class="data-settings-inline-row__actions">
                                <div class="mac-button-group mac-button-group--fixed">
                                    <button class="mac-button" id="macExportLinks" data-i18n="linkExportBtn"></button>
                                    <button class="mac-button mac-button--primary" id="macImportBookmarks" data-i18n="bookmarkImportBtn"></button>
                                </div>
                            </div>
                        </div>
                    </div>
                </section>
            </div>
        `;

        _bindQuicklinksEvents(container, window);
        await _initLinkManager(container, context);
    });
}

export function registerDataContent(window) {
    window.registerContentRenderer('data', async (container) => {
        container.innerHTML = `
            <div class="data-page-layout">
                <section class="data-settings-section data-settings-section--local">
                    <div class="data-settings-section__header">
                        <h3 class="data-settings-section__title" data-i18n="localBackupSection"></h3>
                    </div>
                    <div class="data-settings-section__body data-settings-section__body--compact">
                        <div class="data-settings-inline-row">
                            <div class="data-settings-inline-row__copy">
                                <span class="data-settings-inline-row__title" data-i18n="settingsDataImportExport"></span>
                                <span class="data-settings-inline-row__desc" data-i18n="macSettingsDataDesc"></span>
                            </div>
                            <div class="data-settings-inline-row__actions">
                                <div class="mac-button-group mac-button-group--fixed">
                                    <button class="mac-button" id="macExportData" data-i18n="settingsDataExport"></button>
                                    <button class="mac-button mac-button--primary" id="macImportData" data-i18n="settingsDataImport"></button>
                                </div>
                                <input type="file" id="macImportDataFileInput" accept=".zip,application/zip" style="display: none;">
                            </div>
                        </div>
                    </div>
                </section>

                <section class="data-settings-section data-settings-section--cloud">
                    <div class="data-settings-section__header">
                        <h3 class="data-settings-section__title" data-i18n="webdavBackupSection"></h3>
                        <p class="data-settings-section__desc" data-i18n="webdavBackupSectionDesc"></p>
                    </div>

                    <div class="data-settings-section__body">
                        <div class="data-settings-form">
                            <label class="data-settings-field">
                                <span class="data-settings-field__label" data-i18n="webdavServerUrl"></span>
                                <span class="data-settings-field__hint" data-i18n="webdavServerUrlDesc"></span>
                                <input type="url" class="mac-input data-settings-field__control" id="webdavServerUrl" placeholder="https://dav.example.com/">
                            </label>

                            <label class="data-settings-field">
                                <span class="data-settings-field__label" data-i18n="webdavRemoteDir"></span>
                                <span class="data-settings-field__hint" data-i18n="webdavRemoteDirDesc"></span>
                                <input type="text" class="mac-input data-settings-field__control" id="webdavRemoteDir" placeholder="LycheeBackups">
                            </label>

                            <label class="data-settings-field">
                                <span class="data-settings-field__label" data-i18n="webdavUsername"></span>
                                <input type="text" class="mac-input data-settings-field__control" id="webdavUsername" placeholder="">
                            </label>

                            <div class="data-settings-field">
                                <span class="data-settings-field__label" data-i18n="webdavPassword"></span>
                                <span class="data-settings-field__hint" data-i18n="webdavPasswordDesc"></span>
                                <div class="data-settings-field__password">
                                    <input type="password" class="mac-input data-settings-field__control" id="webdavPassword" placeholder="">
                                    <button class="mac-icon-button password-toggle-btn" id="webdavPasswordToggle" type="button" title="Show/Hide Password">
                                        <svg class="eye-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                                            <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path>
                                            <circle cx="12" cy="12" r="3"></circle>
                                        </svg>
                                        <svg class="eye-off-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display: none;">
                                            <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"></path>
                                            <line x1="1" y1="1" x2="23" y2="23"></line>
                                        </svg>
                                    </button>
                                </div>
                            </div>
                        </div>

                        <div class="data-settings-actions data-settings-actions--stacked">
                            <span class="data-settings-meta" data-i18n="webdavCredentialsLocalHint"></span>
                            <div class="mac-button-group mac-button-group--fixed">
                                <button class="mac-button" id="webdavTestConnection" data-i18n="webdavTestConnection"></button>
                                <button class="mac-button mac-button--primary" id="lightSyncPushNow" data-i18n="lightSyncBackupNow"></button>
                            </div>
                        </div>

                        <div class="light-sync-divider"></div>

                        <div class="data-settings-inline-row">
                            <div class="data-settings-inline-row__copy">
                                <span class="data-settings-inline-row__title" data-i18n="lightSyncAutoToggle"></span>
                                <span class="data-settings-inline-row__desc" data-i18n="lightSyncDesc"></span>
                            </div>
                            <label class="mac-toggle">
                                <input type="checkbox" class="mac-toggle-input" id="lightSyncEnabled">
                                <span class="mac-toggle-track"></span>
                                <span class="mac-toggle-thumb"></span>
                            </label>
                        </div>

                        <div class="light-sync-panel__controls">
                            <label class="data-settings-field light-sync-panel__device">
                                <span class="data-settings-field__label" data-i18n="lightSyncDeviceName"></span>
                                <input type="text" class="mac-input data-settings-field__control" id="lightSyncDeviceName" maxlength="48">
                            </label>
                            <div class="light-sync-panel__status-row">
                                <span class="data-settings-meta light-sync-panel__status" id="lightSyncStatus"></span>
                                <button class="mac-button mac-button--small" id="lightSyncCheckNow" data-i18n="lightSyncCheckNow"></button>
                            </div>
                        </div>

                        <div class="data-settings-versions" id="lightSyncVersionsSection" style="display: none;">
                            <div class="data-settings-versions__header">
                                <h4 class="data-settings-versions__title" data-i18n="webdavVersionListTitle"></h4>
                            </div>
                            <div class="data-settings-versions__body">
                                <div class="webdav-versions-list" id="lightSyncVersionsList"></div>
                            </div>
                        </div>
                    </div>
                </section>
            </div>
        `;

        _bindDataEvents(container);
    });
}

async function _initLinkManager(container, context = {}) {
    const managerContainer = container.querySelector('#linkManagerContainer');
    if (!managerContainer) return;

    if (_linkManagerInstance) {
        _linkManagerInstance.destroy();
        _linkManagerInstance = null;
    }

    try {
        const { LinkManagerComponent } = await import('../quicklinks/link-manager.js');
        if (context.isCurrent && !context.isCurrent()) return;
        _linkManagerInstance = new LinkManagerComponent(managerContainer);
    } catch (error) {
        if (context.isCurrent && !context.isCurrent()) return;
        console.error('[DataSettings] Failed to init Link Manager:', error);
        managerContainer.innerHTML = `<p style="color: var(--text-tertiary); font-size: 13px;">${t('linkManagerLoadError') || 'Failed to load link manager'}</p>`;
    }
}

function _bindQuicklinksEvents(container, macWindow) {
    const exportLinksBtn = container.querySelector('#macExportLinks');
    if (exportLinksBtn) {
        exportLinksBtn.addEventListener('click', async () => {
            macWindow.close();
            const { linkExportUI } = await import('../bookmarks/export-ui.js');
            linkExportUI.open();
        });
    }

    const importBookmarksBtn = container.querySelector('#macImportBookmarks');
    if (importBookmarksBtn) {
        importBookmarksBtn.addEventListener('click', async () => {
            macWindow.close();
            const { bookmarkImportUI } = await import('../bookmarks/ui.js');
            bookmarkImportUI.open();
        });
    }
}

function _bindDataEvents(container) {
    const exportDataBtn = container.querySelector('#macExportData');
    if (exportDataBtn) {
        exportDataBtn.addEventListener('click', () => _handleExportData(container));
    }

    const importDataBtn = container.querySelector('#macImportData');
    const importDataFileInput = container.querySelector('#macImportDataFileInput');
    if (importDataBtn && importDataFileInput) {
        importDataBtn.addEventListener('click', () => {
            importDataFileInput.value = '';
            importDataFileInput.click();
        });

        importDataFileInput.addEventListener('change', (e) => _handleImportData(e));
    }

    _bindWebDAVEvents(container);
}

async function _handleExportData(container) {
    const { toast } = await import('../../shared/toast.js');

    const exportBtn = container?.querySelector?.('#macExportData') || document.querySelector('#macExportData');
    const originalText = exportBtn?.textContent;

    try {
        if (exportBtn) {
            exportBtn.disabled = true;
            exportBtn.textContent = t('exportingData') || 'Exporting...';
        }

        const { getBackupManager } = await import('../../platform/backup-manager.js');
        const backupManager = getBackupManager();

        await _withBackupProtection(async () => {
            const result = await backupManager.downloadBackupStreaming({
                onProgress: ({ percent }) => {
                    if (exportBtn) {
                        exportBtn.textContent = `${t('exportingData') || 'Exporting...'} ${Math.round(percent)}%`;
                    }
                }
            });

            if (result.success) {
                toast(t('settingsExported'));
            } else if (result.error !== 'user_cancelled') {
                throw new Error(result.error);
            }
        });
    } catch (error) {
        console.error('[DataSettings] Export failed:', error);
        if (error?.message === 'backup_too_large') {
            toast(t('settingsBackupTooLarge'), { type: 'error' });
        } else {
            toast(t('settingsExportFailed'), { type: 'error' });
        }
    } finally {
        if (exportBtn) {
            exportBtn.disabled = false;
            exportBtn.textContent = originalText || t('settingsDataExport');
        }
    }
}

async function _handleImportData(e) {
    const file = e?.target?.files?.[0];
    if (!file) return;

    const { toast } = await import('../../shared/toast.js');

    if (!file.name.toLowerCase().endsWith('.zip')) {
        toast(t('importFormatChanged') || 'Please select a valid ZIP file', { type: 'error' });
        return;
    }

    const confirmed = await confirmDialog(t('importConfirm'));
    if (!confirmed) return;

    try {
        toast(t('webdavRestoring') || 'Restoring...', { type: 'info', duration: 5000 });

        const { getBackupManager } = await import('../../platform/backup-manager.js');
        const backupManager = getBackupManager();

        await _withBackupProtection(async () => {
            const result = await backupManager.restoreFromBackup(file);

            if (result.success) {
                toast(t('settingsImportComplete'));
                backupManager.triggerReload();
            } else {
                const errorKey = result.error ? `import_${result.error}` : 'settingsImportFailed';
                toast(t(errorKey) || t('settingsImportFailed'), { type: 'error' });
            }
        });
    } catch (error) {
        console.error('[DataSettings] Import failed:', error);
        toast(t('settingsImportFailed'), { type: 'error' });
    }
}

function _cleanupLightSyncListener() {
    if (_lightSyncStateListener && chrome?.storage?.onChanged?.removeListener) {
        chrome.storage.onChanged.removeListener(_lightSyncStateListener);
    }
    _lightSyncStateListener = null;
}

function _bindWebDAVEvents(container) {
    void _loadWebDAVConfig(container);
    void _refreshLightSyncUI(container);

    _cleanupLightSyncListener();
    if (chrome?.storage?.onChanged?.addListener) {
        const listener = (changes, areaName) => {
            if (areaName !== 'local' || !changes[LIGHT_SYNC_STATE_KEY]) return;
            if (!container.isConnected) {
                _cleanupLightSyncListener();
                return;
            }
            void _refreshLightSyncUI(container);
        };
        _lightSyncStateListener = listener;
        chrome.storage.onChanged.addListener(listener);
    }

    const testBtn = container.querySelector('#webdavTestConnection');
    if (testBtn) {
        testBtn.addEventListener('click', () => _handleWebDAVTestConnection(container));
    }

    const passwordToggleBtn = container.querySelector('#webdavPasswordToggle');
    if (passwordToggleBtn) {
        passwordToggleBtn.addEventListener('click', () => {
            const passwordInput = container.querySelector('#webdavPassword');
            const eyeIcon = passwordToggleBtn.querySelector('.eye-icon');
            const eyeOffIcon = passwordToggleBtn.querySelector('.eye-off-icon');
            if (passwordInput) {
                if (passwordInput.type === 'password') {
                    passwordInput.type = 'text';
                    eyeIcon.style.display = 'none';
                    eyeOffIcon.style.display = 'block';
                } else {
                    passwordInput.type = 'password';
                    eyeIcon.style.display = 'block';
                    eyeOffIcon.style.display = 'none';
                }
            }
        });
    }

    const inputs = container.querySelectorAll('#webdavServerUrl, #webdavRemoteDir, #webdavUsername, #webdavPassword');
    for (const input of inputs) {
        input.addEventListener('change', () => _saveWebDAVConfig(container));
    }

    const enabledToggle = container.querySelector('#lightSyncEnabled');
    if (enabledToggle) {
        enabledToggle.addEventListener('change', async () => {
            const { toast } = await import('../../shared/toast.js');
            const config = _getWebDAVConfigFromForm(container);
            if (enabledToggle.checked) {
                const validation = _validateWebDAVConfig(config);
                if (!validation.valid) {
                    enabledToggle.checked = false;
                    toast(t(validation.error) || validation.error, { type: 'error' });
                    return;
                }
                await _saveWebDAVConfig(container);
            }
            const { updateLightSyncConfig, checkRemoteSync } = await import('../../platform/light-sync.js');
            await updateLightSyncConfig({
                enabled: enabledToggle.checked,
                deviceName: container.querySelector('#lightSyncDeviceName')?.value || ''
            });
            if (enabledToggle.checked) {
                const checkResult = await checkRemoteSync({ force: true, autoPull: false });
                if (checkResult.status === 'remote_newer' || checkResult.status === 'conflict') {
                    toast(t('lightSyncRemoteDetected') || 'Remote backup found. Click Restore to apply.', { type: 'info' });
                }
            }
            if (container.isConnected) {
                await _refreshLightSyncUI(container);
            }
        });
    }

    const deviceNameInput = container.querySelector('#lightSyncDeviceName');
    if (deviceNameInput) {
        deviceNameInput.addEventListener('change', async () => {
            const { updateLightSyncConfig } = await import('../../platform/light-sync.js');
            await updateLightSyncConfig({ deviceName: deviceNameInput.value });
            if (container.isConnected) {
                await _refreshLightSyncUI(container);
            }
        });
    }

    const checkBtn = container.querySelector('#lightSyncCheckNow');
    if (checkBtn) {
        checkBtn.addEventListener('click', () => _handleLightSyncCheckNow(container));
    }

    const pushBtn = container.querySelector('#lightSyncPushNow');
    if (pushBtn) {
        pushBtn.addEventListener('click', () => _handleLightSyncPushNow(container));
    }
}

async function _loadWebDAVConfig(container) {
    try {
        const result = await chrome.storage.local.get({ [WEBDAV_CONFIG_KEY]: null });
        const config = result[WEBDAV_CONFIG_KEY];
        if (!config) return;

        const serverUrlInput = container.querySelector('#webdavServerUrl');
        const remoteDirInput = container.querySelector('#webdavRemoteDir');
        const usernameInput = container.querySelector('#webdavUsername');
        const passwordInput = container.querySelector('#webdavPassword');

        if (serverUrlInput && config.baseUrl) serverUrlInput.value = config.baseUrl;
        if (remoteDirInput && config.remoteDir) remoteDirInput.value = config.remoteDir;
        if (usernameInput && config.username) usernameInput.value = config.username;
        if (passwordInput && config.password) passwordInput.value = config.password;
    } catch (error) {
        console.error('[DataSettings] Failed to load WebDAV config:', error);
    }
}

function _getWebDAVTargetKey(config) {
    if (!config || typeof config !== 'object') return '';
    const rawUrl = String(config.baseUrl || '').trim();
    if (!rawUrl) return '';
    let baseUrl;
    try {
        const url = new URL(rawUrl);
        url.search = '';
        url.hash = '';
        baseUrl = url.toString().replace(/\/+$/, '');
    } catch {
        baseUrl = rawUrl.replace(/[?#].*$/, '').replace(/\/+$/, '');
    }
    const dir = typeof config.remoteDir === 'string' ? config.remoteDir : '';
    const segments = dir
        .split('/')
        .map((seg) => seg.replace(/\\/g, '').replace(/[<>:"|?*]/g, '').trim())
        .filter((seg) => seg && seg !== '.' && seg !== '..');
    const remoteDir = segments.length > 0 ? segments.join('/') : 'LycheeBackups';
    return `${baseUrl}|${remoteDir}`;
}

function _translateWebdavError(code, fallbackKey = 'webdavConnectionFailed', fallbackText = 'Operation failed') {
    if (code && typeof code === 'string') {
        const key = code.startsWith('webdav_') ? code : `webdav_${code}`;
        const translated = t(key);
        if (translated && translated !== key) {
            return translated;
        }
    }
    const fallback = t(fallbackKey);
    const baseMessage = (fallback && fallback !== fallbackKey) ? fallback : fallbackText;
    if (typeof code === 'string' && /^http_\d{3}$/.test(code)) {
        return `${baseMessage} (HTTP ${code.slice(5)})`;
    }
    return baseMessage;
}

async function _saveWebDAVConfig(container) {
    try {
        const config = _getWebDAVConfigFromForm(container);
        const prevResult = await chrome.storage.local.get({
            [WEBDAV_CONFIG_KEY]: null,
            [LIGHT_SYNC_STATE_KEY]: null
        });
        const prevTarget = _getWebDAVTargetKey(prevResult[WEBDAV_CONFIG_KEY]);
        const nextTarget = _getWebDAVTargetKey(config);

        await chrome.storage.local.set({ [WEBDAV_CONFIG_KEY]: config });

        if (prevTarget && prevTarget !== nextTarget) {
            const prevState = prevResult[LIGHT_SYNC_STATE_KEY];
            if (prevState && typeof prevState === 'object') {
                await chrome.storage.local.set({
                    [LIGHT_SYNC_STATE_KEY]: {
                        ...prevState,
                        targetKey: nextTarget,
                        baseRevision: 0,
                        lastPushedHash: '',
                        dismissedRevision: 0,
                        pendingRemote: null,
                        remoteHead: null,
                        history: []
                    }
                });
            }
        }
    } catch (error) {
        console.error('[DataSettings] Failed to save WebDAV config:', error);
    }
}

function _getWebDAVConfigFromForm(container) {
    return {
        baseUrl: container.querySelector('#webdavServerUrl')?.value?.trim() || '',
        remoteDir: container.querySelector('#webdavRemoteDir')?.value?.trim() || 'LycheeBackups',
        username: container.querySelector('#webdavUsername')?.value?.trim() || '',
        password: container.querySelector('#webdavPassword')?.value || ''
    };
}

function _validateWebDAVConfig(config) {
    if (!config.baseUrl) {
        return { valid: false, error: 'webdavInvalidUrl' };
    }

    try {
        const url = new URL(config.baseUrl);
        if (!['http:', 'https:'].includes(url.protocol)) {
            return { valid: false, error: 'webdavInvalidUrl' };
        }
    } catch {
        return { valid: false, error: 'webdavInvalidUrl' };
    }

    if (!config.username) {
        return { valid: false, error: 'webdavUsernameRequired' };
    }

    return { valid: true };
}

async function _handleWebDAVTestConnection(container) {
    const { toast } = await import('../../shared/toast.js');
    const config = _getWebDAVConfigFromForm(container);

    const validation = _validateWebDAVConfig(config);
    if (!validation.valid) {
        toast(t(validation.error) || validation.error, { type: 'error' });
        return;
    }

    await _saveWebDAVConfig(container);
    if (!container.isConnected) return;

    const testBtn = container.querySelector('#webdavTestConnection');
    if (testBtn) {
        testBtn.disabled = true;
        testBtn.textContent = t('webdavConnecting') || 'Connecting...';
    }

    try {
        const { WebDAVClient } = await import('../../shared/webdav-client.js');
        if (!container.isConnected) return;
        const client = new WebDAVClient(config);

        const result = await client.testConnection();
        if (!container.isConnected) return;

        if (!result.success) {
            toast(
                _translateWebdavError(result.message, 'webdavConnectionFailed', 'Connection failed'),
                { type: 'error' }
            );
            return;
        }

        const dirOk = await client.ensureDir();
        if (!container.isConnected) return;
        if (!dirOk) {
            toast(t('webdavDirCreateFailed') || 'Failed to create directory', { type: 'error' });
            return;
        }

        const { checkRemoteSync } = await import('../../platform/light-sync.js');
        const checkResult = await checkRemoteSync({ force: true, requireEnabled: false, autoPull: false });
        if (!container.isConnected) return;

        await _refreshLightSyncUI(container, { forceShowVersions: true });
        _revealVersionsSection(container);

        if (checkResult.status === 'empty') {
            toast(t('webdavConnectedNoVersions') || 'Connected. No backup versions found.', { type: 'success' });
        } else if (checkResult.status === 'error') {
            toast(
                _translateWebdavError(checkResult.error, 'webdavListFailed', 'Failed to check remote backup'),
                { type: 'error' }
            );
        } else {
            toast(t('webdavConnectionSuccess') || 'Connected. Choose a backup below to restore.', { type: 'success' });
        }
    } catch (error) {
        if (!container.isConnected) return;
        console.error('[DataSettings] WebDAV test connection error:', error);
        toast(t('webdavConnectionFailed') || 'Connection failed', { type: 'error' });
    } finally {
        if (testBtn && container.isConnected) {
            testBtn.disabled = false;
            testBtn.textContent = t('webdavTestConnection') || 'Connect';
        }
    }
}

function _formatLightSyncTemplate(template, vars = {}) {
    return String(template || '').replace(/\{(\w+)\}/g, (_match, key) => {
        return Object.hasOwn(vars, key) ? String(vars[key]) : '';
    });
}

function _formatSyncTime(timestamp) {
    if (!Number.isFinite(timestamp) || timestamp <= 0) return '';
    try {
        const date = new Date(timestamp);
        if (Number.isNaN(date.getTime())) return '';
        const pad = (n) => String(n).padStart(2, '0');
        return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
    } catch {
        return '';
    }
}

function _revealVersionsSection(container) {
    if (!container?.isConnected) return;
    const section = container.querySelector('#lightSyncVersionsSection');
    if (!section) return;
    section.style.display = '';
    const view = container.ownerDocument?.defaultView;
    const reduceMotion = view?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true;
    section.scrollIntoView?.({ block: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' });
}

async function _refreshLightSyncUI(container, { forceShowVersions = false } = {}) {
    if (!container?.isConnected) return;
    try {
        const { getLightSyncState } = await import('../../platform/light-sync.js');
        if (!container.isConnected) return;
        const state = await getLightSyncState();

        const enabledToggle = container.querySelector('#lightSyncEnabled');
        const deviceNameInput = container.querySelector('#lightSyncDeviceName');
        const statusEl = container.querySelector('#lightSyncStatus');

        if (enabledToggle) enabledToggle.checked = Boolean(state.enabled);
        if (deviceNameInput && document.activeElement !== deviceNameInput) {
            deviceNameInput.value = state.deviceName || '';
        }
        if (statusEl) {
            statusEl.textContent = _buildLightSyncStatusText(state);
            statusEl.classList.toggle('is-error', Boolean(state.lastError) || state.pendingRemote?.reason === 'conflict');
        }
        await _renderLightSyncVersions(container, state, { forceShowVersions });
    } catch (error) {
        console.error('[DataSettings] Failed to refresh sync UI:', error);
    }
}

function _buildLightSyncStatusText(state) {
    if (state.lastError) {
        const label = _translateWebdavError(state.lastError, 'webdavConnectionFailed', 'Sync failed');
        return _formatLightSyncTemplate(t('lightSyncStatusError') || 'Sync error: {error}', { error: label });
    }
    if (state.pendingRemote) {
        const key = state.pendingRemote.reason === 'conflict'
            ? 'lightSyncBannerConflict'
            : 'lightSyncBannerNewer';
        return _formatLightSyncTemplate(t(key) || 'Remote update available ({device}, {rev})', {
            device: state.pendingRemote.deviceName || t('lightSyncUnknownDevice') || 'Another device',
            rev: `r${state.pendingRemote.revision}`
        });
    }
    const parts = [];
    if (state.baseRevision > 0) {
        parts.push(`r${state.baseRevision}`);
    }
    const syncedTime = _formatSyncTime(state.lastSyncedAt);
    if (syncedTime) {
        parts.push(_formatLightSyncTemplate(t('lightSyncLastSynced') || 'Synced {time}', { time: syncedTime }));
    }
    const checkedTime = _formatSyncTime(state.lastCheckedAt);
    if (checkedTime && !syncedTime) {
        parts.push(_formatLightSyncTemplate(t('lightSyncLastChecked') || 'Checked {time}', { time: checkedTime }));
    }
    if (parts.length > 0) return parts.join(' · ');
    return state.enabled
        ? (t('lightSyncStatusReady') || 'Enabled · waiting for first sync')
        : (t('lightSyncStatusDisabled') || 'Auto-sync disabled');
}

async function _renderLightSyncVersions(container, state, { forceShowVersions = false } = {}) {
    const section = container.querySelector('#lightSyncVersionsSection');
    const list = container.querySelector('#lightSyncVersionsList');
    if (!section || !list || !container.isConnected) return;

    const entries = [];
    if (state.remoteHead) {
        entries.push({ ...state.remoteHead, isLatest: true });
    }
    for (const item of state.history || []) {
        entries.push({ ...item, isLatest: false });
    }

    if (entries.length === 0) {
        if (!forceShowVersions) {
            section.style.display = 'none';
            list.replaceChildren();
            return;
        }
        const empty = list.ownerDocument.createElement('div');
        empty.className = 'webdav-empty';
        empty.textContent = t('webdavNoVersions') || 'No backup versions';
        list.replaceChildren(empty);
        section.style.display = '';
        return;
    }

    const { formatFileSize, formatDateTime } = await import('../../shared/webdav-client.js');
    if (!container.isConnected) return;

    const doc = list.ownerDocument;
    const fragment = doc.createDocumentFragment();
    for (const item of entries) {
        const row = doc.createElement('div');
        row.className = 'webdav-version-item';
        row.dataset.filename = item.filename;

        const info = doc.createElement('div');
        info.className = 'webdav-version-info';

        const name = doc.createElement('span');
        name.className = 'webdav-version-name';
        const badge = doc.createElement('span');
        badge.className = `light-sync-version-badge${item.isLatest ? ' is-latest' : ''}`;
        badge.textContent = item.isLatest
            ? (t('lightSyncLatestBadge') || 'Latest')
            : (t('lightSyncRollbackBadge') || 'Rollback');
        const label = doc.createTextNode(` r${item.revision} · ${item.deviceName || t('lightSyncUnknownDevice') || 'Device'}`);
        name.append(badge, label);

        const meta = doc.createElement('span');
        meta.className = 'webdav-version-meta';
        meta.textContent = `${formatDateTime(item.updatedAt)} · ${formatFileSize(item.size || 0)}`;
        info.append(name, meta);

        const actions = doc.createElement('div');
        actions.className = 'webdav-version-actions';
        const restoreBtn = doc.createElement('button');
        restoreBtn.type = 'button';
        restoreBtn.className = 'mac-button mac-button--small webdav-restore-btn';
        restoreBtn.dataset.filename = item.filename;
        restoreBtn.textContent = t('webdavRestore') || 'Restore';
        restoreBtn.addEventListener('click', () => {
            void _handleLightSyncRestoreFile(container, item);
        });
        actions.append(restoreBtn);

        row.append(info, actions);
        fragment.appendChild(row);
    }

    list.replaceChildren(fragment);
    section.style.display = '';
}

async function _handleLightSyncCheckNow(container) {
    const { toast } = await import('../../shared/toast.js');
    const config = _getWebDAVConfigFromForm(container);
    const validation = _validateWebDAVConfig(config);
    if (!validation.valid) {
        toast(t(validation.error) || validation.error, { type: 'error' });
        return;
    }
    await _saveWebDAVConfig(container);
    if (!container.isConnected) return;

    const btn = container.querySelector('#lightSyncCheckNow');
    if (btn) btn.disabled = true;
    try {
        const { checkRemoteSync } = await import('../../platform/light-sync.js');
        const result = await checkRemoteSync({ force: true, requireEnabled: false, autoPull: false });
        if (!container.isConnected) return;
        await _refreshLightSyncUI(container, { forceShowVersions: true });

        if (result.status === 'remote_newer' || result.status === 'conflict') {
            toast(t('lightSyncRemoteDetected') || 'Remote backup found. Click Restore to apply.', { type: 'info' });
        } else if (result.status === 'up_to_date') {
            toast(t('lightSyncUpToDate') || 'Already up to date', { type: 'success' });
        } else if (result.status === 'empty') {
            toast(t('lightSyncNoRemote') || 'No remote backup yet', { type: 'info' });
        } else if (result.status === 'error') {
            toast(
                _translateWebdavError(result.error, 'webdavConnectionFailed', 'Check failed'),
                { type: 'error' }
            );
        }
    } finally {
        if (btn && container.isConnected) btn.disabled = false;
    }
}

async function _handleLightSyncPushNow(container) {
    const { toast } = await import('../../shared/toast.js');
    const config = _getWebDAVConfigFromForm(container);
    const validation = _validateWebDAVConfig(config);
    if (!validation.valid) {
        toast(t(validation.error) || validation.error, { type: 'error' });
        return;
    }
    await _saveWebDAVConfig(container);
    if (!container.isConnected) return;

    const btn = container.querySelector('#lightSyncPushNow');
    if (btn) btn.disabled = true;
    try {
        const { pushLightSync } = await import('../../platform/light-sync.js');
        let result = await pushLightSync({ requireEnabled: false });
        if (!container.isConnected) return;

        if (result.status === 'conflict' || result.status === 'remote_newer') {
            const overwrite = await confirmDialog(
                t('lightSyncPushOverwriteConfirm') || 'Remote has a newer backup. Overwrite remote with this device? Previous remote version will be saved in rollback snapshots.',
                { confirmLabel: t('lightSyncOverwriteRemote') || 'Overwrite', confirmVariant: 'danger' }
            );
            if (overwrite && container.isConnected) {
                result = await pushLightSync({ forceOverwrite: true, requireEnabled: false });
            } else {
                await _refreshLightSyncUI(container, { forceShowVersions: true });
                return;
            }
        }

        if (!container.isConnected) return;
        await _refreshLightSyncUI(container, { forceShowVersions: true });

        if (result.status === 'pushed') {
            toast(t('lightSyncPushSuccess') || 'Backed up to WebDAV', { type: 'success' });
        } else if (result.status === 'up_to_date') {
            toast(t('lightSyncUpToDate') || 'Already up to date', { type: 'success' });
        } else if (result.status === 'error') {
            toast(
                _translateWebdavError(result.error, 'webdavBackupFailed', 'Backup failed'),
                { type: 'error' }
            );
        }
    } finally {
        if (btn && container.isConnected) btn.disabled = false;
    }
}

async function _handleLightSyncRestoreFile(container, item) {
    if (_lightSyncRestoreInProgress) return;
    const { toast } = await import('../../shared/toast.js');
    const confirmKey = item.isLatest ? 'lightSyncRestoreConfirm' : 'lightSyncHistoryRestoreConfirm';
    const fallback = item.isLatest
        ? `Restore backup from ${item.deviceName || 'Device'} (r${item.revision})? Local wallpaper images and icon cache will stay untouched.`
        : `Rollback to r${item.revision} (${item.deviceName || 'Device'})? Local wallpaper images and icon cache will stay untouched.`;
    const confirmed = await confirmDialog(
        _formatLightSyncTemplate(t(confirmKey) || fallback, {
            rev: `r${item.revision}`,
            device: item.deviceName || t('lightSyncUnknownDevice') || 'Device'
        }),
        { confirmLabel: t('webdavRestore') || 'Restore' }
    );
    if (!confirmed || _lightSyncRestoreInProgress) return;

    _lightSyncRestoreInProgress = true;
    const buttonsToDisable = container?.querySelectorAll
        ? Array.from(container.querySelectorAll('.webdav-restore-btn, #lightSyncPushNow, #lightSyncCheckNow'))
        : [];
    for (const button of buttonsToDisable) {
        button.disabled = true;
    }

    try {
        await _withBackupProtection(async () => {
            const { restoreLightSync } = await import('../../platform/light-sync.js');
            const result = await restoreLightSync(item.filename);
            if (result.success) {
                toast(t('lightSyncRestoreSuccess') || 'Backup restored, reloading...', { type: 'success' });
                setTimeout(() => {
                    try {
                        window.location.reload();
                    } catch {
                        chrome.runtime.reload();
                    }
                }, 800);
            } else {
                toast(
                    _translateWebdavError(result.error, 'lightSyncRestoreFailed', 'Failed to restore backup'),
                    { type: 'error' }
                );
            }
        });
    } catch (error) {
        console.error('[DataSettings] Cloud restore failed:', error);
        toast(t('lightSyncRestoreFailed') || 'Failed to restore backup', { type: 'error' });
    } finally {
        _lightSyncRestoreInProgress = false;
        if (container?.isConnected) {
            for (const button of buttonsToDisable) {
                button.disabled = false;
            }
        }
    }
}

async function _withBackupProtection(task) {
    _backupProtectionCount++;

    if (_backupProtectionCount === 1) {
        _backupProtectionBeforeUnload = (e) => {
            e.preventDefault();
            e.returnValue = '';
            return '';
        };
        window.addEventListener('beforeunload', _backupProtectionBeforeUnload);

        _backupProtectionOverlay = document.createElement('div');
        _backupProtectionOverlay.className = 'mac-settings-backup-overlay';
        _backupProtectionOverlay.style.cssText = `
            position: fixed;
            top: 0;
            left: 0;
            right: 0;
            bottom: 0;
            background: rgba(0, 0, 0, 0.5);
            z-index: 9999;
            display: flex;
            align-items: center;
            justify-content: center;
            backdrop-filter: blur(4px);
            color: white;
            font-weight: 500;
            font-size: 14px;
        `;
        const dialog = document.createElement('div');
        dialog.style.cssText = 'background: var(--bg-primary, #fff); color: var(--text-primary, #000); padding: 20px 30px; border-radius: 12px; box-shadow: 0 10px 25px rgba(0,0,0,0.2); text-align: center;';

        const spinner = document.createElement('div');
        spinner.className = 'webdav-loading-spinner';
        spinner.style.cssText = 'margin: 0 auto 12px; border-left-color: var(--mac-accent-color);';

        const message = document.createElement('div');
        message.textContent = t('settingsBackupInProgress') || 'Backup or restore in progress, do not close the page or data loss may occur!';

        dialog.appendChild(spinner);
        dialog.appendChild(message);
        _backupProtectionOverlay.appendChild(dialog);
        document.body.appendChild(_backupProtectionOverlay);
    }

    try {
        await task();
    } finally {
        _backupProtectionCount = Math.max(0, _backupProtectionCount - 1);
        if (_backupProtectionCount === 0) {
            if (_backupProtectionBeforeUnload) {
                window.removeEventListener('beforeunload', _backupProtectionBeforeUnload);
            }
            if (_backupProtectionOverlay?.parentNode) {
                _backupProtectionOverlay.parentNode.removeChild(_backupProtectionOverlay);
            }
            _backupProtectionBeforeUnload = null;
            _backupProtectionOverlay = null;
        }
    }
}
