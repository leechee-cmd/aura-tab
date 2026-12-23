import { describe, expect, it, vi } from 'vitest';

const loadIcon = vi.fn();
vi.mock('../../scripts/shared/favicon.js', () => ({
    buildIconCacheKey: () => 'icon-key',
    getFaviconUrlCandidates: () => ['https://example.org/favicon.ico'],
    setImageSrcWithFallback: (...args) => loadIcon(...args)
}));

describe('search result icon loading', () => {
    it('waits for a resolved site icon instead of flashing the pending letter tile', async () => {
        const { createIconElement } = await import('../../scripts/domains/quicklinks/icon-renderer.js');
        createIconElement({ title: 'GitHub', url: 'https://github.com' }, 'searchlink', false, { pendingFallback: false });
        expect(loadIcon.mock.calls[0][3].onPending).toBeUndefined();
        expect(typeof loadIcon.mock.calls[0][2]).toBe('function');

        loadIcon.mockClear();
        createIconElement({ title: 'GitHub', url: 'https://github.com' }, 'quicklink');
        expect(typeof loadIcon.mock.calls[0][3].onPending).toBe('function');
    });
});
