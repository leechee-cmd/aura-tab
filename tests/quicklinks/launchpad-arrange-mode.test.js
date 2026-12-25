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
    toast: Object.assign(vi.fn(), { show: vi.fn(), success: vi.fn(), error: vi.fn() })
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
    pagesWrapper.appendChild(pages);
    container.appendChild(searchBar);
    container.appendChild(searchResults);
    container.appendChild(pagesWrapper);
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

    it('exits for search box clicks and Escape', () => {
        const searchInput = document.getElementById('launchpadSearchInput');

        launchpad._enterArrangeMode();
        searchInput.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        expect(launchpad._state.isArranging).toBe(false);

        launchpad._enterArrangeMode();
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

    it('cancels an active drag with Escape, restores the DOM order without writing store, and exits arranging', async () => {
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
        expect(document.body.classList.contains('launchpad-dragging')).toBe(false);
        expect(launchpad._dom.overlay.classList.contains('launchpad-dragging')).toBe(false);
        expect(page.classList.contains('in-drag')).toBe(false);
        expect(reorderSpy).not.toHaveBeenCalled();
        const restoredOrder = Array.from(launchpad._dom.pagesContainer.querySelectorAll('.launchpad-item'))
            .map((item) => item.dataset.id);
        expect(restoredOrder).toEqual(originalOrder);
    });

    it('destroy during an active drag clears visual state without writing stale snapshot to store', async () => {
        const inst = sortableInstances[0];
        const page = inst.pageEl;
        const items = Array.from(page.querySelectorAll('.launchpad-item'));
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
        expect(reorderSpy).not.toHaveBeenCalled();
        launchpad = null;
    });

    it('destroy disconnects the icon observer and removes arrange state', () => {
        const overlay = launchpad._dom.overlay;
        const disconnect = vi.fn();
        launchpad._iconObserver = { disconnect };
        launchpad._enterArrangeMode();

        launchpad.destroy();
        expect(disconnect).toHaveBeenCalledTimes(1);
        expect(launchpad._state.isArranging).toBe(false);
        expect(overlay.classList.contains('arranging')).toBe(false);
        launchpad = null;
    });

    it('keeps a folder merge target stable and confirms by dwell timer without pointer movement', () => {
        const page = sortableInstances[0].pageEl;
        const items = Array.from(page.querySelectorAll('.launchpad-item'));
        const source = items.find((el) => !el.dataset.id.startsWith('__SYSTEM_'));
        const target = items.find((el) => !el.dataset.id.startsWith('__SYSTEM_') && el !== source);
        const rect = { left: 300, right: 390, top: 200, bottom: 314, width: 90, height: 114 };
        target.getBoundingClientRect = () => rect;
        const originalElementsFromPoint = document.elementsFromPoint;
        document.elementsFromPoint = vi.fn(() => [target]);

        try {
            launchpad._handleDragStart({ item: source, from: page, to: page });
            launchpad._lastPointerPosition = { x: 345, y: 245 };
            launchpad._detectFolderDropTarget(345, 245);
            // Silent intent phase locks sorting without flashing the merge tray immediately
            expect(target.classList.contains('folder-merge-hover')).toBe(false);
            expect(launchpad._suppressSortSwap).toBe(true);
            expect(launchpad._handleDragMove()).toBe(false);

            // After intent delay, the frosted tray starts charging with matching CSS duration
            vi.advanceTimersByTime(launchpad._FOLDER_MERGE_INTENT_MS_ITEM);
            const expectedChargeMs = launchpad._FOLDER_MERGE_HOVER_MS_ITEM - launchpad._FOLDER_MERGE_INTENT_MS_ITEM;
            expect(target.classList.contains('folder-merge-hover')).toBe(true);
            expect(target.style.getPropertyValue('--folder-merge-ms')).toBe(`${expectedChargeMs}ms`);

            // Reaching total threshold confirms the merge
            vi.advanceTimersByTime(expectedChargeMs);
            expect(launchpad._pendingFolderMerge).toEqual({
                draggedId: source.dataset.id,
                targetId: target.dataset.id
            });
            expect(target.classList.contains('folder-merge-confirmed')).toBe(true);
            expect(document.body.classList.contains('folder-merge-ready')).toBe(true);
        } finally {
            launchpad._dragState.reset();
            launchpad._currentDraggedId = null;
            launchpad._resetFolderMergeHover();
            if (originalElementsFromPoint === undefined) delete document.elementsFromPoint;
            else document.elementsFromPoint = originalElementsFromPoint;
        }
    });

    it('uses frozen unscaled rect to prevent edge oscillation and reads live originalEvent coordinates in onMove', () => {
        const page = sortableInstances[0].pageEl;
        const items = Array.from(page.querySelectorAll('.launchpad-item'));
        const source = items.find((el) => !el.dataset.id.startsWith('__SYSTEM_'));
        const target = items.find((el) => !el.dataset.id.startsWith('__SYSTEM_') && el !== source);
        const targetIcon = target.querySelector('.launchpad-icon');
        let rect = { left: 310, right: 382, top: 208, bottom: 280, width: 72, height: 72 };
        targetIcon.getBoundingClientRect = () => rect;
        const originalElementsFromPoint = document.elementsFromPoint;
        document.elementsFromPoint = vi.fn(() => [target]);

        try {
            launchpad._handleDragStart({ item: source, from: page, to: page });
            // Hovering the title below the icon keeps sorting free
            expect(launchpad._handleDragMove({}, { clientX: 345, clientY: 298 })).toBe(true);
            expect(target.classList.contains('folder-merge-hover')).toBe(false);
            expect(launchpad._suppressSortSwap).toBe(false);

            // onMove uses live originalEvent coords even when _lastPointerPosition was stale (title)
            expect(launchpad._handleDragMove({}, { clientX: 328, clientY: 245 })).toBe(false);
            vi.advanceTimersByTime(launchpad._FOLDER_MERGE_INTENT_MS_ITEM);
            expect(target.classList.contains('folder-merge-hover')).toBe(true);

            // Even if CSS shrinks the icon rect, the frozen unscaled snapshot keeps the target stable
            rect = { left: 325, right: 367, top: 223, bottom: 265, width: 42, height: 42 };
            document.elementsFromPoint = vi.fn(() => []);
            launchpad._detectFolderDropTarget(328, 245);
            expect(launchpad._folderMergeHoverTarget).toBe(target.dataset.id);
            expect(target.classList.contains('folder-merge-hover')).toBe(true);

            // Exiting the frozen rect cancels everything cleanly
            launchpad._detectFolderDropTarget(290, 245);
            expect(launchpad._folderMergeHoverTarget).toBeNull();
            expect(target.classList.contains('folder-merge-hover')).toBe(false);
            expect(launchpad._suppressSortSwap).toBe(false);

            // Approaching from above buffers swap briefly (~120ms) so merges aren't dodged,
            // then allows vertical swapping once the buffer elapses (or immediately on the side/below)
            target.getBoundingClientRect = () => ({ left: 300, right: 390, top: 200, bottom: 314, width: 90, height: 114 });
            rect = { left: 310, right: 382, top: 208, bottom: 280, width: 72, height: 72 };
            expect(launchpad._handleDragMove({ related: target }, { clientX: 345, clientY: 202 })).toBe(false);
            vi.advanceTimersByTime(launchpad._SORT_SWAP_DELAY_MS);
            expect(launchpad._handleDragMove({ related: target }, { clientX: 345, clientY: 202 })).toBe(true);
            // Passing horizontally beside the icon swaps immediately with zero delay
            launchpad._resetSortSwapDelay();
            expect(launchpad._handleDragMove({ related: target }, { clientX: 295, clientY: 202 })).toBe(true);
            // Passing below the icon into the title swaps immediately with zero delay
            expect(launchpad._handleDragMove({ related: target }, { clientX: 345, clientY: 295 })).toBe(true);
        } finally {
            launchpad._dragState.reset();
            launchpad._currentDraggedId = null;
            launchpad._resetFolderMergeHover();
            if (originalElementsFromPoint === undefined) delete document.elementsFromPoint;
            else document.elementsFromPoint = originalElementsFromPoint;
        }
    });

    it('moves the sortable ghost into an empty horizontal gap between wide CSS grid cells', () => {
        const page = sortableInstances[0].pageEl;
        page.classList.add('active');
        const items = Array.from(page.querySelectorAll('.launchpad-item')).filter((el) => !el.dataset.id.startsWith('__SYSTEM_'));
        const [first, second, third] = items;
        // Put ghost at the end (after third), mimicking the screenshot gap between first and second
        third.classList.add('sortable-ghost');
        page.appendChild(third);

        page.getBoundingClientRect = () => ({ left: 0, right: 1200, top: 0, bottom: 800, width: 1200, height: 800 });
        first.getBoundingClientRect = () => ({ left: 40, right: 128, top: 200, bottom: 314, width: 88, height: 114 });
        second.getBoundingClientRect = () => ({ left: 260, right: 348, top: 200, bottom: 314, width: 88, height: 114 });
        third.getBoundingClientRect = () => ({ left: 480, right: 568, top: 200, bottom: 314, width: 88, height: 114 });
        const originalElementsFromPoint = document.elementsFromPoint;
        document.elementsFromPoint = vi.fn(() => [page]);

        try {
            launchpad._dragState.startDrag();
            launchpad._currentDraggedId = third.dataset.id;
            launchpad._lastGapMoveAt = 0;

            const moved = launchpad._tryInsertGhostInEmptyGap(190, 250);
            expect(moved).toBe(true);
            expect(third.nextElementSibling).toBe(second);
            expect(first.nextElementSibling).toBe(third);
        } finally {
            third.classList.remove('sortable-ghost');
            launchpad._dragState.reset();
            launchpad._currentDraggedId = null;
            launchpad._resetSortSwapDelay();
            if (originalElementsFromPoint === undefined) delete document.elementsFromPoint;
            else document.elementsFromPoint = originalElementsFromPoint;
        }
    });

    it('keeps the confirmed merge tray visible on drop until async merge resolves', async () => {
        const page = sortableInstances[0].pageEl;
        const items = Array.from(page.querySelectorAll('.launchpad-item'));
        const source = items.find((el) => !el.dataset.id.startsWith('__SYSTEM_'));
        const target = items.find((el) => !el.dataset.id.startsWith('__SYSTEM_') && el !== source);
        target.getBoundingClientRect = () => ({ left: 300, right: 390, top: 200, bottom: 314, width: 90, height: 114 });
        const originalElementsFromPoint = document.elementsFromPoint;
        document.elementsFromPoint = vi.fn(() => [target]);
        let resolveMerge;
        vi.spyOn(store, 'mergeItemsIntoFolder').mockImplementation(() => new Promise((resolve) => {
            resolveMerge = resolve;
        }));

        try {
            launchpad._handleDragStart({ item: source, from: page, to: page });
            launchpad._detectFolderDropTarget(345, 245);
            vi.advanceTimersByTime(launchpad._FOLDER_MERGE_HOVER_MS_ITEM);
            expect(target.classList.contains('folder-merge-confirmed')).toBe(true);

            launchpad._handleDragEnd({ item: source, from: page, to: page });
            // Body drag-shrink clears immediately, while target confirmed tray stays until commit
            expect(document.body.classList.contains('folder-merge-ready')).toBe(false);
            expect(target.classList.contains('folder-merge-confirmed')).toBe(true);

            vi.advanceTimersByTime(32);
            await Promise.resolve();
            expect(target.classList.contains('folder-merge-confirmed')).toBe(true);

            resolveMerge({ _id: 'qfolder_test', type: 'folder', children: [target.dataset.id, source.dataset.id] });
            await Promise.resolve();
            await Promise.resolve();
            expect(target.classList.contains('folder-merge-confirmed')).toBe(false);
        } finally {
            launchpad._dragState.reset();
            launchpad._currentDraggedId = null;
            launchpad._resetFolderMergeHover();
            if (originalElementsFromPoint === undefined) delete document.elementsFromPoint;
            else document.elementsFromPoint = originalElementsFromPoint;
        }
    });

    it('auto-scrolls the wrapper vertically when dragging near the top or bottom edge', () => {
        const wrapper = launchpad._dom.pagesWrapper;
        wrapper.getBoundingClientRect = () => ({ left: 200, right: 1100, top: 100, bottom: 500, width: 900, height: 400 });
        Object.defineProperty(wrapper, 'scrollTop', { value: 120, writable: true, configurable: true });
        launchpad._detectFolderDropTarget = vi.fn();
        launchpad._dragState.startDrag();

        launchpad._handlePointerMove({ clientX: 500, clientY: 492 });
        expect(launchpad._autoScrollVelocity).toBeGreaterThan(0);
        vi.advanceTimersByTime(32);
        expect(wrapper.scrollTop).toBeGreaterThan(120);

        const afterDown = wrapper.scrollTop;
        launchpad._handlePointerMove({ clientX: 500, clientY: 108 });
        expect(launchpad._autoScrollVelocity).toBeLessThan(0);
        vi.advanceTimersByTime(32);
        expect(wrapper.scrollTop).toBeLessThan(afterDown);

        launchpad._handlePointerMove({ clientX: 500, clientY: 300 });
        expect(launchpad._autoScrollVelocity).toBe(0);
    });

    it('reuses launchpad search result icons across keystrokes and clones only loaded home icons', () => {
        launchpad._state.isOpen = true;
        launchpad._handleSearchInput('alpha');
        const first = launchpad._dom.searchResults.querySelector('.launchpad-item .launchpad-icon');
        expect(first).toBeTruthy();

        launchpad._handleSearchInput('alph');
        const second = launchpad._dom.searchResults.querySelector('.launchpad-item .launchpad-icon');
        expect(second).toBe(first);

        launchpad._clearSearch();
        const item = store.getAllItems().find((entry) => !entry.isSystemItem && entry.title === 'Alpha');
        const homeItem = Array.from(launchpad._dom.pagesContainer.querySelectorAll('.launchpad-item'))
            .find((el) => el.dataset.id === item._id);
        const homeIcon = homeItem.querySelector('.launchpad-icon');

        homeIcon.innerHTML = '<img src="blob:loading-icon">';
        const freshForUnloaded = launchpad._getSearchResultIcon(item);
        expect(freshForUnloaded.querySelector('img')?.getAttribute('src')).not.toBe('blob:loading-icon');

        launchpad._clearSearch();
        homeIcon.innerHTML = '<img src="blob:test-icon">';
        const loadedImg = homeIcon.querySelector('img');
        Object.defineProperty(loadedImg, 'complete', { value: true });
        Object.defineProperty(loadedImg, 'naturalWidth', { value: 64 });
        const cloned = launchpad._getSearchResultIcon(item);
        expect(cloned).not.toBe(homeIcon);
        expect(cloned.querySelector('img')?.getAttribute('src')).toBe('blob:test-icon');

        const updatedAppearance = launchpad._getSearchResultIcon({
            ...item,
            iconAppearance: { mode: 'text', text: 'AL', backgroundColor: '#112233' }
        });
        expect(updatedAppearance).not.toBe(cloned);
    });

    it('yields Escape to open folders or higher-level modals while arranging', async () => {
        const { modalLayer } = await import('../../scripts/platform/modal-layer.js');

        launchpad._enterArrangeMode();
        launchpad._state.openFolderId = 'folder-1';
        const folderEscape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        launchpad._handleArrangeEscapeCapture(folderEscape);
        expect(folderEscape.defaultPrevented).toBe(false);
        expect(launchpad._state.isArranging).toBe(true);
        launchpad._state.openFolderId = null;

        modalLayer.shouldHandleClick.mockReturnValueOnce(false);
        const menuEscape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        launchpad._handleArrangeEscapeCapture(menuEscape);
        expect(menuEscape.defaultPrevented).toBe(false);
        expect(launchpad._state.isArranging).toBe(true);
    });

    it('clears pending folder merge when pointer leaves the target after dwell confirmation', () => {
        const page = sortableInstances[0].pageEl;
        const items = Array.from(page.querySelectorAll('.launchpad-item'));
        const source = items.find((el) => !el.dataset.id.startsWith('__SYSTEM_'));
        const target = items.find((el) => !el.dataset.id.startsWith('__SYSTEM_') && el !== source);
        target.getBoundingClientRect = () => ({ left: 300, right: 390, top: 200, bottom: 314, width: 90, height: 114 });
        const originalElementsFromPoint = document.elementsFromPoint;
        document.elementsFromPoint = vi.fn(() => [target]);

        try {
            launchpad._handleDragStart({ item: source, from: page, to: page });
            launchpad._detectFolderDropTarget(345, 245);
            vi.advanceTimersByTime(launchpad._FOLDER_MERGE_HOVER_MS_ITEM);
            expect(launchpad._pendingFolderMerge).toEqual({
                draggedId: source.dataset.id,
                targetId: target.dataset.id
            });
            expect(document.body.classList.contains('folder-merge-ready')).toBe(true);

            document.elementsFromPoint = vi.fn(() => []);
            launchpad._detectFolderDropTarget(20, 20);
            expect(launchpad._pendingFolderMerge).toBeNull();
            expect(target.classList.contains('folder-merge-confirmed')).toBe(false);
            expect(document.body.classList.contains('folder-merge-ready')).toBe(false);
        } finally {
            launchpad._timers.clearTimeout('folderMergeHover');
            launchpad._dragState.reset();
            launchpad._currentDraggedId = null;
            launchpad._clearFolderMergeHover();
            if (originalElementsFromPoint === undefined) delete document.elementsFromPoint;
            else document.elementsFromPoint = originalElementsFromPoint;
        }
    });

    it('restores synchronously via _rerenderPages without calling reorderFromDom and respects render: false', async () => {
        const inst = sortableInstances[0];
        const page = inst.pageEl;
        const [first] = page.querySelectorAll('.launchpad-item');
        const reorderSpy = vi.spyOn(store, 'reorderFromDom').mockResolvedValue();
        const rerenderSpy = vi.spyOn(launchpad, '_rerenderPages').mockImplementation(() => {});

        inst.config.onStart({ item: first, from: page, to: page });
        launchpad._cancelGridDrag({ render: false });
        expect(reorderSpy).not.toHaveBeenCalled();
        expect(rerenderSpy).not.toHaveBeenCalled();

        inst.config.onStart({ item: first, from: page, to: page });
        expect(launchpad._dragState.isDragging).toBe(true);
        launchpad._cancelGridDrag();
        expect(reorderSpy).not.toHaveBeenCalled();
        expect(rerenderSpy).toHaveBeenCalledTimes(1);
    });

    it('clears rejected full-folder state on next move instead of staying stuck on cached rect', async () => {
        const children = [];
        for (let i = 0; i < store.CONFIG.MAX_FOLDER_CHILDREN; i++) {
            const child = await store.addItem({ title: `Child ${i}`, url: `https://c${i}.example` });
            children.push(child._id);
        }
        const folder = await store.createFolder('Full', children);
        const outsider = await store.addItem({ title: 'Outsider', url: 'https://out.example' });
        await flushUntil(() => launchpad._dom.pagesContainer.querySelector(`.launchpad-folder[data-id="${folder._id}"]`));

        const page = launchpad._dom.pagesContainer.querySelector('.launchpad-page');
        const folderEl = page.querySelector(`.launchpad-folder[data-id="${folder._id}"]`);
        const sourceEl = page.querySelector(`.launchpad-item[data-id="${outsider._id}"]`);
        folderEl.getBoundingClientRect = () => ({ left: 300, right: 390, top: 200, bottom: 314, width: 90, height: 114 });

        const originalElementsFromPoint = document.elementsFromPoint;
        document.elementsFromPoint = vi.fn(() => [folderEl]);

        try {
            launchpad._handleDragStart({ item: sourceEl, from: page, to: page });
            launchpad._detectFolderDropTarget(345, 245);
            expect(launchpad._folderMergePhase).toBe('rejected');
            expect(folderEl.classList.contains('folder-merge-rejected')).toBe(true);

            // Simulate Sortable shifting the full folder away while pointer stays at (345, 245)
            document.elementsFromPoint = vi.fn(() => []);
            launchpad._detectFolderDropTarget(345, 245);
            expect(launchpad._folderMergePhase).toBe('idle');
            expect(folderEl.classList.contains('folder-merge-rejected')).toBe(false);
        } finally {
            launchpad._dragState.reset();
            launchpad._currentDraggedId = null;
            launchpad._clearFolderMergeHover();
            if (originalElementsFromPoint === undefined) delete document.elementsFromPoint;
            else document.elementsFromPoint = originalElementsFromPoint;
        }
    });

    it('invalidates cached merge rect when pagesWrapper scrollTop changes', () => {
        const page = sortableInstances[0].pageEl;
        const items = Array.from(page.querySelectorAll('.launchpad-item'));
        const source = items.find((el) => !el.dataset.id.startsWith('__SYSTEM_'));
        const target = items.find((el) => !el.dataset.id.startsWith('__SYSTEM_') && el !== source);
        target.getBoundingClientRect = () => ({ left: 300, right: 390, top: 200, bottom: 314, width: 90, height: 114 });
        const originalElementsFromPoint = document.elementsFromPoint;
        document.elementsFromPoint = vi.fn(() => [target]);

        try {
            launchpad._dom.pagesWrapper.scrollTop = 0;
            launchpad._handleDragStart({ item: source, from: page, to: page });
            launchpad._detectFolderDropTarget(345, 245);
            expect(launchpad._folderMergeHoverTarget).toBe(target.dataset.id);

            // Scroll the wrapper and move away: cached rect at scrollTop=0 must not lock hit testing
            launchpad._dom.pagesWrapper.scrollTop = 120;
            document.elementsFromPoint = vi.fn(() => []);
            launchpad._detectFolderDropTarget(345, 245);
            expect(launchpad._folderMergeHoverTarget).toBeNull();
        } finally {
            launchpad._dom.pagesWrapper.scrollTop = 0;
            launchpad._dragState.reset();
            launchpad._currentDraggedId = null;
            launchpad._clearFolderMergeHover();
            if (originalElementsFromPoint === undefined) delete document.elementsFromPoint;
            else document.elementsFromPoint = originalElementsFromPoint;
        }
    });

    it('skips merge-end cleanup and hover clearing if a new drag starts before merge resolves', async () => {
        const inst = sortableInstances[0];
        const page = inst.pageEl;
        const items = Array.from(page.querySelectorAll('.launchpad-item')).filter((el) => !el.dataset.id.startsWith('__SYSTEM_'));
        const [source, target] = items;
        let rejectMerge;
        vi.spyOn(store, 'mergeItemsIntoFolder').mockImplementation(() => new Promise((_, reject) => {
            rejectMerge = reject;
        }));
        const clearHoverSpy = vi.spyOn(launchpad, '_clearFolderMergeHover');
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

        inst.config.onStart({ item: source, from: page, to: page });
        launchpad._pendingFolderMerge = { draggedId: source.dataset.id, targetId: target.dataset.id };
        inst.config.onEnd({ item: source, from: page, to: page });

        // Wait for dragEndPhase1 to launch mergeItemsIntoFolder and cooldown to clear,
        // then start a brand-new drag before the previous merge promise settles
        vi.advanceTimersByTime(300);
        inst.config.onStart({ item: target, from: page, to: page });
        vi.advanceTimersByTime(20);
        expect(launchpad._dragState.isDragging).toBe(true);
        const clearCountAfterNewStart = clearHoverSpy.mock.calls.length;

        rejectMerge(new Error('network fail'));
        await Promise.resolve();
        await Promise.resolve();

        expect(clearHoverSpy.mock.calls.length).toBe(clearCountAfterNewStart);
        expect(document.body.classList.contains('launchpad-dragging')).toBe(true);
        warnSpy.mockRestore();
    });

    it('replaces cached search result icon node when an item is edited', () => {
        const item = { _id: 'qlink_edit', title: 'Old', url: 'https://old.example', icon: 'icon-a' };
        const first = launchpad._getSearchResultIcon(item);
        const same = launchpad._getSearchResultIcon(item);
        expect(same).toBe(first);
        expect(launchpad._searchResultIcons.size).toBe(1);

        const edited = { ...item, title: 'New', icon: 'icon-b' };
        const second = launchpad._getSearchResultIcon(edited);
        expect(second).not.toBe(first);
        expect(launchpad._searchResultIcons.size).toBe(1);
    });
});
