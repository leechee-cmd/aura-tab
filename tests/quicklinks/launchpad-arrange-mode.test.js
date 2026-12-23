import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setStorageData } from '../setup.js';

const sortableInstances = [];

vi.mock('../../scripts/libs/sortable-loader.js', () => {
    class FakeSortable {
        constructor(pageEl, config) {
            this.pageEl = pageEl;
            this.config = config;
            sortableInstances.push(this);
        }
        destroy() { }
    }
    return { getSortable: vi.fn(async () => FakeSortable) };
});

vi.mock('../../scripts/domains/quicklinks/context-menu.js', () => ({
    contextMenu: { close: vi.fn(), show: vi.fn() }
}));

vi.mock('../../scripts/shared/toast.js', () => ({
    toast: { show: vi.fn(), success: vi.fn(), error: vi.fn() }
}));

vi.mock('../../scripts/platform/i18n.js', () => ({
    t: (key) => key
}));

vi.mock('../../scripts/shared/favicon.js', () => ({
    getFaviconUrlCandidates: () => [],
    setImageSrcWithFallback: (img, _urls, fallback) => fallback(img),
    buildIconCacheKey: vi.fn(() => 'mock-cache-key')
}));

vi.mock('../../scripts/platform/modal-layer.js', () => ({
    modalLayer: {
        register: vi.fn(),
        unregister: vi.fn(),
        bringToFront: vi.fn(),
        shouldHandleClick: vi.fn(() => true),
        constructor: { LEVEL: { OVERLAY: 1, DIALOG: 2 } }
    }
}));

function mountLaunchpadDom() {
    const overlay = document.createElement('div');
    overlay.id = 'launchpadOverlay';
    const container = document.createElement('div');
    container.id = 'launchpadContainer';
    const searchBar = document.createElement('div');
    searchBar.className = 'launchpad-search-bar';
    const searchInput = document.createElement('input');
    searchInput.id = 'launchpadSearchInput';
    searchBar.appendChild(searchInput);
    const searchResults = document.createElement('div');
    searchResults.id = 'launchpadSearchResults';
    const pagesWrapper = document.createElement('div');
    pagesWrapper.className = 'launchpad-pages-wrapper';
    const pages = document.createElement('div');
    pages.id = 'launchpadPages';
    const indicator = document.createElement('div');
    indicator.id = 'launchpadIndicator';

    pagesWrapper.appendChild(pages);
    container.appendChild(searchBar);
    container.appendChild(searchResults);
    container.appendChild(pagesWrapper);
    container.appendChild(indicator);
    overlay.appendChild(container);
    document.body.appendChild(overlay);
    return { overlay, cleanup: () => overlay.remove() };
}

async function freshModules() {
    vi.resetModules();
    const storeMod = await import('../../scripts/domains/quicklinks/store.js');
    const launchpadMod = await import('../../scripts/domains/quicklinks/launchpad.js');
    return { store: storeMod.store, launchpad: launchpadMod.launchpad };
}

async function flushUntil(predicate, maxSteps = 24) {
    for (let i = 0; i < maxSteps; i++) {
        await Promise.resolve();
        if (predicate()) return true;
        vi.advanceTimersByTime(48);
        await Promise.resolve();
    }
    return predicate();
}

describe('Launchpad arrange mode', () => {
    let cleanup;
    let store;
    let launchpad;

    beforeEach(async () => {
        sortableInstances.length = 0;
        vi.useFakeTimers();
        setStorageData({ storageVersion: 4, quicklinksItems: [], quicklinksDockPins: [] }, 'sync');
        const dom = mountLaunchpadDom();
        cleanup = dom.cleanup;
        ({ store, launchpad } = await freshModules());
        await store.init();
        for (const name of ['Alpha', 'Beta', 'Gamma']) {
            await store.addItem({ title: name, url: `https://${name.toLowerCase()}.example` });
        }
        await launchpad.init();
        await launchpad._gridSortableManager.preload();
        await launchpad.open();
        await flushUntil(() => sortableInstances.length > 0);
    });

    afterEach(() => {
        launchpad?.destroy?.();
        store?.destroy?.();
        cleanup?.();
        document.body.className = '';
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    it('enters arrange mode only when a drag changes grid order', async () => {
        const inst = sortableInstances[0];
        const page = inst.pageEl;
        const [first] = page.querySelectorAll('.launchpad-item');
        const evt = { item: first, from: page, to: page };

        inst.config.onStart(evt);
        inst.config.onEnd(evt);
        await flushUntil(() => launchpad._dragState.canOperate);
        expect(launchpad._state.isArranging).toBe(false);
        expect(launchpad._dom.overlay.classList.contains('arranging')).toBe(false);

        inst.config.onStart(evt);
        page.appendChild(first);
        inst.config.onEnd(evt);
        expect(await flushUntil(() => launchpad._state.isArranging)).toBe(true);
        expect(launchpad._dom.overlay.classList.contains('arranging')).toBe(true);
        expect(document.body.classList.contains('launchpad-dragging')).toBe(false);
    });

    it('leaves arrange mode on blank click without closing, while an icon opens and exits', () => {
        const page = sortableInstances[0].pageEl;
        const item = page.querySelector('.launchpad-item');
        const openSpy = vi.spyOn(launchpad, '_handleItemClick').mockImplementation(() => {});

        launchpad._enterArrangeMode();
        launchpad._handleOverlayClick({ target: launchpad._dom.overlay });
        expect(launchpad._state.isArranging).toBe(false);
        expect(launchpad._state.isOpen).toBe(true);

        launchpad._enterArrangeMode();
        item.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        expect(openSpy).toHaveBeenCalledTimes(1);
        expect(launchpad._state.isArranging).toBe(false);

        launchpad._enterArrangeMode();
        launchpad._handleOverlayClick({ target: launchpad._dom.overlay });
        expect(launchpad._state.isOpen).toBe(true);
        launchpad._handleOverlayClick({ target: launchpad._dom.overlay });
        expect(launchpad._state.isOpen).toBe(false);
    });

    it('exits for search box clicks and Escape, but keeps arranging on indicator clicks', () => {
        const searchInput = document.getElementById('launchpadSearchInput');
        const indicator = document.getElementById('launchpadIndicator');

        launchpad._enterArrangeMode();
        searchInput.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        expect(launchpad._state.isArranging).toBe(false);

        launchpad._enterArrangeMode();
        indicator.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        expect(launchpad._state.isArranging).toBe(true);

        const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        document.dispatchEvent(escape);
        expect(launchpad._state.isArranging).toBe(false);
        expect(escape.defaultPrevented).toBe(true);
    });

    it('intercepts Escape before document-capture modal handlers while arranging', () => {
        let modalClosed = false;
        const modalKeydown = (event) => {
            if (event.key === 'Escape') {
                modalClosed = true;
                event.preventDefault();
                event.stopPropagation();
            }
        };
        document.addEventListener('keydown', modalKeydown, true);
        try {
            launchpad._enterArrangeMode();
            const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
            document.getElementById('launchpadSearchInput').dispatchEvent(escape);

            expect(modalClosed).toBe(false);
            expect(launchpad._state.isArranging).toBe(false);
            expect(launchpad._state.isOpen).toBe(true);
        } finally {
            document.removeEventListener('keydown', modalKeydown, true);
        }
    });

    it('cancels an active drag with Escape, restores the original grid snapshot and exits arranging', async () => {
        const inst = sortableInstances[0];
        const page = inst.pageEl;
        const items = Array.from(page.querySelectorAll('.launchpad-item'));
        const originalOrder = items.map((item) => item.dataset.id);
        const reorderSpy = vi.spyOn(store, 'reorderFromDom').mockResolvedValue();

        launchpad._enterArrangeMode();
        inst.config.onStart({ item: items[0], from: page, to: page });
        page.appendChild(items[0]);

        const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        launchpad._handleKeydown(escape);

        expect(escape.defaultPrevented).toBe(true);
        expect(launchpad._state.isArranging).toBe(false);
        expect(launchpad._dragState.isDragging).toBe(false);
        expect(launchpad._pageSwipeState).toBeNull();
        expect(document.body.classList.contains('launchpad-dragging')).toBe(false);
        expect(launchpad._dom.overlay.classList.contains('launchpad-dragging')).toBe(false);
        expect(page.classList.contains('in-drag')).toBe(false);
        expect(reorderSpy).toHaveBeenCalledTimes(1);
        expect(reorderSpy.mock.calls[0][0]).toEqual([originalOrder]);
    });

    it('destroy during an active drag restores the grid snapshot and clears visual state', async () => {
        const inst = sortableInstances[0];
        const page = inst.pageEl;
        const items = Array.from(page.querySelectorAll('.launchpad-item'));
        const originalOrder = items.map((item) => item.dataset.id);
        const reorderSpy = vi.spyOn(store, 'reorderFromDom').mockResolvedValue();

        launchpad._enterArrangeMode();
        inst.config.onStart({ item: items[0], from: page, to: page });
        page.appendChild(items[0]);
        launchpad.destroy();

        expect(launchpad._state.isDestroyed).toBe(true);
        expect(launchpad._state.isArranging).toBe(false);
        expect(launchpad._dragState.isDragging).toBe(false);
        expect(page.classList.contains('in-drag')).toBe(false);
        expect(document.body.classList.contains('launchpad-dragging')).toBe(false);
        expect(reorderSpy).toHaveBeenCalledTimes(1);
        expect(reorderSpy.mock.calls[0][0]).toEqual([originalOrder]);
        launchpad = null;
    });

    it('destroy cancels an active swipe guard and removes arrange state', () => {
        const overlay = launchpad._dom.overlay;
        const swipe = { pointerId: 7 };
        launchpad._pageSwipeState = swipe;
        launchpad._attachPageSwipeGuards(swipe);
        launchpad._enterArrangeMode();

        const select = new Event('selectstart', { cancelable: true });
        document.dispatchEvent(select);
        expect(select.defaultPrevented).toBe(true);

        launchpad.destroy();
        expect(launchpad._state.isArranging).toBe(false);
        expect(document.body.classList.contains('launchpad-page-dragging')).toBe(false);
        expect(overlay.classList.contains('page-dragging')).toBe(false);
        expect(overlay.classList.contains('arranging')).toBe(false);

        const after = new Event('selectstart', { cancelable: true });
        document.dispatchEvent(after);
        expect(after.defaultPrevented).toBe(false);
        launchpad = null;
    });
});
