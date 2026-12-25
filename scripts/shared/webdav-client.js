
import { fetchWithRetry, fetchWithTimeout } from './net.js';

export class WebDAVClient {
    constructor({ baseUrl, username, password, remoteDir = 'LycheeBackups' }) {
        this.baseUrl = this._normalizeBaseUrl(baseUrl);
        this.username = username;
        this.password = password;
        this.remoteDir = this._sanitizeRemoteDir(remoteDir);
    }

    async testConnection() {
        try {
            const url = this._buildUrl('/');
            const response = await fetchWithTimeout(url, {
                method: 'PROPFIND',
                headers: {
                    ...this._buildHeaders(),
                    'Depth': '0'
                }
            }, 10000);

            if (response.status === 207 || response.status === 200) {
                return { success: true };
            }

            if (response.status === 401 || response.status === 403) {
                return { success: false, message: 'auth_failed' };
            }

            if (response.status === 404) {
                return { success: false, message: 'not_found' };
            }

            return { success: false, message: `http_${response.status}` };
        } catch (error) {
            console.error('[WebDAVClient] testConnection error:', error);
            return { success: false, message: error.name === 'AbortError' ? 'timeout' : 'network_error' };
        }
    }

    async ensureDir() {
        const parts = this.remoteDir.split('/').filter(Boolean);
        let currentPath = '';

        for (const part of parts) {
            currentPath += '/' + encodeURIComponent(part);
            const exists = await this._checkDirExists(currentPath);
            if (!exists) {
                const created = await this._createDir(currentPath);
                if (!created) {
                    console.error(`[WebDAVClient] Failed to create directory: ${currentPath}`);
                    return false;
                }
            }
        }

        return true;
    }

    async putFileWithStatus(filename, blob, options = {}) {
        try {
            const url = this._buildUrl(`/${this._getEncodedRemoteDir()}/${encodeURIComponent(filename)}`);
            const headers = {
                ...this._buildHeaders(),
                'Content-Type': blob.type || 'application/octet-stream'
            };
            if (options.ifMatch) {
                headers['If-Match'] = options.ifMatch;
            }
            const response = await fetchWithRetry(url, {
                method: 'PUT',
                headers,
                body: blob
            }, {
                timeoutMs: options.timeoutMs ?? 1800000, // 30 min default: supports 2GB backup upload on slow network (~1MB/s)
                retryCount: options.retryCount ?? 2,
                retryDelayMs: options.retryDelayMs ?? 1000
            });

            if (response.status === 201 || response.status === 204 || response.status === 200) {
                return {
                    ok: true,
                    status: response.status,
                    etag: response.headers?.get?.('etag') || response.headers?.get?.('ETag') || ''
                };
            }

            if (response.status === 412) {
                return { ok: false, status: 412, error: 'precondition_failed' };
            }

            return { ok: false, status: response.status };
        } catch (error) {
            console.error('[WebDAVClient] putFile error:', error);
            return {
                ok: false,
                status: 0,
                error: error?.name === 'AbortError' ? 'timeout' : 'network_error'
            };
        }
    }

    async putFile(filename, blob, options = {}) {
        const result = await this.putFileWithStatus(filename, blob, options);
        return result.ok;
    }

    async getFileWithStatus(filename, options = {}) {
        try {
            const url = this._buildUrl(`/${this._getEncodedRemoteDir()}/${encodeURIComponent(filename)}`);
            const response = await fetchWithRetry(url, {
                method: 'GET',
                headers: this._buildHeaders()
            }, {
                timeoutMs: options.timeoutMs ?? 1800000, // 30 min default: supports 2GB backup download on slow network (~1MB/s)
                retryCount: options.retryCount ?? 2,
                retryDelayMs: options.retryDelayMs ?? 1000
            });

            if (response.status === 404) {
                return { ok: false, status: 404, blob: null, etag: '' };
            }

            if (!response.ok) {
                console.error(`[WebDAVClient] getFile failed: ${response.status}`);
                return { ok: false, status: response.status, blob: null, etag: '' };
            }

            const etag = response.headers?.get?.('etag') || response.headers?.get?.('ETag') || '';
            return { ok: true, status: response.status, blob: await response.blob(), etag };
        } catch (error) {
            console.error('[WebDAVClient] getFile error:', error);
            return {
                ok: false,
                status: 0,
                blob: null,
                etag: '',
                error: error?.name === 'AbortError' ? 'timeout' : 'network_error'
            };
        }
    }

    async getFile(filename, options = {}) {
        const result = await this.getFileWithStatus(filename, options);
        return result.ok ? result.blob : null;
    }

    async listFiles() {
        try {
            const url = this._buildUrl(`/${this._getEncodedRemoteDir()}/`);
            const response = await fetchWithTimeout(url, {
                method: 'PROPFIND',
                headers: {
                    ...this._buildHeaders(),
                    'Depth': '1',
                    'Content-Type': 'application/xml; charset=utf-8'
                },
                body: `<?xml version="1.0" encoding="utf-8"?>
<D:propfind xmlns:D="DAV:">
  <D:prop>
    <D:getlastmodified/>
    <D:getcontentlength/>
    <D:resourcetype/>
  </D:prop>
</D:propfind>`
            }, 30000);

            if (response.status !== 207 && response.status !== 200) {
                console.error(`[WebDAVClient] listFiles failed: ${response.status}`);
                return [];
            }

            const xmlText = await response.text();
            return this._parseListResponse(xmlText);
        } catch (error) {
            console.error('[WebDAVClient] listFiles error:', error);
            return [];
        }
    }

    async deleteFile(filename, options = {}) {
        try {
            const url = this._buildUrl(`/${this._getEncodedRemoteDir()}/${encodeURIComponent(filename)}`);
            const response = await fetchWithTimeout(url, {
                method: 'DELETE',
                headers: this._buildHeaders()
            }, options.timeoutMs ?? 30000);

            return response.status === 204 || response.status === 200 || response.status === 404;
        } catch (error) {
            console.error('[WebDAVClient] deleteFile error:', error);
            return false;
        }
    }

    _buildHeaders() {
        return {
            'Authorization': this._buildAuthHeader()
        };
    }

    _buildAuthHeader() {
        const credentials = `${this.username}:${this.password}`;
        const encoder = new TextEncoder();
        const bytes = encoder.encode(credentials);
        const binaryString = Array.from(bytes, byte => String.fromCharCode(byte)).join('');
        const base64 = btoa(binaryString);
        return `Basic ${base64}`;
    }

    _normalizeBaseUrl(baseUrl) {
        const raw = String(baseUrl || '').trim();
        try {
            const url = new URL(raw);
            url.search = '';
            url.hash = '';
            return url.toString().replace(/\/+$/, '');
        } catch {
            return raw.replace(/[?#].*$/, '').replace(/\/+$/, '');
        }
    }

    _buildUrl(path) {
        const normalizedPath = String(path || '').replace(/^\/+/, '/');
        try {
            const base = new URL(this.baseUrl);
            base.search = '';
            base.hash = '';
            const basePath = base.pathname.replace(/\/+$/, '');
            base.pathname = basePath + normalizedPath;
            return base.toString();
        } catch {
            return this.baseUrl + normalizedPath;
        }
    }

    _getEncodedRemoteDir() {
        return this.remoteDir
            .split('/')
            .filter(Boolean)
            .map((seg) => encodeURIComponent(seg))
            .join('/');
    }

    _sanitizeRemoteDir(dir) {
        if (!dir || typeof dir !== 'string') {
            return 'LycheeBackups';
        }

        const segments = dir
            .split('/')
            .map((seg) => seg.replace(/\\/g, '').replace(/[<>:"|?*]/g, '').trim())
            .filter((seg) => seg && seg !== '.' && seg !== '..');

        if (segments.length === 0) {
            return 'LycheeBackups';
        }

        return segments.join('/');
    }

    async _checkDirExists(path) {
        try {
            const url = this._buildUrl(path + '/');
            const response = await fetchWithTimeout(url, {
                method: 'PROPFIND',
                headers: {
                    ...this._buildHeaders(),
                    'Depth': '0'
                }
            }, 10000);

            return response.status === 207 || response.status === 200;
        } catch {
            return false;
        }
    }

    async _createDir(path) {
        try {
            const url = this._buildUrl(path + '/');
            const response = await fetchWithTimeout(url, {
                method: 'MKCOL',
                headers: this._buildHeaders()
            }, 10000);

            return response.status === 201 ||
                response.status === 405 ||
                response.status === 301 ||
                response.status === 302;
        } catch (error) {
            console.error('[WebDAVClient] _createDir error:', error);
            return false;
        }
    }

    _parseListResponse(xmlText) {
        try {
            const parser = new DOMParser();
            const doc = parser.parseFromString(xmlText, 'application/xml');

            const parseError = doc.querySelector('parsererror');
            if (parseError) {
                console.error('[WebDAVClient] XML parse error:', parseError.textContent);
                return [];
            }

            const files = [];

            const responses = doc.querySelectorAll('response, D\\:response, d\\:response');

            for (const response of responses) {
                const hrefEl = response.querySelector('href, D\\:href, d\\:href');
                const href = hrefEl?.textContent || '';

                const resourceType = response.querySelector('resourcetype, D\\:resourcetype, d\\:resourcetype');
                const isCollection = resourceType?.querySelector('collection, D\\:collection, d\\:collection') !== null;

                if (isCollection) continue;

                if (!href.toLowerCase().endsWith('.zip')) continue;

                const decodedHref = decodeURIComponent(href);
                const filename = decodedHref.split('/').filter(Boolean).pop() || '';

                const lastModifiedEl = response.querySelector('getlastmodified, D\\:getlastmodified, d\\:getlastmodified');
                const lastModified = lastModifiedEl?.textContent || '';

                const contentLengthEl = response.querySelector('getcontentlength, D\\:getcontentlength, d\\:getcontentlength');
                const contentLength = parseInt(contentLengthEl?.textContent || '0', 10);

                files.push({
                    filename,
                    href: decodedHref,
                    lastModified,
                    contentLength
                });
            }

            files.sort((a, b) => {
                const timeA = new Date(a.lastModified).getTime() || 0;
                const timeB = new Date(b.lastModified).getTime() || 0;
                return timeB - timeA;
            });

            return files;
        } catch (error) {
            console.error('[WebDAVClient] _parseListResponse error:', error);
            return [];
        }
    }
}

export function generateBackupFilename() {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');

    const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const time = `${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;

    return `lychee-backup_${date}_${time}.zip`;
}

export function formatFileSize(bytes) {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

export function formatDateTime(dateString) {
    try {
        const date = new Date(dateString);
        if (isNaN(date.getTime())) return dateString;

        const pad = (n) => String(n).padStart(2, '0');
        return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
    } catch {
        return dateString;
    }
}

