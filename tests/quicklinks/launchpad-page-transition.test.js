import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { installLaunchpadGridMethods } from '../../scripts/domains/quicklinks/launchpad-grid.js';
import { store } from '../../scripts/domains/quicklinks/store.js';

const setImageSrc = vi.hoisted(() => vi.fn());
vi.mock('../../scripts/shared/favicon.js', () => ({
    buildIconCacheKey: (url) => url,
    getFaviconUrlCandidates: (url) => (url ? [`https://icon.test/${encodeURIComponent(url)}`] : []),
    setImageSrcWithFallback: setImageSrc
}));

class LaunchpadScrollHarness {
    constructor() {
        const wrapper = document.createElement('div');
        wrapper.className = 'launchpad-pages-wrapper';
        const pages = document.createElement('div');
        pages.className = 'launchpad-pages';
        wrapper.appendChild(pages);
        document.body.appendChild(wrapper);

        this._state = { isDestroyed: false, isOpen: true, currentPage: 0 };
        this._gridColumns = 6;
        this._gridRows = 4;
        this._config = { SORTABLE: { animationMs: 260, easing: 'cubic-bezier(0.25, 1, 0.5, 1)' } };
        this._dom = { pagesWrapper: wrapper, pagesContainer: pages };
        this._gridSortableManager = { destroyAll: vi.fn() };
        this._initSortables = vi.fn();
        this._iconObserver = null;
    }

    cleanup() {
        this._disconnectIconObserver();
        this._dom.pagesWrapper.remove();
    }
}

installLaunchpadGridMethods(LaunchpadScrollHarness);

describe('Launchpad vertical scroll grid', () => {
    const originalIO = globalThis.IntersectionObserver;

    afterEach(() => {
        globalThis.IntersectionObserver = originalIO;
        setImageSrc.mockClear();
        vi.restoreAllMocks();
        document.body.innerHTML = '';
    });

    it('flattens all store pages into one continuous grid container with no clones', () => {
        const pages = [
            Array.from({ length: 12 }, (_, i) => ({ _id: `p0_${i}`, title: `Item ${i}`, url: `https://a-${i}.example` })),
            Array.from({ length: 6 }, (_, i) => ({ _id: `p1_${i}`, title: `Item ${i + 12}`, url: `https://b-${i}.example` }))
        ];
        vi.spyOn(store, 'getPageCount').mockReturnValue(pages.length);
        vi.spyOn(store, 'getPage').mockImplementation((index) => pages[index] || []);

        const harness = new LaunchpadScrollHarness();
        harness._renderPages();

        const renderedPages = harness._dom.pagesContainer.querySelectorAll('.launchpad-page');
        expect(renderedPages).toHaveLength(1);
        expect(harness._dom.pagesContainer.querySelectorAll('.wrap-clone')).toHaveLength(0);
        const ids = Array.from(renderedPages[0].querySelectorAll('.launchpad-item')).map((el) => el.dataset.id);
        expect(ids).toHaveLength(18);
        expect(ids[0]).toBe('p0_0');
        expect(ids[17]).toBe('p1_5');
        harness.cleanup();
    });

    it('loads the initial batch eagerly and defers offscreen icons via IntersectionObserver', () => {
        const observed = [];
        let callback = null;
        globalThis.IntersectionObserver = class {
            constructor(cb, options) {
                callback = cb;
                this.options = options;
            }
            observe(target) { observed.push(target); }
            unobserve(target) {
                const idx = observed.indexOf(target);
                if (idx >= 0) observed.splice(idx, 1);
            }
            disconnect() { observed.length = 0; }
        };

        const items = Array.from({ length: 30 }, (_, i) => ({
            _id: `qlink_${i}`,
            title: `Site ${i}`,
            url: `https://site-${i}.example`
        }));
        vi.spyOn(store, 'getPageCount').mockReturnValue(2);
        vi.spyOn(store, 'getPage').mockImplementation((index) => (index === 0 ? items.slice(0, 24) : items.slice(24)));

        const harness = new LaunchpadScrollHarness();
        harness._renderPages();

        expect(setImageSrc).toHaveBeenCalledTimes(24);
        expect(observed).toHaveLength(6);
        expect(harness._iconObserver.options.root).toBe(harness._dom.pagesWrapper);

        // Simulate scrolling the first deferred icon near the viewport
        const firstDeferred = observed[0];
        callback([{ target: firstDeferred, isIntersecting: true }]);
        expect(setImageSrc).toHaveBeenCalledTimes(25);
        expect(observed).toHaveLength(5);
        harness.cleanup();
    });

    it('removes pagination indicator HTML and configures vertical scroll CSS with a thin scrollbar', () => {
        const html = readFileSync(resolve(process.cwd(), 'newtab.html'), 'utf8');
        expect(html).not.toContain('id="launchpadIndicator"');

        const css = readFileSync(resolve(process.cwd(), 'styles/bundle.css'), 'utf8');
        expect(css).toContain('overflow-y: auto;');
        expect(css).toContain('scrollbar-width: thin;');
        expect(css).toContain('.launchpad-pages-wrapper::-webkit-scrollbar');
        expect(css).not.toContain('.launchpad-pages.paginated');
        expect(css).not.toContain('.launchpad-indicator .page-dot');
    });
});
