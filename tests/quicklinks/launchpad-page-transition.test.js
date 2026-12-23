import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import { store } from '../../scripts/domains/quicklinks/store.js';
import { TimerManager } from '../../scripts/platform/lifecycle.js';
import { installLaunchpadGridMethods } from '../../scripts/domains/quicklinks/launchpad-grid.js';

vi.mock('../../scripts/shared/favicon.js', async importOriginal => ({
    ...await importOriginal(),
    setImageSrcWithFallback: vi.fn()
}));

class LaunchpadPageHarness {
    constructor() {
        this._state = {
            isDestroyed: false,
            currentPage: 0
        };
        this._dom = {
            pagesContainer: document.createElement('div'),
            indicator: document.createElement('div')
        };
        this._timers = new TimerManager();
        this._config = {
            MOTION: {
                pageAnimationMs: 400
            }
        };
    }

    mountPages(count = 4) {
        this._dom.pagesContainer.replaceChildren();
        for (let i = 0; i < count; i++) {
            const page = document.createElement('div');
            page.className = 'launchpad-page';
            page.dataset.page = String(i);
            const item = document.createElement('div');
            item.className = 'launchpad-item';
            item.dataset.id = `item-${i}`;
            item.tabIndex = 0;
            page.appendChild(item);
            this._dom.pagesContainer.appendChild(page);
        }
    }

    destroy() {
        this._timers.destroy();
    }
}

installLaunchpadGridMethods(LaunchpadPageHarness);

describe('Launchpad page transitions', () => {
    let harness;
    let rafCallbacks;
    let runNextFrame;

    beforeEach(() => {
        vi.useFakeTimers();
        rafCallbacks = [];
        runNextFrame = () => rafCallbacks.shift()?.();
        vi.spyOn(store, 'getPageCount').mockReturnValue(4);
        vi.stubGlobal('requestAnimationFrame', vi.fn((callback) => {
            rafCallbacks.push(callback);
            return rafCallbacks.length;
        }));
        vi.stubGlobal('cancelAnimationFrame', vi.fn());
        harness = new LaunchpadPageHarness();
        harness.mountPages();
    });

    afterEach(() => {
        harness?.destroy();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it('swipes pages from empty space with a mouse but not from an item', () => {
        harness._state.isOpen = true;
        harness._state.isSearching = false;
        harness._state.isPaused = false;
        harness._state.currentPage = 1;
        harness._dragState = { isDragging: false, canOperate: true };
        harness._dom.overlay = document.createElement('div');
        harness._dom.container = harness._dom.pagesContainer;
        harness._config.SWIPE = { threshold: 50, maxDeltaY: 100 };
        harness._goToPage = vi.fn((next) => { harness._state.currentPage = ((next % 4) + 4) % 4; });
        const page = harness._dom.pagesContainer.querySelector('.launchpad-page');
        const item = page.querySelector('.launchpad-item');
        const event = (target, x, y = 100) => ({
            button: 0, pointerType: 'mouse', pointerId: 7, target, clientX: x, clientY: y
        });

        harness._handlePagePointerDown(event(item, 200));
        harness._handlePagePointerUp(event(item, 100));
        expect(harness._goToPage).not.toHaveBeenCalled();

        harness._handlePagePointerDown(event(page, 200));
        expect(harness._dom.overlay.classList.contains('page-dragging')).toBe(true);
        expect(document.body.classList.contains('launchpad-page-dragging')).toBe(true);
        harness._handlePagePointerMove(event(page, 140));
        expect(harness._dom.pagesContainer.style.transform).toBe('translate3d(calc(-100% - 60px), 0, 0)');
        harness._handlePagePointerUp(event(page, 120));
        expect(harness._goToPage).toHaveBeenCalledWith(2, { force: true });
        expect(performance.now()).toBeLessThan(harness._suppressOverlayClickUntil);
        expect(document.body.classList.contains('launchpad-page-dragging')).toBe(false);

        harness._handlePagePointerDown(event(page, 200));
        harness._handlePagePointerMove(event(page, 240));
        expect(harness._dom.pagesContainer.style.transform).toBe('translate3d(calc(-200% + 40px), 0, 0)');
        harness._handlePagePointerUp(event(page, 270));
        expect(harness._goToPage).toHaveBeenLastCalledWith(1, { force: true });
    });

    it('keeps distant links in order but loads their icons only when in reach', () => {
        const items = Array.from({ length: 6 }, (_, i) => ({
            _id: `id-${i}`, title: `Site ${i}`, url: `https://example.org/${i}`, icon: 'assets/icons/photo.jpg'
        }));
        vi.spyOn(store, 'getPageCount').mockReturnValue(items.length);
        vi.spyOn(store, 'getPage').mockImplementation(i => [items[i]]);
        harness._gridSortableManager = { destroyAll: vi.fn() };
        harness._initSortables = vi.fn();
        harness._renderPages();
        const container = harness._dom.pagesContainer;
        const pages = Array.from(container.children);
        expect(pages.map(p => p.firstChild.dataset.id)).toEqual(items.map(i => i._id));
        expect(pages.map(p => !!p.querySelector('img'))).toEqual([true, true, false, false, false, true]);
        const first = pages[0].querySelector('img');
        harness._goToPage(3, { animate: false });
        expect(container.querySelectorAll('img')).toHaveLength(6);
        harness._goToPage(0, { animate: false });
        expect(pages[0].querySelector('img')).toBe(first);
    });

    it('animates a one-page loop bridge when circular navigation wraps from first to last page', () => {
        harness._state.currentPage = 0;

        harness._goToPage(-1);

        expect(harness._state.currentPage).toBe(3);
        expect(harness._dom.pagesContainer.children).toHaveLength(5);
        expect(harness._dom.pagesContainer.firstElementChild.classList.contains('wrap-clone')).toBe(true);
        expect(harness._dom.pagesContainer.firstElementChild.classList.contains('active')).toBe(true);
        expect(harness._dom.pagesContainer.firstElementChild.getAttribute('aria-hidden')).toBe('true');
        expect(harness._dom.pagesContainer.firstElementChild.hasAttribute('data-page')).toBe(false);
        expect(harness._dom.pagesContainer.firstElementChild.querySelector('.launchpad-item')?.hasAttribute('data-id')).toBe(false);
        expect(harness._dom.pagesContainer.style.transform).toBe('translate3d(-100%, 0, 0)');
        expect(harness._dom.pagesContainer.classList.contains('jumping')).toBe(true);
        expect(harness._dom.pagesContainer.querySelector('.launchpad-page[data-page="3"]')?.classList.contains('wrap-clone')).toBe(false);
        expect(harness._dom.pagesContainer.querySelector('.launchpad-item[data-id="item-3"]')?.closest('.wrap-clone')).toBeNull();

        runNextFrame();

        expect(harness._dom.pagesContainer.style.transform).toBe('translate3d(0%, 0, 0)');
        expect(harness._dom.pagesContainer.classList.contains('animating')).toBe(true);
        expect(harness._dom.pagesContainer.classList.contains('looping')).toBe(true);
        expect(harness._dom.pagesContainer.classList.contains('jumping')).toBe(false);
        expect(harness._dom.pagesContainer.style.transition).toBe('');

        vi.advanceTimersByTime(400);

        expect(harness._dom.pagesContainer.style.transform).toBe('translate3d(-300%, 0, 0)');
        expect(harness._dom.pagesContainer.classList.contains('animating')).toBe(false);
        expect(harness._dom.pagesContainer.classList.contains('jumping')).toBe(true);
        expect(harness._dom.pagesContainer.style.transition).toBe('none');
        expect(harness._dom.pagesContainer.querySelector('[data-page="3"]').classList.contains('active')).toBe(true);
        expect(harness._dom.pagesContainer.querySelector('.wrap-clone')).toBeNull();

        runNextFrame();
        expect(harness._dom.pagesContainer.classList.contains('jumping')).toBe(false);
        expect(harness._dom.pagesContainer.style.transition).toBe('');
    });

    it('animates a one-page loop bridge when circular navigation wraps from last to first page', () => {
        harness._state.currentPage = 3;

        harness._goToPage(4);

        expect(harness._state.currentPage).toBe(0);
        expect(harness._dom.pagesContainer.children).toHaveLength(5);
        expect(harness._dom.pagesContainer.lastElementChild.classList.contains('wrap-clone')).toBe(true);
        expect(harness._dom.pagesContainer.lastElementChild.classList.contains('active')).toBe(true);
        expect(harness._dom.pagesContainer.lastElementChild.getAttribute('aria-hidden')).toBe('true');
        expect(harness._dom.pagesContainer.lastElementChild.hasAttribute('data-page')).toBe(false);
        expect(harness._dom.pagesContainer.lastElementChild.querySelector('.launchpad-item')?.hasAttribute('data-id')).toBe(false);
        expect(harness._dom.pagesContainer.style.transform).toBe('translate3d(-400%, 0, 0)');
        expect(harness._dom.pagesContainer.classList.contains('animating')).toBe(true);
        expect(harness._dom.pagesContainer.classList.contains('looping')).toBe(true);
        expect(harness._dom.pagesContainer.classList.contains('jumping')).toBe(false);
        expect(harness._dom.pagesContainer.style.transition).toBe('');
        expect(harness._dom.pagesContainer.querySelector('.launchpad-page[data-page="0"]')?.classList.contains('wrap-clone')).toBe(false);
        expect(harness._dom.pagesContainer.querySelector('.launchpad-item[data-id="item-0"]')?.closest('.wrap-clone')).toBeNull();

        vi.advanceTimersByTime(400);

        expect(harness._dom.pagesContainer.style.transform).toBe('translate3d(0%, 0, 0)');
        expect(harness._dom.pagesContainer.classList.contains('animating')).toBe(false);
        expect(harness._dom.pagesContainer.classList.contains('jumping')).toBe(true);
        expect(harness._dom.pagesContainer.style.transition).toBe('none');
        expect(harness._dom.pagesContainer.querySelector('[data-page="0"]').classList.contains('active')).toBe(true);
        expect(harness._dom.pagesContainer.querySelector('.wrap-clone')).toBeNull();
    });

    it('keeps adjacent page movement animated', () => {
        harness._state.currentPage = 1;

        harness._goToPage(2);

        expect(harness._state.currentPage).toBe(2);
        expect(harness._dom.pagesContainer.style.transform).toBe('translate3d(-200%, 0, 0)');
        expect(harness._dom.pagesContainer.classList.contains('animating')).toBe(true);
        expect(harness._dom.pagesContainer.classList.contains('jumping')).toBe(false);
        expect(harness._dom.pagesContainer.style.transition).toBe('');
        expect(harness._dom.pagesContainer.querySelector('[data-page="2"]').classList.contains('active')).toBe(true);
        expect(harness._dom.pagesContainer.querySelector('[data-page="1"]').classList.contains('active')).toBe(false);
    });

    it('uses dedicated non-overshooting motion tokens for normal page switches', () => {
        const css = fs.readFileSync(`${process.cwd()}/styles/bundle.css`, 'utf8');

        expect(css).toContain('--launchpad-page-transition-duration: 320ms;');
        expect(css).toContain('--launchpad-page-transition-ease: var(--ease-out-strong);');
        expect(css).toContain('transition: transform var(--launchpad-page-transition-duration) var(--launchpad-page-transition-ease);');
        expect(css).toContain('.launchpad-pages.jumping');
        expect(css).toContain('.launchpad-pages.looping');
        expect(css).toContain('.launchpad-page.wrap-clone');
        expect(css).toContain('.launchpad-page.active');
    });
});
