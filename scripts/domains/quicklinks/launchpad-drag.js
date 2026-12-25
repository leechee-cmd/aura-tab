import { store } from './store.js';
import { t } from '../../platform/i18n.js';
import { toast } from '../../shared/toast.js';

const launchpadDragMethods = {
    // ─── Folder merge drag config ─────────────────────────────
    _SORT_SWAP_DELAY_MS: 120,             // Buffer when entering an icon column so merges aren't dodged
    _FOLDER_MERGE_INTENT_MS_ITEM: 90,     // Silent lock before showing tray on regular items
    _FOLDER_MERGE_HOVER_MS_ITEM: 360,     // Total dwell time to confirm creating a folder
    _FOLDER_MERGE_HOVER_MS_FOLDER: 220,   // Total dwell time to confirm adding into a folder
    _FOLDER_MERGE_ITEM_INSET_RATIO: 0.16, // Center 68% of icon box for regular items
    _FOLDER_MERGE_FOLDER_OUTSET_PX: 4,    // Slightly generous hit zone for existing folders

    async _initSortables() {
        if (this._state.isDestroyed || !this._state.isOpen) return;

        const isReady = await this._gridSortableManager.preload();
        if (!isReady || this._state.isDestroyed || !this._state.isOpen) return;

        const pages = Array.from(this._dom.pagesContainer?.querySelectorAll('.launchpad-page') || []);

        for (const pageEl of pages) {
            this._initSortableForPage(pageEl);
        }
    },

    _initSortableForPage(pageEl) {
        if (this._state.isDestroyed || !this._state.isOpen) return;
        if (!this._gridSortableManager.isReady) return;

        const config = this._createSortableConfig();
        this._gridSortableManager.createForPage(pageEl, config);
    },

    _createSortableConfig() {
        return {
            group: {
                name: 'launchpad',
                pull: true,
                put: (to, from) => to.el === from.el
            },
            animation: this._config.SORTABLE.animationMs,
            easing: this._config.SORTABLE.easing,
            draggable: '.launchpad-item',
            ghostClass: 'sortable-ghost',
            chosenClass: 'sortable-chosen',
            forceFallback: true,
            fallbackOnBody: true,
            supportPointer: true,
            fallbackClass: 'sortable-fallback',
            fallbackTolerance: this._config.SORTABLE.fallbackTolerance,
            touchStartThreshold: this._config.SORTABLE.touchStartThreshold,
            swapThreshold: this._config.SORTABLE.swapThreshold,
            invertSwap: false,
            preventOnFilter: true,
            emptyInsertThreshold: this._config.SORTABLE.emptyInsertThreshold,
            scroll: false,

            onChoose: (evt) => this._prepareFallbackDragStyles(evt),
            onStart: (evt) => this._handleDragStart(evt),
            onMove: (evt, originalEvent) => this._handleDragMove(evt, originalEvent),
            onEnd: (evt) => this._handleDragEnd(evt)
        };
    },

    _getGridPageOrder() {
        const pages = Array.from(this._dom.pagesContainer?.querySelectorAll('.launchpad-page') || [])
            .map(page => Array.from(page.children)
                .filter(item => item.classList.contains('launchpad-item'))
                .map(item => item.dataset.id)
                .filter(Boolean));
        while (pages.length > 1 && pages[pages.length - 1].length === 0) pages.pop();
        return pages;
    },

    _clearGridDragSnapshot() {
        this._gridDragSnapshot = null;
        this._gridDragPointerId = null;
        this._gridDraggedItem = null;
    },

    _enterArrangeMode() {
        if (this._state.isDestroyed || !this._state.isOpen || this._state.isArranging) return;
        this._state.isArranging = true;
        this._dom.overlay?.classList.add('arranging');
    },

    _cancelGridDrag({ render = true } = {}) {
        if (!this._dragState.isDragging) return false;

        this._cancelGridDragPending = true;
        this._cancelGridDragRender = render;
        this._stopAutoScroll();
        this._timers.cancelAnimationFrame('dragStart');

        const pointerId = this._gridDragPointerId;
        const cancelEvent = typeof PointerEvent === 'function'
            ? new PointerEvent('pointercancel', {
                bubbles: true,
                cancelable: true,
                pointerId: Number.isFinite(pointerId) ? pointerId : 1,
                pointerType: this._gridDragPointerType || 'mouse'
            })
            : new Event('pointercancel', { bubbles: true, cancelable: true });
        document.dispatchEvent(cancelEvent);
        if (this._cancelGridDragPending) this._finishCanceledGridDrag();
        return true;
    },

    _clearCanceledDragClickGuard() {
        if (this._cancelClickOnRelease) {
            window.removeEventListener('pointerup', this._cancelClickOnRelease, true);
            window.removeEventListener('pointercancel', this._cancelClickOnRelease, true);
            this._cancelClickOnRelease = null;
        }
        this._timers?.clearTimeout?.('canceledDragClickGuard');
        this._suppressCanceledDragClick = false;
    },

    _armCanceledDragClickGuard() {
        this._clearCanceledDragClickGuard();
        this._suppressCanceledDragClick = true;
        const onRelease = () => {
            if (this._cancelClickOnRelease === onRelease) {
                window.removeEventListener('pointerup', onRelease, true);
                window.removeEventListener('pointercancel', onRelease, true);
                this._cancelClickOnRelease = null;
            }
            this._timers.setTimeout('canceledDragClickGuard', () => {
                this._suppressCanceledDragClick = false;
            }, 80);
        };
        this._cancelClickOnRelease = onRelease;
        window.addEventListener('pointerup', onRelease, true);
        window.addEventListener('pointercancel', onRelease, true);
        this._timers.setTimeout('canceledDragClickGuard', () => {
            this._clearCanceledDragClickGuard();
        }, 400);
    },

    _bindDragCancelListeners() {
        this._unbindDragCancelListeners();
        const onBlur = () => {
            if (this._dragState.isDragging) this._cancelGridDrag();
        };
        const onVisibilityChange = () => {
            if (document.hidden && this._dragState.isDragging) this._cancelGridDrag();
        };
        this._dragBlurRemover = this._events.add(window, 'blur', onBlur);
        this._dragVisibilityRemover = this._events.add(document, 'visibilitychange', onVisibilityChange);
    },

    _unbindDragCancelListeners() {
        if (this._dragBlurRemover) {
            this._dragBlurRemover();
            this._dragBlurRemover = null;
        }
        if (this._dragVisibilityRemover) {
            this._dragVisibilityRemover();
            this._dragVisibilityRemover = null;
        }
    },

    _finishCanceledGridDrag() {
        const snapshot = this._gridDragSnapshot;
        const item = this._gridDraggedItem;
        const render = this._cancelGridDragRender !== false;
        this._cancelGridDragPending = false;
        this._cancelGridDragRender = true;
        this._dragState.reset();
        this._stopAutoScroll();
        this._unbindDragCancelListeners();
        this._currentDraggedId = null;
        this._resetSortSwapDelay();
        this._resetFolderMergeHover();
        this._restoreFallbackDragStyles({ item });
        this._clearDragClasses();
        this._cleanupLingeringFallback();
        document.body.classList.remove('launchpad-dragging', 'app-dragging');
        this._dom.container?.classList.remove('launchpad-dragging');
        this._exitArrangeMode();
        this._clearGridDragSnapshot();
        this._armCanceledDragClickGuard();

        if (snapshot && render && !this._state.isDestroyed && this._state.isOpen && !this._dragState.isDragging) {
            this._rerenderPages();
        }
    },

    _handleDragStart(evt) {
        if (this._state.isDestroyed) return;

        this._suppressPostDragClick = false;
        this._timers.clearTimeout('postDragClick');
        this._dragState.startDrag();
        this._gridDragSnapshot = this._getGridPageOrder();
        this._gridDragSourcePage = evt.from || evt.item?.closest('.launchpad-page') || null;
        this._gridDragPointerId = evt.originalEvent?.pointerId ?? null;
        this._gridDragPointerType = evt.originalEvent?.pointerType || 'mouse';
        this._gridDraggedItem = evt.item || null;
        this._pendingRerender = false;

        const pointerX = evt.originalEvent?.clientX;
        const pointerY = evt.originalEvent?.clientY;
        this._lastPointerPosition = Number.isFinite(pointerX) && Number.isFinite(pointerY)
            ? { x: pointerX, y: pointerY }
            : { x: NaN, y: NaN };

        // Track dragged item for folder merge detection
        this._currentDraggedId = evt.item?.dataset?.id || null;
        this._resetSortSwapDelay();
        this._resetFolderMergeHover();
        this._clearFolderMergeHover();

        this._prepareFallbackDragStyles(evt);

        this._timers.requestAnimationFrame('dragStart', () => {
            if (this._state.isDestroyed) return;

            document.body.classList.add('launchpad-dragging');
            document.body.classList.add('app-dragging');
            this._dom.container?.classList.add('launchpad-dragging');

            const pageEl = evt.item?.closest('.launchpad-page');
            pageEl?.classList.add('in-drag');

            if (evt.item) {
                evt.item.style.willChange = 'transform';
            }
        });

        this._startAutoScroll();
        this._bindDragCancelListeners();
    },

    _resetSortSwapDelay() {
        this._timers?.clearTimeout?.('sortSwapDelay');
        this._pendingSwapRelatedId = null;
        this._pendingSwapReady = false;
        this._pendingSwapStartedAt = 0;
    },

    _shouldAllowSortSwap(x, y, relatedEl) {
        if (!relatedEl || !this._currentDraggedId || !Number.isFinite(x) || !Number.isFinite(y)) {
            return true;
        }
        const draggedItem = store.getItem(this._currentDraggedId);
        if (!draggedItem || draggedItem.isSystemItem || draggedItem.type === 'folder') {
            return true;
        }

        const relatedId = relatedEl.dataset?.id;
        if (!relatedId || relatedId === this._currentDraggedId) return true;
        const targetItem = store.getItem(relatedId);
        if (!targetItem || targetItem.isSystemItem) return true;
        if (targetItem.type === 'folder' && targetItem.children.length >= store.CONFIG.MAX_FOLDER_CHILDREN) {
            return true;
        }

        const iconEl = relatedEl.querySelector?.('.launchpad-icon, .launchpad-folder-icon');
        const iconRect = iconEl?.getBoundingClientRect?.();
        if (!iconRect || iconRect.width <= 0 || iconRect.height <= 0) {
            return true;
        }

        // Only buffer swaps while aligned with the target icon from above/rim;
        // side gaps and title/below-icon positions swap immediately.
        const inIconApproach = (
            x >= iconRect.left - 2 &&
            x <= iconRect.right + 2 &&
            y <= iconRect.bottom + 2
        );
        if (!inIconApproach) {
            if (this._pendingSwapRelatedId === relatedId) this._resetSortSwapDelay();
            return true;
        }

        if (this._pendingSwapRelatedId === relatedId) {
            if (this._pendingSwapReady || (Date.now() - this._pendingSwapStartedAt >= this._SORT_SWAP_DELAY_MS)) {
                return true;
            }
            return false;
        }

        this._resetSortSwapDelay();
        this._pendingSwapRelatedId = relatedId;
        this._pendingSwapReady = false;
        this._pendingSwapStartedAt = Date.now();
        this._timers.setTimeout('sortSwapDelay', () => {
            if (this._state.isDestroyed || !this._dragState.isDragging) return;
            if (this._pendingSwapRelatedId !== relatedId) return;
            this._pendingSwapReady = true;
            if (this._suppressSortSwap || !this._gridDraggedItem?.isConnected || !relatedEl?.isConnected) return;
            const { x: lastX, y: lastY } = this._lastPointerPosition || {};
            if (!Number.isFinite(lastX) || !Number.isFinite(lastY)) return;
            // Re-poke Sortable once so holding still past the 120ms buffer still completes the swap
            const moveEvt = typeof PointerEvent === 'function'
                ? new PointerEvent('pointermove', {
                    bubbles: true,
                    cancelable: true,
                    clientX: lastX,
                    clientY: lastY,
                    pointerId: Number.isFinite(this._gridDragPointerId) ? this._gridDragPointerId : 1,
                    pointerType: this._gridDragPointerType || 'mouse'
                })
                : new MouseEvent('pointermove', { bubbles: true, cancelable: true, clientX: lastX, clientY: lastY });
            this._isDispatchingSyntheticMove = true;
            try {
                document.dispatchEvent(moveEvt);
            } finally {
                this._isDispatchingSyntheticMove = false;
            }
        }, this._SORT_SWAP_DELAY_MS);
        return false;
    },

    _handleDragMove(evt, originalEvent) {
        if (this._state.isDestroyed) return true;
        const clientX = originalEvent?.clientX ?? evt?.originalEvent?.clientX;
        const clientY = originalEvent?.clientY ?? evt?.originalEvent?.clientY;
        if (Number.isFinite(clientX) && Number.isFinite(clientY)) {
            this._lastPointerPosition = { x: clientX, y: clientY };
        }
        const { x, y } = this._lastPointerPosition;
        if (Number.isFinite(x) && Number.isFinite(y)) {
            this._detectFolderDropTarget(x, y);
        }
        if (this._suppressSortSwap) return false;
        if (evt?.related && !this._shouldAllowSortSwap(x, y, evt.related)) return false;
        return true;
    },

    _handleDragEnd(evt) {
        if (this._cancelGridDragPending) {
            this._finishCanceledGridDrag();
            return;
        }
        if (this._state.isDestroyed || !this._dragState.isDragging) return;

        this._timers.cancelAnimationFrame('dragStart');
        this._unbindDragCancelListeners();

        const gridOrderChanged = JSON.stringify(this._gridDragSnapshot) !== JSON.stringify(this._getGridPageOrder());
        this._clearGridDragSnapshot();
        this._dragState.endDrag();
        this._suppressPostDragClick = true;
        this._timers.setTimeout('postDragClick', () => {
            this._suppressPostDragClick = false;
        }, 180);

        this._stopAutoScroll();

        // Capture merge target before resetting tracking; keep confirmed tray visible until merge commits
        const mergeTarget = this._pendingFolderMerge;
        this._timers.clearTimeout('folderMergeIntent');
        this._timers.clearTimeout('folderMergeHover');
        this._resetSortSwapDelay();
        document.body.classList.remove('folder-merge-ready');
        this._pendingFolderMerge = null;
        this._currentDraggedId = null;
        this._folderMergeHoverTarget = null;
        this._folderMergeTargetEl = null;
        this._folderMergeTargetRect = null;
        this._folderMergeScrollTop = 0;
        this._folderMergeTargetIsFolder = false;
        this._folderMergePhase = 'idle';
        this._folderMergeHoverStartTime = 0;
        this._lastGapMoveAt = 0;
        this._suppressSortSwap = false;
        if (!mergeTarget) {
            this._clearFolderMergeHover();
        }

        // If a folder merge was confirmed, execute it instead of normal reorder
        if (mergeTarget) {
            const { draggedId, targetId } = mergeTarget;

            this._timers.requestAnimationFrame('dragEndPhase1', () => {
                if (this._state.isDestroyed || !this._state.isOpen) {
                    if (!this._dragState.isDragging) this._clearFolderMergeHover();
                    return;
                }

                store.mergeItemsIntoFolder(draggedId, targetId).then((result) => {
                    if (!this._dragState.isDragging) this._clearFolderMergeHover();
                    if (this._state.isDestroyed || !this._state.isOpen || this._dragState.isDragging) return;
                    if (result) {
                        this._enterArrangeMode();
                    } else {
                        toast(t('toastFolderMergeFailed'));
                        this._rerenderPages();
                    }

                    this._timers.requestAnimationFrame('dragEndPhase2', () => {
                        if (this._state.isDestroyed || !this._state.isOpen || this._dragState.isDragging) return;
                        document.body.classList.remove('launchpad-dragging');
                        document.body.classList.remove('app-dragging');
                        this._dom.container?.classList.remove('launchpad-dragging');
                        this._clearDragClasses();
                        this._cleanupLingeringFallback();
                    });
                }).catch((err) => {
                    console.warn('[Launchpad] Folder merge failed:', err);
                    if (!this._dragState.isDragging) this._clearFolderMergeHover();
                    if (this._state.isDestroyed || !this._state.isOpen || this._dragState.isDragging) return;
                    toast(t('toastFolderMergeFailed'));
                    this._rerenderPages();
                    document.body.classList.remove('launchpad-dragging');
                    document.body.classList.remove('app-dragging');
                    this._dom.container?.classList.remove('launchpad-dragging');
                    this._clearDragClasses();
                    this._cleanupLingeringFallback();
                });
            });

            this._restoreFallbackDragStyles(evt);
            return;
        }

        const cleanupDragVisuals = () => {
            if (this._dragState.isDragging) return;
            document.body.classList.remove('launchpad-dragging');
            document.body.classList.remove('app-dragging');
            this._dom.container?.classList.remove('launchpad-dragging');
            this._clearDragClasses();
            this._cleanupLingeringFallback();
        };

        // Normal drag-end: sync order from DOM
        this._timers.requestAnimationFrame('dragEndPhase1', () => {
            if (this._state.isDestroyed || !this._state.isOpen) {
                cleanupDragVisuals();
                return;
            }

            this._syncOrderFromDom({ silent: true }).then(() => {
                if (this._state.isDestroyed || !this._state.isOpen || this._dragState.isDragging) return;
                if (gridOrderChanged) this._enterArrangeMode();

                this._timers.requestAnimationFrame('dragEndPhase2', () => {
                    if (this._state.isDestroyed || !this._state.isOpen || this._dragState.isDragging) return;
                    cleanupDragVisuals();
                });
            }).catch((error) => {
                console.warn('[Launchpad] Failed to sync order from DOM:', error);
                cleanupDragVisuals();
            });
        });

        this._restoreFallbackDragStyles(evt);
    },

    _prepareFallbackDragStyles(evt) {
        const item = evt?.item;
        if (!item || !this._dom.container) return;
        if (this._dragStyleBackup?.item === item) return;

        const width = item.offsetWidth;
        const height = item.offsetHeight;

        this._dragStyleBackup = {
            item,
            width: item.style.width,
            height: item.style.height,
            transform: item.style.getPropertyValue('transform'),
            transformPriority: item.style.getPropertyPriority('transform'),
            transition: item.style.getPropertyValue('transition'),
            transitionPriority: item.style.getPropertyPriority('transition'),
            iconSize: item.style.getPropertyValue('--ql-icon-size'),
            fontSize: item.style.getPropertyValue('--ql-font-size')
        };

        item.style.width = `${width}px`;
        item.style.height = `${height}px`;
        item.style.setProperty('transform', 'none', 'important');
        item.style.setProperty('transition', 'none', 'important');

        const containerStyle = getComputedStyle(this._dom.container);
        const iconSize = containerStyle.getPropertyValue('--ql-icon-size').trim();
        if (iconSize) item.style.setProperty('--ql-icon-size', iconSize);

        // Freeze folder icon container dimensions to prevent grid collapse
        const folderIcon = item.querySelector('.launchpad-folder-icon');
        if (folderIcon) {
            const iconRect = folderIcon.getBoundingClientRect();
            this._dragStyleBackup.folderIconWidth = folderIcon.style.width;
            this._dragStyleBackup.folderIconHeight = folderIcon.style.height;
            folderIcon.style.width = `${iconRect.width}px`;
            folderIcon.style.height = `${iconRect.height}px`;
        }
    },

    _restoreFallbackDragStyles(evt) {
        const item = evt?.item;
        const backup = this._dragStyleBackup;
        if (!backup?.item) return;

        const targetItem = item || backup.item;

        targetItem.style.width = backup.width;
        targetItem.style.height = backup.height;

        if (backup.transform) {
            targetItem.style.setProperty('transform', backup.transform, backup.transformPriority || undefined);
        } else {
            targetItem.style.removeProperty('transform');
        }

        if (backup.transition) {
            targetItem.style.setProperty('transition', backup.transition, backup.transitionPriority || undefined);
        } else {
            targetItem.style.removeProperty('transition');
        }

        if (backup.iconSize) {
            targetItem.style.setProperty('--ql-icon-size', backup.iconSize);
        } else {
            targetItem.style.removeProperty('--ql-icon-size');
        }

        if (backup.fontSize) {
            targetItem.style.setProperty('--ql-font-size', backup.fontSize);
        } else {
            targetItem.style.removeProperty('--ql-font-size');
        }

        // Restore folder icon container dimensions
        const folderIcon = targetItem.querySelector('.launchpad-folder-icon');
        if (folderIcon) {
            folderIcon.style.width = backup.folderIconWidth || '';
            folderIcon.style.height = backup.folderIconHeight || '';
        }

        this._dragStyleBackup = null;
    },

    _clearDragClasses() {
        if (!this._dom.pagesContainer) return;

        for (const page of this._dom.pagesContainer.querySelectorAll('.launchpad-page.in-drag')) {
            page.classList.remove('in-drag');
        }

        for (const item of this._dom.pagesContainer.querySelectorAll('.launchpad-item')) {
            item.classList.remove('dragging');
            item.style.willChange = '';
        }
    },

    async _syncOrderFromDom({ silent = false } = {}) {
        if (!this._dom.pagesContainer || this._state.isDestroyed) return;

        const ids = Array.from(this._dom.pagesContainer.querySelectorAll('.launchpad-item'))
            .map((item) => item.dataset.id)
            .filter(Boolean);

        await store.reorderFromDom([ids], { silent });
    },

    _cleanupLingeringFallback() {
        const fallbacks = document.querySelectorAll('.launchpad-item.sortable-fallback');
        for (const el of fallbacks) {
            if (el.parentElement === document.body) {
                el.remove();
            }
        }
    },

    _startAutoScroll() {
        if (this._state.isDestroyed) return;
        this._stopAutoScroll();
        this._autoScrollRemover = this._events.add(window, 'pointermove', this._boundHandlers.pointerMove, { passive: true });
    },

    _stopAutoScroll() {
        if (this._autoScrollRemover) {
            this._autoScrollRemover();
            this._autoScrollRemover = null;
        }
        this._timers.cancelAnimationFrame('autoScroll');
        this._autoScrollVelocity = 0;
    },

    _tickAutoScroll() {
        const wrapper = this._dom.pagesWrapper;
        if (this._state.isDestroyed || !this._dragState.isDragging || !wrapper || !this._autoScrollVelocity) {
            this._autoScrollVelocity = 0;
            return;
        }
        const prev = wrapper.scrollTop;
        wrapper.scrollTop += this._autoScrollVelocity;
        if (wrapper.scrollTop !== prev) {
            const { x, y } = this._lastPointerPosition;
            if (Number.isFinite(x) && Number.isFinite(y)) {
                this._detectFolderDropTarget(x, y);
                if (!this._suppressSortSwap) {
                    this._tryInsertGhostInEmptyGap(x, y);
                }
            }
        }
        this._timers.requestAnimationFrame('autoScroll', () => this._tickAutoScroll());
    },

    _handlePointerMove(e) {
        if (this._isDispatchingSyntheticMove) return;
        if (this._state.isDestroyed || !this._dragState.isDragging) {
            this._stopAutoScroll();
            return;
        }

        const { clientX, clientY } = e;
        this._lastPointerPosition = { x: clientX, y: clientY };

        // Detect folder merge target
        this._detectFolderDropTarget(clientX, clientY);
        // CSS Grid cells are wider than the icon box, so SortableJS misses the empty gap between icons
        if (!this._suppressSortSwap) {
            this._tryInsertGhostInEmptyGap(clientX, clientY);
        }

        const wrapper = this._dom.pagesWrapper;
        const rect = wrapper?.getBoundingClientRect?.();
        const edge = 64;
        let velocity = 0;
        if (rect && rect.height > 0) {
            if (clientY < rect.top + edge) {
                const factor = Math.max(0.2, Math.min(1, (rect.top + edge - clientY) / edge));
                velocity = -Math.round(14 * factor);
            } else if (clientY > rect.bottom - edge) {
                const factor = Math.max(0.2, Math.min(1, (clientY - (rect.bottom - edge)) / edge));
                velocity = Math.round(14 * factor);
            }
        }

        if (velocity === 0) {
            this._autoScrollVelocity = 0;
            this._timers.cancelAnimationFrame('autoScroll');
            return;
        }

        const wasScrolling = this._autoScrollVelocity !== 0;
        this._autoScrollVelocity = velocity;
        if (!wasScrolling) {
            this._timers.requestAnimationFrame('autoScroll', () => this._tickAutoScroll());
        }
    },

    // ─── Folder merge hover detection ────────────────────────

    _tryInsertGhostInEmptyGap(x, y) {
        if (this._state.isDestroyed || !this._dragState.isDragging || !Number.isFinite(x) || !Number.isFinite(y)) {
            return false;
        }
        const now = Date.now();
        if (this._lastGapMoveAt && now - this._lastGapMoveAt < 140) return false;

        const pagesContainer = this._dom.pagesContainer;
        const activePage = pagesContainer?.querySelector('.launchpad-page.active')
            || pagesContainer?.querySelector('.launchpad-page');
        if (!activePage) return false;

        const ghost = pagesContainer.querySelector('.launchpad-item.sortable-ghost');
        if (!ghost || ghost.parentNode !== activePage) return false;

        // Only handle genuine empty gaps — if pointer is directly over a real item, let Sortable/merge own it
        const elements = document.elementsFromPoint(x, y);
        for (const el of elements) {
            if (el.closest?.('.sortable-fallback, .sortable-ghost')) continue;
            if (el.closest?.('.launchpad-item')) return false;
        }

        const pageRect = activePage.getBoundingClientRect?.();
        if (pageRect && pageRect.width > 0 && (x < pageRect.left || x > pageRect.right || y < pageRect.top || y > pageRect.bottom)) {
            return false;
        }

        const items = Array.from(activePage.children).filter(
            (el) => el.classList.contains('launchpad-item') && el !== ghost && !el.classList.contains('sortable-fallback')
        );
        if (items.length === 0) return false;

        // Group items sharing the pointer's visual row
        const rowTolerance = 18;
        const rowItems = items
            .map((el) => ({ el, rect: el.getBoundingClientRect() }))
            .filter(({ rect }) => rect.width > 0 && rect.height > 0 && y >= rect.top - rowTolerance && y <= rect.bottom + rowTolerance)
            .sort((a, b) => a.rect.left - b.rect.left);
        if (rowItems.length === 0) return false;

        let insertBeforeEl = null;
        for (const { el, rect } of rowItems) {
            const centerX = rect.left + rect.width / 2;
            if (x < centerX) {
                insertBeforeEl = el;
                break;
            }
        }
        if (!insertBeforeEl) {
            // Pointer is past the rightmost icon in this row: place right after it
            const lastInRow = rowItems[rowItems.length - 1].el;
            insertBeforeEl = lastInRow.nextElementSibling;
        }

        if (insertBeforeEl === ghost || insertBeforeEl === ghost.nextElementSibling) {
            return false;
        }

        const beforeRects = new Map();
        const animate = !window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
        if (animate) {
            for (const el of items) {
                if (typeof el.animate !== 'function') continue;
                beforeRects.set(el, el.getBoundingClientRect());
            }
        }

        activePage.insertBefore(ghost, insertBeforeEl || null);
        this._lastGapMoveAt = now;

        if (animate && beforeRects.size > 0) {
            const duration = this._config?.SORTABLE?.animationMs || 260;
            const easing = this._config?.SORTABLE?.easing || 'cubic-bezier(0.25, 1, 0.5, 1)';
            for (const [el, first] of beforeRects.entries()) {
                const last = el.getBoundingClientRect();
                const dx = first.left - last.left;
                const dy = first.top - last.top;
                if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
                    el.animate(
                        [
                            { transform: `translate3d(${dx}px, ${dy}px, 0)` },
                            { transform: 'translate3d(0, 0, 0)' }
                        ],
                        { duration, easing }
                    );
                }
            }
        }
        return true;
    },

    _measureUnscaledMergeRect(targetEl) {
        const iconEl = targetEl?.querySelector?.('.launchpad-icon, .launchpad-folder-icon');
        const iconRect = iconEl?.getBoundingClientRect?.();
        const rect = iconRect && iconRect.width > 0 && iconRect.height > 0
            ? iconRect
            : targetEl.getBoundingClientRect();
        return {
            left: rect.left,
            right: rect.right,
            top: rect.top,
            bottom: rect.bottom,
            width: rect.width,
            height: rect.height
        };
    },

    _isPointInMergeRect(x, y, rect, isTargetFolder) {
        if (!rect) return false;
        if (isTargetFolder) {
            const pad = this._FOLDER_MERGE_FOLDER_OUTSET_PX;
            return x >= rect.left - pad && x <= rect.right + pad && y >= rect.top - pad && y <= rect.bottom + pad;
        }
        const insetX = rect.width * this._FOLDER_MERGE_ITEM_INSET_RATIO;
        const insetY = rect.height * this._FOLDER_MERGE_ITEM_INSET_RATIO;
        return (
            x >= rect.left + insetX &&
            x <= rect.right - insetX &&
            y >= rect.top + insetY &&
            y <= rect.bottom - insetY
        );
    },

    /**
     * Detect whether the dragged item is hovering over a valid merge target.
     * Caches the unscaled icon rect on entry so CSS hover scaling never oscillates the hit zone.
     */
    _detectFolderDropTarget(x, y) {
        if (!this._currentDraggedId) {
            this._resetFolderMergeHover();
            return;
        }

        // System items and folders cannot be dragged into another folder
        const draggedItem = store.getItem(this._currentDraggedId);
        if (!draggedItem || draggedItem.isSystemItem || draggedItem.type === 'folder') {
            this._resetFolderMergeHover();
            return;
        }

        // Stay locked onto the active target using its frozen unscaled rect until the pointer exits
        // or the container scrolls. Rejected targets always re-hit-test so sorting them away clears the state.
        const currentScrollTop = this._dom.pagesWrapper?.scrollTop ?? 0;
        if (
            this._folderMergeHoverTarget &&
            this._folderMergePhase !== 'rejected' &&
            this._folderMergeTargetEl?.isConnected &&
            this._folderMergeTargetRect &&
            this._folderMergeScrollTop === currentScrollTop
        ) {
            if (this._isPointInMergeRect(x, y, this._folderMergeTargetRect, this._folderMergeTargetIsFolder)) {
                return;
            }
            this._resetFolderMergeHover();
        } else if (this._folderMergeHoverTarget) {
            this._resetFolderMergeHover();
        }

        // Find the target element beneath the pointer (skip fallback/ghost and their descendants)
        const elements = document.elementsFromPoint(x, y);
        let targetEl = null;
        for (const el of elements) {
            if (el.closest?.('.sortable-fallback, .sortable-ghost')) continue;
            const itemEl = el.closest('.launchpad-item');
            if (itemEl && itemEl.dataset.id && itemEl.dataset.id !== this._currentDraggedId) {
                targetEl = itemEl;
                break;
            }
        }

        if (!targetEl) {
            this._resetFolderMergeHover();
            return;
        }

        const targetId = targetEl.dataset.id;
        const targetItem = store.getItem(targetId);
        if (!targetItem || targetItem.isSystemItem) {
            this._resetFolderMergeHover();
            return;
        }

        const isTargetFolder = targetItem.type === 'folder';
        const rect = this._measureUnscaledMergeRect(targetEl);
        if (!this._isPointInMergeRect(x, y, rect, isTargetFolder)) {
            this._resetFolderMergeHover();
            return;
        }

        // Reject merge if target folder is at capacity (never freeze normal sorting)
        if (isTargetFolder && targetItem.children.length >= store.CONFIG.MAX_FOLDER_CHILDREN) {
            this._folderMergeHoverTarget = targetId;
            this._folderMergeTargetEl = targetEl;
            this._folderMergeTargetRect = rect;
            this._folderMergeScrollTop = currentScrollTop;
            this._folderMergeTargetIsFolder = true;
            this._folderMergePhase = 'rejected';
            this._suppressSortSwap = false;
            targetEl.classList.add('folder-merge-rejected');
            return;
        }

        const intentDelay = isTargetFolder ? 0 : this._FOLDER_MERGE_INTENT_MS_ITEM;
        const totalThreshold = isTargetFolder
            ? this._FOLDER_MERGE_HOVER_MS_FOLDER
            : this._FOLDER_MERGE_HOVER_MS_ITEM;
        const chargeMs = Math.max(0, totalThreshold - intentDelay);

        this._folderMergeHoverTarget = targetId;
        this._folderMergeTargetEl = targetEl;
        this._folderMergeTargetRect = rect;
        this._folderMergeScrollTop = currentScrollTop;
        this._folderMergeTargetIsFolder = isTargetFolder;
        this._folderMergeHoverStartTime = Date.now();
        this._suppressSortSwap = true;

        const enterCharging = () => {
            if (this._state.isDestroyed || !this._dragState.isDragging) return;
            if (this._folderMergeHoverTarget !== targetId) return;

            this._folderMergePhase = 'charging';
            targetEl.style.setProperty('--folder-merge-ms', `${chargeMs}ms`);
            targetEl.classList.add('folder-merge-hover');
            this._timers.setTimeout('folderMergeHover', () => {
                if (this._state.isDestroyed || !this._dragState.isDragging) return;
                if (this._folderMergeHoverTarget !== targetId || this._pendingFolderMerge) return;
                this._folderMergePhase = 'confirmed';
                this._pendingFolderMerge = {
                    draggedId: this._currentDraggedId,
                    targetId
                };
                targetEl.classList.add('folder-merge-confirmed');
                document.body.classList.add('folder-merge-ready');
            }, chargeMs);
        };

        if (intentDelay > 0) {
            this._folderMergePhase = 'intent';
            this._timers.setTimeout('folderMergeIntent', enterCharging, intentDelay);
        } else {
            enterCharging();
        }
    },

    /**
     * Reset folder merge hover state and cancel any un-dropped pending merge
     */
    _resetFolderMergeHover() {
        this._timers.clearTimeout('folderMergeIntent');
        this._timers.clearTimeout('folderMergeHover');
        this._pendingFolderMerge = null;
        this._folderMergeHoverTarget = null;
        this._folderMergeTargetEl = null;
        this._folderMergeTargetRect = null;
        this._folderMergeScrollTop = 0;
        this._folderMergeTargetIsFolder = false;
        this._folderMergePhase = 'idle';
        this._folderMergeHoverStartTime = 0;
        this._lastGapMoveAt = 0;
        this._suppressSortSwap = false;
        this._clearFolderMergeHover();
    },

    /**
     * Remove all folder-merge visual classes from DOM
     */
    _clearFolderMergeHover() {
        this._timers.clearTimeout('folderMergeIntent');
        this._timers.clearTimeout('folderMergeHover');
        document.body.classList.remove('folder-merge-ready');
        const hovers = document.querySelectorAll('.folder-merge-hover, .folder-merge-confirmed, .folder-merge-rejected');
        for (const el of hovers) {
            el.classList.remove('folder-merge-hover', 'folder-merge-confirmed', 'folder-merge-rejected');
            el.style.removeProperty('--folder-merge-ms');
        }
    }
};

export function installLaunchpadDragMethods(Launchpad) {
    Object.assign(Launchpad.prototype, launchpadDragMethods);
}
