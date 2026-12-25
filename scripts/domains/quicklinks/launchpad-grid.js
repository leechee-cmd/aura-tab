import { store } from './store.js';
import { readCssVarMs, readCssVarString } from '../../shared/dom.js';
import {
    createItemElement as createLaunchpadItem,
    hasDeferredIcon,
    loadDeferredIcon,
    updateItemIcon as updateLaunchpadIcon,
    updateItemTitle as updateLaunchpadTitle
} from './icon-renderer.js';

function buildItemRenderKey(item) {
    if (!item) return '';
    if (item.type === 'folder') {
        const children = Array.isArray(item.children) ? item.children : [];
        const preview = children.slice(0, 4).map((childId) => {
            const child = store.getItem(childId);
            if (!child) return String(childId || '');
            const appearance = child.iconAppearance ? JSON.stringify(child.iconAppearance) : '';
            return `${childId}:${child.title || ''}:${child.url || ''}:${child.icon || ''}:${appearance}`;
        }).join('|');
        return `folder:${item.title || ''}\0${children.length}\0${preview}`;
    }
    const appearance = item.iconAppearance ? JSON.stringify(item.iconAppearance) : '';
    return `item:${item.title || ''}\0${item.url || ''}\0${item.icon || ''}\0${appearance}`;
}

function clearTransientDragState(el) {
    if (!el) return;
    el.classList.remove(
        'sortable-chosen',
        'sortable-ghost',
        'sortable-drag',
        'folder-merge-hover',
        'folder-merge-confirmed',
        'folder-merge-rejected'
    );
    el.style.removeProperty('--folder-merge-ms');
    el.style.transform = '';
    el.style.willChange = '';
    el.style.transition = '';
    el.style.opacity = '';
}

function collectFlatItems() {
    const flat = [];
    const pageCount = store.getPageCount();
    for (let pageIndex = 0; pageIndex < pageCount; pageIndex++) {
        const pageItems = store.getPage(pageIndex);
        if (!Array.isArray(pageItems)) continue;
        for (const item of pageItems) {
            if (item) flat.push(item);
        }
    }
    return flat;
}

const launchpadGridMethods = {
    _applyGridDensityValues(columns, rows) {
        if (!this._dom.container) return;

        if (Number.isFinite(columns) && columns > 0) {
            this._dom.container.style.setProperty('--lp-grid-columns', String(columns));
            const maxWidth = columns * 150;
            this._dom.container.style.setProperty('--lp-max-width', `${maxWidth}px`);
        }

        if (Number.isFinite(rows) && rows > 0) {
            this._dom.container.style.setProperty('--lp-grid-rows', String(rows));
        }
    },

    _syncConfigFromCss() {
        if (!this._dom.container) return;

        const style = getComputedStyle(this._dom.container);

        const durationFast = readCssVarMs('--duration-fast', 150);
        const durationNormal = readCssVarMs('--duration-normal', 250);
        const durationSortable = readCssVarMs('--duration-sortable', 260);
        const easeSortable = readCssVarString('--ease-sortable', 'cubic-bezier(0.25, 1, 0.5, 1)');

        this._config.MOTION.justDraggedLockMs = durationFast;
        this._config.MOTION.searchDebounceMs = durationFast;
        this._config.MOTION.deferredRerenderMs = durationNormal;
        this._config.MOTION.postDragCleanupMs = durationNormal;
        this._config.SORTABLE.animationMs = durationSortable;
        this._config.SORTABLE.easing = easeSortable;

        const rawCols = style.getPropertyValue('--lp-grid-columns').trim();
        const cols = Number.parseInt(rawCols, 10);
        if (Number.isFinite(cols) && cols > 0) {
            this._gridColumns = cols;
        }

        const rawRows = style.getPropertyValue('--lp-grid-rows').trim();
        const rows = Number.parseInt(rawRows, 10);
        if (Number.isFinite(rows) && rows > 0) {
            this._gridRows = rows;
        }

        this._config.PAGINATION.itemsPerPage = this.getItemsPerPage();

        if (typeof store.setPageSizeHint === 'function') {
            store.setPageSizeHint(this._config.PAGINATION.itemsPerPage);
        }
    },

    getItemsPerPage() {
        return this._gridColumns * this._gridRows;
    },

    _disconnectIconObserver() {
        if (this._iconObserver) {
            this._iconObserver.disconnect();
            this._iconObserver = null;
        }
    },

    _observeDeferredIcons(gridEl) {
        this._disconnectIconObserver();
        if (!gridEl) return;

        const deferred = [];
        for (const icon of gridEl.querySelectorAll('.launchpad-item > .launchpad-icon')) {
            if (hasDeferredIcon(icon)) deferred.push(icon);
        }
        if (deferred.length === 0) return;

        if (typeof IntersectionObserver !== 'function') {
            for (const icon of deferred) loadDeferredIcon(icon, 'launchpad');
            return;
        }

        const observer = new IntersectionObserver((entries) => {
            for (const entry of entries) {
                if (!entry.isIntersecting) continue;
                loadDeferredIcon(entry.target, 'launchpad');
                observer.unobserve(entry.target);
            }
        }, {
            root: this._dom.pagesWrapper || null,
            rootMargin: '200px 0px'
        });

        for (const icon of deferred) observer.observe(icon);
        this._iconObserver = observer;
    },

    _updateItemIncremental(item) {
        if (!item || !item._id) return;

        if (this._dom.pagesContainer) {
            const updated = this._updateItemElementById(this._dom.pagesContainer, item);
            if (!updated) {
                const parentFolder = store.getFolderForItem?.(item._id);
                if (parentFolder) {
                    this._updateFolderElementInGrid?.(parentFolder._id);
                    const folderEl = this._dom.pagesContainer.querySelector(`.launchpad-folder[data-id="${parentFolder._id}"]`);
                    if (folderEl) {
                        folderEl.dataset.renderKey = buildItemRenderKey(parentFolder);
                    }
                }
            }
        }

        if (this._state.isSearching && this._dom.searchResults) {
            this._updateItemElementById(this._dom.searchResults, item);
        }
    },

    _updateItemElementById(container, item) {
        const itemEl = container.querySelector(`.launchpad-item[data-id="${item._id}"]`);
        if (!itemEl) return false;

        updateLaunchpadTitle(itemEl, item, 'launchpad');
        updateLaunchpadIcon(itemEl, item, 'launchpad');
        itemEl.dataset.renderKey = buildItemRenderKey(item);
        return true;
    },

    _deleteItemIncremental(itemId) {
        if (!itemId) return;

        const elementsToRemove = [];

        if (this._dom.pagesContainer) {
            const el = this._dom.pagesContainer.querySelector(`.launchpad-item[data-id="${itemId}"]`);
            if (el) elementsToRemove.push(el);
        }

        if (this._state.isSearching && this._dom.searchResults) {
            const el = this._dom.searchResults.querySelector(`.launchpad-item[data-id="${itemId}"]`);
            if (el) elementsToRemove.push(el);
        }

        if (elementsToRemove.length === 0) return;

        for (const itemEl of elementsToRemove) {
            itemEl.style.transition = 'opacity var(--duration-fast) var(--ease-out), transform var(--duration-fast) var(--ease-out)';
            itemEl.style.opacity = '0';
            itemEl.style.transform = 'scale(0.8)';
        }

        const timerName = `deleteItem_${itemId}`;
        this._timers.setTimeout(timerName, () => {
            if (this._state.isDestroyed || !this._state.isOpen) return;

            for (const el of elementsToRemove) {
                if (el.isConnected) {
                    el.remove();
                }
            }
        }, this._config.MOTION.deleteAnimationMs);
    },

    _handleResize() {
        this._scheduleLayoutResync('resize');
    },

    _scheduleLayoutResync(reason = 'unknown', _retryCount = 0) {
        if (this._state.isDestroyed || !this._state.isOpen) return;

        this._timers.setTimeout('layoutResync', () => {
            if (this._state.isDestroyed || !this._state.isOpen) return;

            if (this._dragState?.isDragging) {
                if (_retryCount >= 10) {
                    console.warn('[Launchpad] Layout resync aborted: drag state appears stuck, forcing reset');
                    this._dragState.reset();
                } else {
                    this._timers.setTimeout('layoutResync', () => this._scheduleLayoutResync(reason, _retryCount + 1), 200);
                    return;
                }
            }

            const beforeCols = this._gridColumns;
            const beforeRows = this._gridRows;
            this._syncConfigFromCss();
            const afterCols = this._gridColumns;
            const afterRows = this._gridRows;

            if (beforeCols === afterCols && beforeRows === afterRows) return;

            if (this._state.isSearching) {
                this._needsRerenderAfterSearch = true;
                return;
            }

            this._rerenderPages();
        }, 120);
    },

    _renderPages() {
        if (!this._dom.pagesContainer || this._state.isDestroyed) return;

        this._gridSortableManager.destroyAll();
        this._disconnectIconObserver();

        const container = this._dom.pagesContainer;
        const existingPages = Array.from(container.querySelectorAll('.launchpad-page'));
        const existingItems = new Map();
        for (const pageEl of existingPages) {
            for (const child of Array.from(pageEl.children)) {
                if (child.classList?.contains('launchpad-item') && child.dataset.id) {
                    existingItems.set(child.dataset.id, child);
                }
            }
        }

        let gridEl = existingPages[0];
        if (!gridEl) {
            gridEl = document.createElement('div');
            gridEl.className = 'launchpad-page active';
            container.appendChild(gridEl);
        } else {
            gridEl.className = 'launchpad-page active';
        }
        gridEl.dataset.page = '0';
        gridEl.setAttribute('aria-current', 'page');

        for (let i = 1; i < existingPages.length; i++) {
            existingPages[i].remove();
        }

        const items = collectFlatItems();
        const eagerCount = Math.max(24, this.getItemsPerPage() || 24);
        const canObserve = typeof IntersectionObserver === 'function';

        const reduceMotion = typeof window !== 'undefined' &&
            window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true;
        const canAnimateReflow = this._state.isOpen && !document.hidden && !reduceMotion &&
            !this._dragState?.isDragging && existingItems.size > 0;
        const firstRects = new Map();
        if (canAnimateReflow) {
            for (const el of existingItems.values()) {
                if (el.parentNode !== gridEl || typeof el.getBoundingClientRect !== 'function') continue;
                const rect = el.getBoundingClientRect();
                if (rect.width > 0 && rect.height > 0) {
                    firstRects.set(el, rect);
                }
            }
        }

        const nextNodes = [];
        for (let index = 0; index < items.length; index++) {
            const item = items[index];
            const renderKey = buildItemRenderKey(item);
            const deferImage = canObserve && index >= eagerCount;
            const reusable = existingItems.get(item._id);
            const reusableIcon = reusable?.querySelector(':scope > .launchpad-icon');
            const reusableIsDeferred = hasDeferredIcon(reusableIcon);

            let node;
            if (reusable && reusable.dataset.renderKey === renderKey && (!reusableIsDeferred || deferImage)) {
                existingItems.delete(item._id);
                clearTransientDragState(reusable);
                node = reusable;
            } else {
                node = this._createItemElement(item, deferImage);
                if (node) node.dataset.renderKey = renderKey;
            }
            if (node) nextNodes.push(node);
        }

        // Remove truly obsolete nodes first so untouched items stay strictly in place
        for (const stale of existingItems.values()) {
            stale.remove();
        }

        let cursor = gridEl.firstChild;
        for (const node of nextNodes) {
            if (node === cursor) {
                cursor = cursor.nextSibling;
            } else {
                gridEl.insertBefore(node, cursor);
            }
        }
        while (cursor) {
            const next = cursor.nextSibling;
            cursor.remove();
            cursor = next;
        }

        // FLIP reflow animation (uses WAAPI so it never fights Sortable or wiggle)
        if (canAnimateReflow) {
            const duration = this._config?.SORTABLE?.animationMs || 260;
            const easing = this._config?.SORTABLE?.easing || 'cubic-bezier(0.25, 1, 0.5, 1)';
            for (const node of nextNodes) {
                if (typeof node.animate !== 'function') continue;
                const first = firstRects.get(node);
                if (first) {
                    const last = node.getBoundingClientRect();
                    const dx = first.left - last.left;
                    const dy = first.top - last.top;
                    if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
                        node.animate(
                            [
                                { transform: `translate3d(${dx}px, ${dy}px, 0)` },
                                { transform: 'translate3d(0, 0, 0)' }
                            ],
                            { duration, easing }
                        );
                    }
                } else {
                    node.animate(
                        [
                            { opacity: 0.72, transform: 'scale(0.86)' },
                            { opacity: 1, transform: 'scale(1)' }
                        ],
                        { duration: Math.min(duration, 240), easing }
                    );
                }
            }
        }

        this._state.currentPage = 0;
        this._observeDeferredIcons(gridEl);
        this._initSortables();
    },

    _createItemElement(item, deferImage = false) {
        if (item.type === 'folder') return this._createFolderElement(item);
        return createLaunchpadItem(item, { classPrefix: 'launchpad', tagName: 'div', tabIndex: true, deferImage });
    },

    _rerenderPages() {
        if (this._state.isDestroyed || !this._state.isOpen) return;
        this._renderPages();
    },

    _isBackgroundSurface(target) {
        if (!target || typeof target.closest !== 'function') return false;
        if (target.closest('.launchpad-item, .launchpad-search-bar')) return false;

        return target === this._dom.overlay ||
            target === this._dom.container ||
            target.classList.contains('launchpad-pages-wrapper') ||
            target.classList.contains('launchpad-pages') ||
            target.classList.contains('launchpad-page') ||
            target.classList.contains('launchpad-search-results');
    }
};

export function installLaunchpadGridMethods(Launchpad) {
    Object.assign(Launchpad.prototype, launchpadGridMethods);
}
