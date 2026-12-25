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

    return {
        getSortable: vi.fn(async () => FakeSortable)
    };
});

vi.mock('../../scripts/domains/quicklinks/context-menu.js', () => ({
    contextMenu: {
        close: vi.fn(),
        show: vi.fn()
    }
}));

vi.mock('../../scripts/shared/toast.js', () => ({
    toast: {
        show: vi.fn(),
        success: vi.fn(),
        error: vi.fn()
    }
}));

vi.mock('../../scripts/platform/i18n.js', () => ({
    t: (key) => key
}));

vi.mock('../../scripts/shared/dom.js', () => ({
    readCssVarMs: (name, fallback) => fallback,
    readCssVarString: (name, fallback) => fallback,
    updateElement: (el) => el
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
        constructor: {
            LEVEL: {
                OVERLAY: 1,
                DIALOG: 2
            }
        }
    }
}));

function mountLaunchpadDom() {
    const overlay = document.createElement('div');
    overlay.id = 'launchpadOverlay';

    const container = document.createElement('div');
    container.id = 'launchpadContainer';

    const pagesWrapper = document.createElement('div');
    pagesWrapper.className = 'launchpad-pages-wrapper';

    const pages = document.createElement('div');
    pages.id = 'launchpadPages';

    const searchInput = document.createElement('input');
    searchInput.id = 'launchpadSearchInput';

    const searchResults = document.createElement('div');
    searchResults.id = 'launchpadSearchResults';

    pagesWrapper.appendChild(pages);
    container.appendChild(searchInput);
    container.appendChild(searchResults);
    container.appendChild(pagesWrapper);
    overlay.appendChild(container);

    document.body.appendChild(overlay);
    return {
        overlay,
        cleanup: () => overlay.remove()
    };
}

async function freshModules() {
    vi.resetModules();
    const storeMod = await import('../../scripts/domains/quicklinks/store.js');
    const launchpadMod = await import('../../scripts/domains/quicklinks/launchpad.js');
    return { store: storeMod.store, launchpad: launchpadMod.launchpad };
}

async function createFolderWithChildren(store, count = 13) {
    const childIds = [];
    for (let i = 0; i < count; i++) {
        const item = await store.addItem({
            title: `Item ${i}`,
            url: `https://example-${i}.com`,
            icon: ''
        });
        childIds.push(item._id);
    }
    return store.createFolder('Folder', childIds);
}

async function flushDragLifecycle() {
    await Promise.resolve();
    vi.advanceTimersByTime(64);
    await Promise.resolve();
}

async function waitFor(predicate, timeoutMs = 3000, stepMs = 20) {
    let elapsed = 0;
    while (elapsed <= timeoutMs) {
        await Promise.resolve();
        if (predicate()) return true;
        vi.advanceTimersByTime(stepMs);
        await Promise.resolve();
        if (predicate()) return true;
        elapsed += stepMs;
    }
    return false;
}

describe('Launchpad folder drag', () => {
    beforeEach(() => {
        sortableInstances.length = 0;
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('should allow consecutive drags in folder overlay without reopening', async () => {
        setStorageData({
            storageVersion: 4,
            quicklinksItems: [],
            quicklinksDockPins: [],
            launchpadGridColumns: 6,
            launchpadGridRows: 4
        }, 'sync');

        const { cleanup } = mountLaunchpadDom();
        const { store, launchpad } = await freshModules();

        await store.init();
        const folder = await createFolderWithChildren(store, 13);

        await launchpad.init();
        await launchpad.open();
        await launchpad._folderSortableManager.preload();

        launchpad._openFolderOverlay(folder._id);
        await flushDragLifecycle();

        const folderInstances = sortableInstances.filter((instance) =>
            instance.pageEl.classList.contains('launchpad-folder-content')
        );
        expect(folderInstances.length).toBeGreaterThan(1);

        const sourceInst = folderInstances[0];
        const sourcePage = sourceInst.pageEl;
        const dragItem = sourcePage.querySelector('.launchpad-item');
        const evt = { item: dragItem, from: sourcePage, to: sourcePage };

        sourceInst.config.onStart(evt);
        expect(launchpad._isFolderDragActive(folder._id)).toBe(true);

        sourceInst.config.onEnd(evt);
        expect(await waitFor(() => !launchpad._isFolderDragActive(folder._id))).toBe(true);

        sourceInst.config.onStart(evt);
        expect(launchpad._isFolderDragActive(folder._id)).toBe(true);

        sourceInst.config.onEnd(evt);
        expect(await waitFor(() => !launchpad._isFolderDragActive(folder._id))).toBe(true);

        launchpad.close();
        launchpad.destroy?.();
        store.destroy?.();
        cleanup();
    });

    it('should not rerender base launchpad pages when reordering inside folder overlay', async () => {
        setStorageData({
            storageVersion: 4,
            quicklinksItems: [],
            quicklinksDockPins: [],
            launchpadGridColumns: 6,
            launchpadGridRows: 4
        }, 'sync');

        const { cleanup } = mountLaunchpadDom();
        const { store, launchpad } = await freshModules();

        await store.init();
        const folder = await createFolderWithChildren(store, 13);

        await launchpad.init();
        await launchpad.open();
        await launchpad._folderSortableManager.preload();

        launchpad._openFolderOverlay(folder._id);
        await flushDragLifecycle();

        const rerenderSpy = vi.spyOn(launchpad, '_rerenderPages');

        const folderInstances = sortableInstances.filter((instance) =>
            instance.pageEl.classList.contains('launchpad-folder-content')
        );
        const sourceInst = folderInstances[0];
        const sourcePage = sourceInst.pageEl;
        const dragItem = sourcePage.querySelector('.launchpad-item');
        const evt = { item: dragItem, from: sourcePage, to: sourcePage };

        sourceInst.config.onStart(evt);
        sourceInst.config.onEnd(evt);

        expect(await waitFor(() => !launchpad._isFolderDragActive(folder._id))).toBe(true);
        expect(rerenderSpy).not.toHaveBeenCalled();

        launchpad.close();
        launchpad.destroy?.();
        store.destroy?.();
        cleanup();
    });

    it('should defer base grid update until folder overlay closes after reorder', async () => {
        setStorageData({
            storageVersion: 4,
            quicklinksItems: [],
            quicklinksDockPins: [],
            launchpadGridColumns: 6,
            launchpadGridRows: 4
        }, 'sync');

        const { cleanup } = mountLaunchpadDom();
        const { store, launchpad } = await freshModules();

        await store.init();
        const folder = await createFolderWithChildren(store, 13);

        await launchpad.init();
        await launchpad.open();
        await launchpad._folderSortableManager.preload();

        launchpad._openFolderOverlay(folder._id);
        await flushDragLifecycle();

        const rerenderSpy = vi.spyOn(launchpad, '_rerenderPages');
        const folderIconUpdateSpy = vi.spyOn(launchpad, '_updateFolderElementInGrid');

        const folderInstances = sortableInstances.filter((instance) =>
            instance.pageEl.classList.contains('launchpad-folder-content')
        );
        const sourceInst = folderInstances[0];
        const sourcePage = sourceInst.pageEl;
        const dragItem = sourcePage.querySelector('.launchpad-item');
        const evt = { item: dragItem, from: sourcePage, to: sourcePage };

        sourceInst.config.onStart(evt);
        sourceInst.config.onEnd(evt);

        expect(await waitFor(() => !launchpad._isFolderDragActive(folder._id))).toBe(true);
        expect(folderIconUpdateSpy).not.toHaveBeenCalled();
        expect(rerenderSpy).not.toHaveBeenCalled();

        launchpad._closeFolderOverlay();

        expect(folderIconUpdateSpy).toHaveBeenCalledTimes(1);
        expect(folderIconUpdateSpy).toHaveBeenCalledWith(folder._id);
        expect(rerenderSpy).not.toHaveBeenCalled();

        launchpad.close();
        launchpad.destroy?.();
        store.destroy?.();
        cleanup();
    });

    it('should use folder-specific dragging class without toggling launchpad-dragging', async () => {
        setStorageData({
            storageVersion: 4,
            quicklinksItems: [],
            quicklinksDockPins: [],
            launchpadGridColumns: 6,
            launchpadGridRows: 4
        }, 'sync');

        const { cleanup } = mountLaunchpadDom();
        const { store, launchpad } = await freshModules();

        await store.init();
        const folder = await createFolderWithChildren(store, 13);

        await launchpad.init();
        await launchpad.open();
        await launchpad._folderSortableManager.preload();

        launchpad._openFolderOverlay(folder._id);
        await flushDragLifecycle();

        const folderInstances = sortableInstances.filter((instance) =>
            instance.pageEl.classList.contains('launchpad-folder-content')
        );
        const sourceInst = folderInstances[0];
        const sourcePage = sourceInst.pageEl;
        const dragItem = sourcePage.querySelector('.launchpad-item');
        const evt = { item: dragItem, from: sourcePage, to: sourcePage };

        sourceInst.config.onStart(evt);
        await flushDragLifecycle();

        expect(document.body.classList.contains('launchpad-folder-dragging')).toBe(true);
        expect(document.body.classList.contains('launchpad-dragging')).toBe(false);
        expect(document.body.classList.contains('app-dragging')).toBe(true);

        sourceInst.config.onEnd(evt);
        expect(await waitFor(() => !launchpad._isFolderDragActive(folder._id))).toBe(true);
        await flushDragLifecycle();

        expect(document.body.classList.contains('launchpad-folder-dragging')).toBe(false);
        expect(document.body.classList.contains('launchpad-dragging')).toBe(false);
        expect(document.body.classList.contains('app-dragging')).toBe(false);

        launchpad.close();
        launchpad.destroy?.();
        store.destroy?.();
        cleanup();
    });

    it('should support pin and unpin to Dock from folder child context callbacks', async () => {
        setStorageData({
            storageVersion: 4,
            quicklinksItems: [],
            quicklinksDockPins: [],
            launchpadGridColumns: 6,
            launchpadGridRows: 4
        }, 'sync');

        const { cleanup } = mountLaunchpadDom();
        const { store, launchpad } = await freshModules();

        await store.init();
        const child = await store.addItem({
            title: 'Child Item',
            url: 'https://example.com',
            icon: ''
        });
        const folder = await store.createFolder('Folder', [child._id]);

        await launchpad.init();
        await launchpad.open();

        const callbacks = launchpad._buildFolderChildContextCallbacks(folder._id, child._id, child);
        expect(typeof callbacks.onAddToDock).toBe('function');
        expect(typeof callbacks.onRemoveFromDock).toBe('function');

        await callbacks.onAddToDock();
        expect(store.isPinned(child._id)).toBe(true);

        await callbacks.onRemoveFromDock();
        expect(store.isPinned(child._id)).toBe(false);

        launchpad.close();
        launchpad.destroy?.();
        store.destroy?.();
        cleanup();
    });

    it('should auto-page across folder pages and create ghost page on full last page', async () => {
        setStorageData({
            storageVersion: 4,
            quicklinksItems: [],
            quicklinksDockPins: [],
            launchpadGridColumns: 6,
            launchpadGridRows: 4
        }, 'sync');

        const { cleanup } = mountLaunchpadDom();
        const { store, launchpad } = await freshModules();

        await store.init();
        const folder = await createFolderWithChildren(store, 13);

        await launchpad.init();
        await launchpad.open();
        await launchpad._folderSortableManager.preload();

        launchpad._openFolderOverlay(folder._id);
        await flushDragLifecycle();

        const overlay = document.querySelector(`.launchpad-folder-overlay[data-folder-id="${folder._id}"]`);
        expect(overlay).not.toBeNull();
        overlay.getBoundingClientRect = () => ({
            left: 0,
            right: 1000,
            top: 0,
            bottom: 600,
            width: 1000,
            height: 600
        });

        const folderInstances = sortableInstances.filter((instance) =>
            instance.pageEl.classList.contains('launchpad-folder-content')
        );
        const sourceInst = folderInstances.find((instance) => instance.pageEl.dataset.page === '0');
        const sourcePage = sourceInst.pageEl;
        const dragItem = sourcePage.querySelector('.launchpad-item');
        const evt = { item: dragItem, from: sourcePage, to: sourcePage };

        sourceInst.config.onStart(evt);
        launchpad._handleFolderPointerMove({ clientX: 995, clientY: 200 });
        vi.advanceTimersByTime(launchpad._config.AUTO_PAGE_DELAY + 10);

        expect(launchpad._state.folderCurrentPage).toBe(1);

        // Force “last page full” semantics to trigger ghost page creation with current dataset.
        overlay.dataset.pageSize = '1';
        launchpad._handleFolderPointerMove({ clientX: 995, clientY: 200 });
        vi.advanceTimersByTime(launchpad._config.AUTO_PAGE_DELAY + launchpad._config.GHOST_PAGE_DELAY + 20);

        const pagesAfterGhost = overlay.querySelectorAll('.launchpad-folder-content');
        expect(pagesAfterGhost.length).toBe(3);
        expect(launchpad._state.folderCurrentPage).toBe(2);

        sourceInst.config.onEnd(evt);
        expect(await waitFor(() => !launchpad._isFolderDragActive(folder._id))).toBe(true);

        launchpad.close();
        launchpad.destroy?.();
        store.destroy?.();
        cleanup();
    });

    it('keeps dock pins when adding items to folders, places merged folders at target slot, and auto-dissolves at one child', async () => {
        setStorageData({
            storageVersion: 4,
            quicklinksItems: [],
            quicklinksDockPins: []
        }, 'sync');

        const { store } = await freshModules();
        await store.init();
        const first = await store.addItem({ title: 'First', url: 'https://first.example' });
        const second = await store.addItem({ title: 'Second', url: 'https://second.example' });
        const third = await store.addItem({ title: 'Third', url: 'https://third.example' });
        const fourth = await store.addItem({ title: 'Fourth', url: 'https://fourth.example' });
        await store.pinToDock(first._id);
        await store.pinToDock(third._id);

        // Dragging an earlier item onto a later item replaces the target's exact slot (no off-by-one drift)
        const folder = await store.mergeItemsIntoFolder(first._id, second._id);
        expect(folder).toBeTruthy();
        const nonSystemIds = () => store.getPage(0).filter((item) => !item.isSystemItem).map((item) => item._id);
        expect(nonSystemIds()).toEqual([folder._id, third._id, fourth._id]);
        expect(store.isPinned(first._id)).toBe(true);

        // Adding another pinned item to an existing folder preserves its Dock pin
        expect(await store.addToFolder(folder._id, third._id)).toBe(true);
        expect(store.isPinned(third._id)).toBe(true);
        expect(store.getItem(folder._id).children).toEqual([second._id, first._id, third._id]);

        // Removing down to 2 children keeps the folder
        expect(await store.removeFromFolder(folder._id, third._id)).toBe(true);
        expect(store.getItem(folder._id)?.children).toEqual([second._id, first._id]);

        // Removing one more leaves 1 child → auto-dissolves folder, keeping remaining item at folder slot
        expect(await store.removeFromFolder(folder._id, first._id)).toBe(true);
        expect(store.getItem(folder._id)).toBeNull();
        expect(nonSystemIds()).toEqual([second._id, first._id, third._id, fourth._id]);

        // Deleting a child that leaves 1 child also auto-dissolves and keeps the survivor's Dock pin
        const folder2 = await store.mergeItemsIntoFolder(second._id, first._id);
        expect(await store.deleteItem(second._id)).toBe(true);
        expect(store.getItem(folder2._id)).toBeNull();
        expect(store.isPinned(first._id)).toBe(true);
        expect(store.getPage(0).map((item) => item._id)).toContain(first._id);

        store.destroy?.();
    });

    it('extracts item and closes folder overlay when released outside folder panel', async () => {
        setStorageData({
            storageVersion: 4,
            quicklinksItems: [],
            quicklinksDockPins: []
        }, 'sync');

        const { cleanup } = mountLaunchpadDom();
        const { store, launchpad } = await freshModules();
        await store.init();
        const folder = await createFolderWithChildren(store, 3);
        const [firstChildId] = folder.children;

        await launchpad.init();
        await launchpad.open();
        await launchpad._folderSortableManager.preload();

        launchpad._openFolderOverlay(folder._id);
        await flushDragLifecycle();

        const overlay = document.querySelector(`.launchpad-folder-overlay[data-folder-id="${folder._id}"]`);
        const panel = overlay.querySelector('.launchpad-folder-panel');
        panel.getBoundingClientRect = () => ({ left: 200, right: 800, top: 100, bottom: 500, width: 600, height: 400 });

        const folderInst = sortableInstances.find((instance) =>
            instance.pageEl.classList.contains('launchpad-folder-content')
        );
        expect(folderInst.config.supportPointer).toBe(true);
        const sourcePage = folderInst.pageEl;
        const dragItem = sourcePage.querySelector(`.launchpad-item[data-id="${firstChildId}"]`);
        const evt = { item: dragItem, from: sourcePage, to: sourcePage, originalEvent: { clientX: 400, clientY: 300 } };

        folderInst.config.onStart(evt);
        launchpad._handleFolderPointerMove({ clientX: 50, clientY: 300 });
        expect(overlay.classList.contains('is-dragging-outside')).toBe(true);

        folderInst.config.onEnd({ ...evt, originalEvent: { clientX: 50, clientY: 300 } });
        expect(await waitFor(() => launchpad._state.openFolderId === null)).toBe(true);
        expect(store.getItem(folder._id).children).not.toContain(firstChildId);
        expect(store.getPage(0).some((item) => item._id === firstChildId)).toBe(true);
        expect(overlay.classList.contains('is-dragging-outside')).toBe(false);

        launchpad.close();
        launchpad.destroy?.();
        store.destroy?.();
        cleanup();
    });

    it('shows reject feedback for a full folder without freezing normal sorting', async () => {
        setStorageData({
            storageVersion: 4,
            quicklinksItems: [],
            quicklinksDockPins: []
        }, 'sync');

        const { cleanup } = mountLaunchpadDom();
        const { store, launchpad } = await freshModules();
        await store.init();
        const extra = await store.addItem({ title: 'Extra', url: 'https://extra.example' });
        const fullFolder = await createFolderWithChildren(store, store.CONFIG.MAX_FOLDER_CHILDREN);

        await launchpad.init();
        await launchpad.open();
        await launchpad._gridSortableManager.preload();

        const page = launchpad._dom.pagesContainer.querySelector('.launchpad-page');
        const sourceEl = page.querySelector(`.launchpad-item[data-id="${extra._id}"]`);
        const folderEl = page.querySelector(`.launchpad-item[data-id="${fullFolder._id}"]`);
        folderEl.getBoundingClientRect = () => ({ left: 300, right: 390, top: 200, bottom: 314, width: 90, height: 114 });
        const originalElementsFromPoint = document.elementsFromPoint;
        document.elementsFromPoint = vi.fn(() => [folderEl]);

        try {
            launchpad._handleDragStart({ item: sourceEl, from: page, to: page });
            launchpad._detectFolderDropTarget(340, 250);
            expect(folderEl.classList.contains('folder-merge-rejected')).toBe(true);
            expect(launchpad._suppressSortSwap).toBe(false);
        } finally {
            document.elementsFromPoint = originalElementsFromPoint;
            launchpad.close();
            launchpad.destroy?.();
            store.destroy?.();
            cleanup();
        }
    });

    it('reuses untouched item DOM nodes when merging two items into a folder', async () => {
        setStorageData({
            storageVersion: 4,
            quicklinksItems: [],
            quicklinksDockPins: []
        }, 'sync');

        const { cleanup } = mountLaunchpadDom();
        const { store, launchpad } = await freshModules();
        await store.init();
        const a = await store.addItem({ title: 'Alpha', url: 'https://alpha.example' });
        const b = await store.addItem({ title: 'Beta', url: 'https://beta.example' });
        const c = await store.addItem({ title: 'Gamma', url: 'https://gamma.example' });

        await launchpad.init();
        await launchpad.open();

        const page = launchpad._dom.pagesContainer.querySelector('.launchpad-page');
        const untouchedBefore = page.querySelector(`.launchpad-item[data-id="${c._id}"]`);
        expect(untouchedBefore).toBeTruthy();

        const folder = await store.mergeItemsIntoFolder(a._id, b._id);
        await flushDragLifecycle();

        const updatedPage = launchpad._dom.pagesContainer.querySelector('.launchpad-page');
        const untouchedAfter = updatedPage.querySelector(`.launchpad-item[data-id="${c._id}"]`);
        const folderEl = updatedPage.querySelector(`.launchpad-folder[data-id="${folder._id}"]`);
        expect(folderEl).toBeTruthy();
        expect(updatedPage).toBe(page);
        expect(untouchedAfter).toBe(untouchedBefore);

        launchpad.close();
        launchpad.destroy?.();
        store.destroy?.();
        cleanup();
    });

    it('runs FLIP transform animation for shifted items on the active page during reflow', async () => {
        setStorageData({
            storageVersion: 4,
            quicklinksItems: [],
            quicklinksDockPins: []
        }, 'sync');

        const { cleanup } = mountLaunchpadDom();
        const { store, launchpad } = await freshModules();
        await store.init();
        const a = await store.addItem({ title: 'Alpha', url: 'https://alpha.example' });
        const b = await store.addItem({ title: 'Beta', url: 'https://beta.example' });
        const c = await store.addItem({ title: 'Gamma', url: 'https://gamma.example' });

        await launchpad.init();
        await launchpad.open();

        const page = launchpad._dom.pagesContainer.querySelector('.launchpad-page');
        const gammaEl = page.querySelector(`.launchpad-item[data-id="${c._id}"]`);
        const animateSpy = vi.fn(() => ({ cancel: vi.fn() }));
        let calls = 0;
        gammaEl.getBoundingClientRect = () => {
            calls += 1;
            const left = calls === 1 ? 300 : 200;
            return { left, top: 100, width: 90, height: 114, right: left + 90, bottom: 214 };
        };
        gammaEl.animate = animateSpy;

        await store.mergeItemsIntoFolder(a._id, b._id);
        await flushDragLifecycle();

        expect(animateSpy).toHaveBeenCalled();
        const [frames] = animateSpy.mock.calls[0];
        expect(frames[0].transform).toBe('translate3d(100px, 0px, 0)');
        expect(frames[1].transform).toBe('translate3d(0, 0, 0)');

        launchpad.close();
        launchpad.destroy?.();
        store.destroy?.();
        cleanup();
    });

    it('uses centered folder panel bounds for auto-paging and cancels when outside panel', async () => {
        setStorageData({
            storageVersion: 4,
            quicklinksItems: [],
            quicklinksDockPins: []
        }, 'sync');

        const { cleanup } = mountLaunchpadDom();
        const { store, launchpad } = await freshModules();
        await store.init();
        const a = await store.addItem({ title: 'Alpha', url: 'https://alpha.example' });
        const b = await store.addItem({ title: 'Beta', url: 'https://beta.example' });
        const folder = await store.createFolder('Centered', [a._id, b._id]);

        await launchpad.init();
        await launchpad.open();
        launchpad._openFolderOverlay(folder._id);
        await flushDragLifecycle();

        const overlay = document.querySelector(`.launchpad-folder-overlay[data-folder-id="${folder._id}"]`);
        const panel = overlay.querySelector('.launchpad-folder-panel');
        overlay.getBoundingClientRect = () => ({ left: 0, right: 1200, top: 0, bottom: 800, width: 1200, height: 800 });
        panel.getBoundingClientRect = () => ({ left: 300, right: 900, top: 150, bottom: 650, width: 600, height: 500 });

        launchpad._startFolderAutoPaging(overlay, folder._id);

        // Near panel right edge (880 is within 60px of 900, far from overlay's 1200) -> auto-page triggers
        launchpad._handleFolderPointerMove({ clientX: 880, clientY: 400 });
        expect(overlay.classList.contains('is-dragging-outside')).toBe(false);
        expect(launchpad._folderAutoPageDirection).toBe(1);

        // Outside panel (950 > 900) -> drag-out mode cancels auto-page
        launchpad._handleFolderPointerMove({ clientX: 950, clientY: 400 });
        expect(overlay.classList.contains('is-dragging-outside')).toBe(true);
        expect(launchpad._folderAutoPageDirection).toBeNull();

        launchpad._stopFolderAutoPaging();
        launchpad.close();
        launchpad.destroy?.();
        store.destroy?.();
        cleanup();
    });

    it('emits folderChanged when deleting a child leaves >=2 children and closes overlay on dissolve without duplicate refresh', async () => {
        setStorageData({
            storageVersion: 4,
            quicklinksItems: [],
            quicklinksDockPins: []
        }, 'sync');

        const { cleanup } = mountLaunchpadDom();
        const { store, launchpad } = await freshModules();
        await store.init();
        const a = await store.addItem({ title: 'Alpha', url: 'https://alpha.example' });
        const b = await store.addItem({ title: 'Beta', url: 'https://beta.example' });
        const c = await store.addItem({ title: 'Gamma', url: 'https://gamma.example' });
        const folder = await store.createFolder('Group', [a._id, b._id, c._id]);

        const events = [];
        const unsubscribe = store.subscribe((event, data) => events.push({ event, data }));

        await launchpad.init();
        await launchpad.open();
        launchpad._openFolderOverlay(folder._id);
        await flushDragLifecycle();

        const refreshSpy = vi.spyOn(launchpad, '_refreshFolderOverlay');
        const callbacksA = launchpad._buildFolderChildContextCallbacks(folder._id, a._id, a);
        await callbacksA.onDelete();
        await flushDragLifecycle();

        expect(events.some((e) => e.event === 'folderChanged' && e.data?.folderId === folder._id && e.data?.action === 'removeChild')).toBe(true);
        expect(refreshSpy).toHaveBeenCalledTimes(1);
        expect(launchpad._state.openFolderId).toBe(folder._id);

        const callbacksB = launchpad._buildFolderChildContextCallbacks(folder._id, b._id, b);
        await callbacksB.onDelete();
        await flushDragLifecycle();

        expect(events.some((e) => e.event === 'folderDeleted' && e.data?.folderId === folder._id && e.data?.dissolved === true)).toBe(true);
        expect(refreshSpy).toHaveBeenCalledTimes(1);
        expect(launchpad._state.openFolderId).toBeNull();

        unsubscribe();
        launchpad.close();
        launchpad.destroy?.();
        store.destroy?.();
        cleanup();
    });
});
