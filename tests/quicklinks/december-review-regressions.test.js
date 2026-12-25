import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetMocks, setStorageData } from '../setup.js';
import { DragStateMachine } from '../../scripts/platform/lifecycle.js';

const mockSortableInstances = [];

vi.mock('../../scripts/libs/sortable-loader.js', () => ({
    getSortable: vi.fn(async () => class MockSortable {
        constructor(pageEl, config) {
            this.pageEl = pageEl;
            this.config = config;
            mockSortableInstances.push(this);
        }
        destroy() {}
    })
}));

function mountLaunchpadDom() {
    const overlay = document.createElement('div');
    overlay.id = 'launchpadOverlay';
    overlay.className = 'launchpad-overlay';
    overlay.setAttribute('aria-hidden', 'true');

    const container = document.createElement('div');
    container.id = 'launchpadContainer';

    const searchInput = document.createElement('input');
    searchInput.id = 'launchpadSearchInput';

    const searchResults = document.createElement('div');
    searchResults.id = 'launchpadSearchResults';
    searchResults.className = 'launchpad-search-results';

    const pagesWrapper = document.createElement('div');
    pagesWrapper.className = 'launchpad-pages-wrapper';

    const pagesContainer = document.createElement('div');
    pagesContainer.id = 'launchpadPages';

    pagesWrapper.appendChild(pagesContainer);
    container.appendChild(searchInput);
    container.appendChild(searchResults);
    container.appendChild(pagesWrapper);
    overlay.appendChild(container);
    document.body.appendChild(overlay);

    return () => {
        overlay.remove();
        document.querySelectorAll('.launchpad-folder-overlay').forEach((el) => el.remove());
        document.body.className = '';
    };
}

async function loadFreshModules() {
    vi.resetModules();
    const [{ store }, { launchpad }, { modalLayer }] = await Promise.all([
        import('../../scripts/domains/quicklinks/store.js'),
        import('../../scripts/domains/quicklinks/launchpad.js'),
        import('../../scripts/platform/modal-layer.js')
    ]);
    return { store, launchpad, modalLayer };
}

describe('December review regressions', () => {
    let cleanupDom = null;
    let activeStore = null;
    let activeLaunchpad = null;

    beforeEach(() => {
        resetMocks();
        mockSortableInstances.length = 0;
        setStorageData({
            storageVersion: 6,
            quicklinksItems: [],
            quicklinksDockPins: []
        }, 'sync');
        cleanupDom = mountLaunchpadDom();
    });

    afterEach(() => {
        activeLaunchpad?.destroy?.();
        activeStore?.destroy?.();
        activeLaunchpad = null;
        activeStore = null;
        cleanupDom?.();
        cleanupDom = null;
        vi.useRealTimers();
    });

    it('[C2] allows two consecutive drags within the 150ms cooldown window', () => {
        vi.useFakeTimers();
        const machine = new DragStateMachine(150);

        expect(machine.startDrag()).toBe(true);
        expect(machine.endDrag()).toBe(true);
        expect(machine.state).toBe('cooldown');

        vi.advanceTimersByTime(50);
        expect(machine.startDrag()).toBe(true);
        expect(machine.isDragging).toBe(true);

        // Old cooldown timer must not flip the active drag back to idle
        vi.advanceTimersByTime(200);
        expect(machine.isDragging).toBe(true);

        expect(machine.endDrag()).toBe(true);
        vi.advanceTimersByTime(150);
        expect(machine.isIdle).toBe(true);
        machine.destroy();
    });

    it('[H5] launchpad.destroy() cleans up modalLayer and body classes when open and searching', async () => {
        const { store, launchpad, modalLayer } = await loadFreshModules();
        activeStore = store;
        activeLaunchpad = launchpad;

        await store.init();
        await store.addItem({ title: 'Alpha', url: 'https://alpha.example' });
        await launchpad.init();
        await launchpad.open();

        // Simulate active search query that normal close() would only clear
        launchpad._state.isSearching = true;
        launchpad._state.searchQuery = 'alpha';
        const unregisterSpy = vi.spyOn(modalLayer, 'unregister');

        expect(document.body.classList.contains('launchpad-open')).toBe(true);

        launchpad.destroy();

        expect(launchpad._state.isDestroyed).toBe(true);
        expect(launchpad._state.isOpen).toBe(false);
        expect(document.body.classList.contains('launchpad-open')).toBe(false);
        expect(unregisterSpy).toHaveBeenCalledWith('launchpad');
    });

    it('[H6] handles folder close, quick reopen within 300ms, and launchpad.close() unregistering folder modalLayer', async () => {
        vi.useFakeTimers();
        const { store, launchpad, modalLayer } = await loadFreshModules();
        activeStore = store;
        activeLaunchpad = launchpad;

        await store.init();
        const a = await store.addItem({ title: 'One', url: 'https://one.example' });
        const b = await store.addItem({ title: 'Two', url: 'https://two.example' });
        const folder = await store.createFolder('Group', [a._id, b._id]);

        await launchpad.init();
        await launchpad.open();
        const unregisterSpy = vi.spyOn(modalLayer, 'unregister');

        launchpad._openFolderOverlay(folder._id);
        expect(document.querySelectorAll('.launchpad-folder-overlay')).toHaveLength(1);

        launchpad._closeFolderOverlay();
        vi.advanceTimersByTime(100);
        // Old overlay is still exiting
        expect(document.querySelectorAll('.launchpad-folder-overlay')).toHaveLength(1);

        // Quick reopen before 300ms removes the exiting overlay immediately
        launchpad._openFolderOverlay(folder._id);
        const overlaysAfterReopen = document.querySelectorAll('.launchpad-folder-overlay');
        expect(overlaysAfterReopen).toHaveLength(1);
        expect(overlaysAfterReopen[0]).toBe(launchpad._activeFolderOverlay);

        // Closing launchpad must close folder overlay immediately and unregister its modalLayer
        unregisterSpy.mockClear();
        launchpad.close({ force: true });
        expect(document.querySelectorAll('.launchpad-folder-overlay')).toHaveLength(0);
        expect(unregisterSpy).toHaveBeenCalledWith('launchpad-folder-overlay');
        expect(unregisterSpy).toHaveBeenCalledWith('launchpad');
    });

    it('[H7] concurrent child deletions on the same folder leave no dangling IDs and auto-dissolve', async () => {
        const { store } = await loadFreshModules();
        activeStore = store;

        await store.init();
        const a = await store.addItem({ title: 'A', url: 'https://a.example' });
        const b = await store.addItem({ title: 'B', url: 'https://b.example' });
        const c = await store.addItem({ title: 'C', url: 'https://c.example' });
        const folder = await store.createFolder('Triple', [a._id, b._id, c._id]);

        const [resA, resB] = await Promise.all([
            store.deleteItem(a._id),
            store.deleteItem(b._id)
        ]);

        expect(resA).toBe(true);
        expect(resB).toBe(true);
        expect(store.getItem(folder._id)).toBeNull();
        expect(store.getItem(a._id)).toBeNull();
        expect(store.getItem(b._id)).toBeNull();
        expect(store.getItem(c._id)).toBeTruthy();

        const topLevelIds = store.getAllItems().map((item) => item._id);
        expect(topLevelIds).toContain(c._id);
        expect(topLevelIds).not.toContain(folder._id);
    });

    it('[H7] concurrent removeFromFolder + deleteItem dissolves folder without losing surviving child', async () => {
        const { store } = await loadFreshModules();
        activeStore = store;

        await store.init();
        const a = await store.addItem({ title: 'A', url: 'https://a.example' });
        const b = await store.addItem({ title: 'B', url: 'https://b.example' });
        const c = await store.addItem({ title: 'C', url: 'https://c.example' });
        const folder = await store.createFolder('Triple2', [a._id, b._id, c._id]);

        await Promise.all([
            store.removeFromFolder(folder._id, a._id),
            store.deleteItem(b._id)
        ]);

        expect(store.getItem(folder._id)).toBeNull();
        const topLevelIds = store.getAllItems().map((item) => item._id);
        expect(topLevelIds).toContain(a._id);
        expect(topLevelIds).toContain(c._id);
        expect(topLevelIds).not.toContain(b._id);
    });

    it('[M7] canceled drag click guard auto-expires even if pointerup never fires', async () => {
        vi.useFakeTimers();
        const { store, launchpad } = await loadFreshModules();
        activeStore = store;
        activeLaunchpad = launchpad;

        await store.init();
        await launchpad.init();
        await launchpad.open();

        launchpad._armCanceledDragClickGuard();
        expect(launchpad._suppressCanceledDragClick).toBe(true);

        vi.advanceTimersByTime(400);
        expect(launchpad._suppressCanceledDragClick).toBe(false);
    });

    it('[M7] _handleDragEnd cleans up drag classes even if _syncOrderFromDom rejects', async () => {
        const { store, launchpad } = await loadFreshModules();
        activeStore = store;
        activeLaunchpad = launchpad;

        await store.init();
        const a = await store.addItem({ title: 'A', url: 'https://a.example' });
        await launchpad.init();
        await launchpad.open();

        const itemEl = launchpad._dom.pagesContainer.querySelector(`.launchpad-item[data-id="${a._id}"]`);
        const pageEl = launchpad._dom.pagesContainer.querySelector('.launchpad-page');
        document.body.classList.add('launchpad-dragging', 'app-dragging');
        const fallback = document.createElement('div');
        fallback.className = 'launchpad-item sortable-fallback';
        document.body.appendChild(fallback);

        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.spyOn(launchpad, '_syncOrderFromDom').mockRejectedValue(new Error('sync failed'));

        launchpad._handleDragStart({ item: itemEl, from: pageEl, originalEvent: { clientX: 10, clientY: 10 } });
        launchpad._handleDragEnd({ item: itemEl });

        await vi.waitFor(() => {
            expect(document.body.classList.contains('launchpad-dragging')).toBe(false);
            expect(document.body.classList.contains('app-dragging')).toBe(false);
            expect(fallback.isConnected).toBe(false);
        });
        warnSpy.mockRestore();
    });

    it('[M8] defers folder store rerender while main grid is dragging, but renders normally during cooldown', async () => {
        const { store, launchpad } = await loadFreshModules();
        activeStore = store;
        activeLaunchpad = launchpad;

        await store.init();
        const a = await store.addItem({ title: 'A', url: 'https://a.example' });
        const b = await store.addItem({ title: 'B', url: 'https://b.example' });
        const folder = await store.createFolder('F', [a._id, b._id]);
        await launchpad.init();
        await launchpad.open();

        const rerenderSpy = vi.spyOn(launchpad, '_rerenderPages').mockImplementation(() => {});

        launchpad._dragState.startDrag();
        launchpad._handleFolderStoreEvent('folderCreated', { folder });
        expect(rerenderSpy).not.toHaveBeenCalled();
        expect(launchpad._pendingRerender).toBe(true);

        // Transition to cooldown: folder events after merge commit should still refresh normally
        launchpad._dragState.endDrag();
        expect(launchpad._dragState.canOperate).toBe(false);
        launchpad._handleFolderStoreEvent('folderCreated', { folder });
        expect(rerenderSpy).toHaveBeenCalledTimes(1);
    });

    it('[M9] does not intercept arrow keys inside folder title input and refreshes folder thumbnail on child update', async () => {
        const { store, launchpad } = await loadFreshModules();
        activeStore = store;
        activeLaunchpad = launchpad;

        await store.init();
        const children = [];
        for (let i = 0; i < 16; i++) {
            children.push(await store.addItem({ title: `Item ${i}`, url: `https://item-${i}.example` }));
        }
        const folder = await store.createFolder('BigFolder', children.map((c) => c._id));

        await launchpad.init();
        await launchpad.open();
        launchpad._openFolderOverlay(folder._id);

        const overlay = launchpad._activeFolderOverlay;
        const titleInput = overlay.querySelector('.launchpad-folder-title-input');
        expect(titleInput).toBeTruthy();

        const arrowRight = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true });
        titleInput.dispatchEvent(arrowRight);
        expect(arrowRight.defaultPrevented).toBe(false);
        expect(launchpad._state.folderCurrentPage).toBe(0);

        // Updating a child inside the folder refreshes the folder's grid element and renderKey
        const folderElBefore = launchpad._dom.pagesContainer.querySelector(`.launchpad-folder[data-id="${folder._id}"]`);
        const renderKeyBefore = folderElBefore?.dataset.renderKey;
        const updatedChild = await store.updateItem(children[0]._id, { title: 'Renamed Child' });
        launchpad._updateItemIncremental(updatedChild);

        const folderElAfter = launchpad._dom.pagesContainer.querySelector(`.launchpad-folder[data-id="${folder._id}"]`);
        expect(folderElAfter?.dataset.renderKey).not.toBe(renderKeyBefore);
        expect(folderElAfter?.dataset.renderKey).toContain('Renamed Child');
    });

    it('[M9] renders folder style and 2x2 thumbnail in launchpad search results', async () => {
        const { store, launchpad } = await loadFreshModules();
        activeStore = store;
        activeLaunchpad = launchpad;

        await store.init();
        const a = await store.addItem({ title: 'First', url: 'https://first.example' });
        const b = await store.addItem({ title: 'Second', url: 'https://second.example' });
        const folder = await store.createFolder('Work Folder', [a._id, b._id]);

        await launchpad.init();
        await launchpad.open();
        launchpad._showSearchResults('Work');

        const resultEl = launchpad._dom.searchResults.querySelector(`.launchpad-item[data-id="${folder._id}"]`);
        expect(resultEl).toBeTruthy();
        expect(resultEl.classList.contains('launchpad-folder')).toBe(true);
        expect(resultEl.dataset.type).toBe('folder');
        expect(resultEl.querySelector('.launchpad-folder-grid')).toBeTruthy();
    });
});
