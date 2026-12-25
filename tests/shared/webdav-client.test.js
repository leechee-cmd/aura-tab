import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebDAVClient } from '../../scripts/shared/webdav-client.js';

function createResponse({ status = 200, body = '', headers = {} } = {}) {
    const map = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    return {
        ok: status >= 200 && status < 300,
        status,
        headers: {
            get: (key) => map.get(String(key).toLowerCase()) ?? null
        },
        text: async () => body,
        blob: async () => new Blob([body], { type: 'application/json' })
    };
}

describe('WebDAVClient', () => {
    const originalFetch = global.fetch;

    beforeEach(() => {
        global.fetch = vi.fn();
    });

    afterEach(() => {
        global.fetch = originalFetch;
        vi.restoreAllMocks();
    });

    it('sanitizes remoteDir segments, encodes special characters, and strips baseUrl query/hash', async () => {
        const client = new WebDAVClient({
            baseUrl: 'https://dav.example.com/dav/?token=abc#frag',
            remoteDir: '/my dir/.././sub\\dir//中文 备份/',
            username: 'u',
            password: 'p'
        });

        expect(client.baseUrl).toBe('https://dav.example.com/dav');
        expect(client.remoteDir).toBe('my dir/subdir/中文 备份');

        global.fetch.mockResolvedValueOnce(createResponse({ status: 200, body: '{}' }));
        await client.getFileWithStatus('lychee sync.json', { retryCount: 0 });

        const [url] = global.fetch.mock.calls[0];
        expect(url).toBe('https://dav.example.com/dav/my%20dir/subdir/%E4%B8%AD%E6%96%87%20%E5%A4%87%E4%BB%BD/lychee%20sync.json');
    });

    it('encodes each segment during ensureDir', async () => {
        const client = new WebDAVClient({
            baseUrl: 'https://dav.example.com/dav',
            remoteDir: 'My Folder/备份 1',
            username: 'u',
            password: 'p'
        });

        global.fetch
            .mockResolvedValueOnce(createResponse({ status: 404 }))
            .mockResolvedValueOnce(createResponse({ status: 201 }))
            .mockResolvedValueOnce(createResponse({ status: 404 }))
            .mockResolvedValueOnce(createResponse({ status: 201 }));

        const ok = await client.ensureDir();
        expect(ok).toBe(true);
        expect(global.fetch.mock.calls[0][0]).toBe('https://dav.example.com/dav/My%20Folder/');
        expect(global.fetch.mock.calls[1][0]).toBe('https://dav.example.com/dav/My%20Folder/');
        expect(global.fetch.mock.calls[2][0]).toBe('https://dav.example.com/dav/My%20Folder/%E5%A4%87%E4%BB%BD%201/');
        expect(global.fetch.mock.calls[3][0]).toBe('https://dav.example.com/dav/My%20Folder/%E5%A4%87%E4%BB%BD%201/');
    });

    it('maps 401 and 403 to auth_failed in testConnection', async () => {
        const client = new WebDAVClient({
            baseUrl: 'https://dav.example.com/',
            username: 'u',
            password: 'p'
        });

        global.fetch.mockResolvedValueOnce(createResponse({ status: 401 }));
        expect(await client.testConnection()).toEqual({ success: false, message: 'auth_failed' });

        global.fetch.mockResolvedValueOnce(createResponse({ status: 403 }));
        expect(await client.testConnection()).toEqual({ success: false, message: 'auth_failed' });

        global.fetch.mockResolvedValueOnce(createResponse({ status: 404 }));
        expect(await client.testConnection()).toEqual({ success: false, message: 'not_found' });

        global.fetch.mockResolvedValueOnce(createResponse({ status: 503 }));
        expect(await client.testConnection()).toEqual({ success: false, message: 'http_503' });
    });

    it('returns etag from getFileWithStatus and sends If-Match in putFileWithStatus', async () => {
        const client = new WebDAVClient({
            baseUrl: 'https://dav.example.com',
            remoteDir: 'LycheeBackups',
            username: 'u',
            password: 'p'
        });

        global.fetch.mockResolvedValueOnce(createResponse({
            status: 200,
            body: '{"ok":true}',
            headers: { ETag: '"abc-123"' }
        }));
        const getRes = await client.getFileWithStatus('lychee-sync.json', { retryCount: 0 });
        expect(getRes.ok).toBe(true);
        expect(getRes.etag).toBe('"abc-123"');

        global.fetch.mockResolvedValueOnce(createResponse({
            status: 412
        }));
        const putConflict = await client.putFileWithStatus(
            'lychee-sync.json',
            new Blob(['{}'], { type: 'application/json' }),
            { ifMatch: '"abc-123"', retryCount: 0 }
        );
        expect(putConflict).toEqual({ ok: false, status: 412, error: 'precondition_failed' });
        expect(global.fetch.mock.calls[1][1].headers['If-Match']).toBe('"abc-123"');

        // Backward compatible putFile returns boolean
        global.fetch.mockResolvedValueOnce(createResponse({ status: 204 }));
        expect(await client.putFile('lychee-sync.json', new Blob(['{}']), { retryCount: 0 })).toBe(true);
    });

    it('preserves 5xx HTTP status code across fetchWithRetry', async () => {
        const client = new WebDAVClient({
            baseUrl: 'https://dav.example.com',
            remoteDir: 'LycheeBackups',
            username: 'u',
            password: 'p'
        });

        global.fetch
            .mockResolvedValueOnce(createResponse({ status: 503 }))
            .mockResolvedValueOnce(createResponse({ status: 503 }));

        const res = await client.putFileWithStatus(
            'lychee-sync.json',
            new Blob(['{}'], { type: 'application/json' }),
            { retryCount: 1, retryDelayMs: 1 }
        );
        expect(res).toEqual({ ok: false, status: 503 });
        expect(global.fetch).toHaveBeenCalledTimes(2);
    });

    it('returns timeout and network_error when fetch rejects', async () => {
        const client = new WebDAVClient({
            baseUrl: 'https://dav.example.com',
            remoteDir: 'LycheeBackups',
            username: 'u',
            password: 'p'
        });

        const abortError = new Error('aborted');
        abortError.name = 'AbortError';
        global.fetch.mockRejectedValueOnce(abortError);
        const timeoutRes = await client.putFileWithStatus('a.json', new Blob(['{}']), { retryCount: 0 });
        expect(timeoutRes).toEqual({ ok: false, status: 0, error: 'timeout' });

        global.fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
        const netRes = await client.putFileWithStatus('a.json', new Blob(['{}']), { retryCount: 0 });
        expect(netRes).toEqual({ ok: false, status: 0, error: 'network_error' });
    });
});
