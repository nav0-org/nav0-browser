import { Tab } from './tab';

// What the drag needs from the strip it works in.
export interface TabDragHost {
  appWindowId: string;
  // Tabs can leave this window (not a private one's): dragged out of the
  // strip, a tab moves to another window or into a new one.
  canDetach: boolean;
  strip: HTMLElement;
  container: HTMLElement;
  scrollLeftButton: HTMLElement;
  getTabs(): Tab[];
  // The strip's new order after a drop within it.
  commitOrder(order: string[]): void;
}

interface PendingDrag {
  pointerId: number;
  tabId: string;
  element: HTMLElement;
  startX: number;
  startY: number;
  // Where the pointer holds the tab, from its top-left corner.
  grabX: number;
  grabY: number;
}

interface ActiveDrag extends PendingDrag {
  isPinned: boolean;
  // Out of the strip: a drop moves the tab out of the window.
  detached: boolean;
  originalOrder: string[];
  lastX: number;
  lastY: number;
  moveFrame: number | null;
  scrollFrame: number | null;
}

// How far the pointer moves before a press on a tab becomes a drag.
const DRAG_START_DISTANCE = 5;
// How far past the strip (above or below it, or off the window's sides) the
// pointer goes before the tab comes out of it.
const DETACH_DISTANCE = 24;
// The strip scrolls while the pointer is this close to its ends, up to
// AUTO_SCROLL_MAX_STEP px a frame.
const AUTO_SCROLL_EDGE = 32;
const AUTO_SCROLL_MAX_STEP = 12;

// Dragging tabs with the mouse: along the strip to reorder them (within their
// pinned or unpinned group, the others sliding out of the way), out of it to
// move one to another window or into a new one (TabDragManager in main does
// that part). Esc puts the tab back. Also marks where another window's tab
// would drop when it's dragged over this strip.
export class TabDragController {
  private pending: PendingDrag | null = null;
  private drag: ActiveDrag | null = null;
  // The click that ends a drag isn't a click on the tab. Cleared by the next
  // press, so it can't outlive the drag.
  private suppressClick = false;
  // The tab marked as the drop point of another window's dragged tab.
  private dropMarker: HTMLElement | null = null;
  private readonly reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  constructor(private readonly host: TabDragHost) {
    host.container.addEventListener('pointerdown', this.onPointerDown);
    host.container.addEventListener('click', this.onClickCapture, true);
    document.addEventListener('keydown', this.onKeyDown, true);
  }

  isDragging(tabId?: string): boolean {
    return !!this.drag && (tabId === undefined || this.drag.tabId === tabId);
  }

  // Puts the dragged tab back where it was: the strip changed under the drag
  // (a tab opened, closed or moved).
  cancel(): void {
    this.pending = null;
    if (this.drag) this.finish(false);
    else this.stopListening();
  }

  // Another window's tab is dragged over this strip, x px from the window's
  // left edge: marks where it would drop, and tells main.
  showDropTarget(x: number, isPinned: boolean): void {
    if (this.drag) return;
    const tabs = this.tabElements();
    if (tabs.length === 0) return;
    const pinnedCount = tabs.filter((t) => t.classList.contains('pinned')).length;
    const [min, max] = isPinned ? [0, pinnedCount] : [pinnedCount, tabs.length];
    let index = max;
    for (let i = min; i < max; i++) {
      const rect = tabs[i].getBoundingClientRect();
      if (x < rect.left + rect.width / 2) {
        index = i;
        break;
      }
    }
    const marker = index < tabs.length ? tabs[index] : tabs[tabs.length - 1];
    const markerClass = index < tabs.length ? 'tab-drop-before' : 'tab-drop-after';
    if (marker !== this.dropMarker || !marker.classList.contains(markerClass)) {
      this.clearDropTarget();
      marker.classList.add(markerClass);
      this.dropMarker = marker;
    }
    window.BrowserAPI.reportTabDropIndex(this.host.appWindowId, index);
  }

  clearDropTarget(): void {
    this.dropMarker?.classList.remove('tab-drop-before', 'tab-drop-after');
    this.dropMarker = null;
  }

  private onPointerDown = (e: PointerEvent): void => {
    this.suppressClick = false;
    if (e.button !== 0 || e.pointerType === 'touch' || this.drag || this.pending) return;
    // Control-click is the context menu on macOS.
    if (e.ctrlKey && window.BrowserAPI.platform === 'darwin') return;
    const target = e.target as HTMLElement;
    if (target.closest('.tab-close')) return;
    const element = target.closest('.tab') as HTMLElement | null;
    const tabId = element?.dataset.tabId;
    if (!element || !tabId || element.parentElement !== this.host.container) return;
    const rect = element.getBoundingClientRect();
    this.pending = {
      pointerId: e.pointerId,
      tabId,
      element,
      startX: e.clientX,
      startY: e.clientY,
      grabX: e.clientX - rect.left,
      grabY: e.clientY - rect.top,
    };
    // On the window: until the drag starts the pointer isn't captured, and
    // can leave the strip.
    window.addEventListener('pointermove', this.onPointerMove, true);
    window.addEventListener('pointerup', this.onPointerUp, true);
    window.addEventListener('pointercancel', this.onPointerCancel, true);
  };

  private onPointerMove = (e: PointerEvent): void => {
    const pending = this.pending;
    if (pending && e.pointerId === pending.pointerId) {
      if (!(e.buttons & 1)) {
        this.cancel();
        return;
      }
      const distance = Math.hypot(e.clientX - pending.startX, e.clientY - pending.startY);
      if (distance < DRAG_START_DISTANCE) return;
      this.pending = null;
      if (!this.begin(pending, e)) return;
    }
    const drag = this.drag;
    if (!drag || e.pointerId !== drag.pointerId) return;
    drag.lastX = e.clientX;
    drag.lastY = e.clientY;
    this.update();
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (this.pending && e.pointerId === this.pending.pointerId) {
      // A click: the tab's own handler takes it.
      this.pending = null;
      this.stopListening();
      return;
    }
    const drag = this.drag;
    if (!drag || e.pointerId !== drag.pointerId) return;
    drag.lastX = e.clientX;
    drag.lastY = e.clientY;
    this.update();
    this.finish(true);
  };

  private onPointerCancel = (e: PointerEvent): void => {
    const pointerId = this.drag?.pointerId ?? this.pending?.pointerId;
    if (pointerId === e.pointerId) this.cancel();
  };

  // The capture went without a pointerup: the window lost the mouse.
  private onLostCapture = (e: PointerEvent): void => {
    if (this.drag && e.pointerId === this.drag.pointerId) this.finish(false);
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape' || !this.drag) return;
    e.preventDefault();
    e.stopPropagation();
    this.finish(false);
  };

  private onClickCapture = (e: MouseEvent): void => {
    if (!this.suppressClick) return;
    this.suppressClick = false;
    e.stopPropagation();
    e.preventDefault();
  };

  private begin(pending: PendingDrag, e: PointerEvent): boolean {
    const tab = this.host.getTabs().find((t) => t.id === pending.tabId);
    if (!tab || pending.element.parentElement !== this.host.container) {
      this.stopListening();
      return false;
    }
    // Captured by the container: the tab itself moves in the DOM as it trades
    // places, and an element taken out of the document loses the capture.
    const container = this.host.container;
    try {
      container.setPointerCapture(pending.pointerId);
    } catch {
      // The pointer is already up.
      this.stopListening();
      return false;
    }
    container.addEventListener('lostpointercapture', this.onLostCapture);
    this.drag = {
      ...pending,
      isPinned: tab.isPinned,
      detached: false,
      originalOrder: this.currentOrder(),
      lastX: e.clientX,
      lastY: e.clientY,
      moveFrame: null,
      scrollFrame: null,
    };
    this.clearDropTarget();
    this.host.container.classList.add('tabs-dragging');
    pending.element.classList.add('tab-dragging');

    if (this.host.canDetach) {
      const rect = pending.element.getBoundingClientRect();
      window.BrowserAPI.tabDragStart(this.host.appWindowId, pending.tabId, {
        width: rect.width,
        height: rect.height,
        grabX: pending.grabX,
        grabY: pending.grabY,
        // As a new window's only tab, the tab sits in the strip's first slot.
        windowGrabX: this.firstSlotLeft() + pending.grabX,
        windowGrabY: rect.top + pending.grabY,
      });
    }
    return true;
  }

  private update(): void {
    const drag = this.drag;
    if (!drag) return;
    const detached = this.host.canDetach && this.isOutsideStrip(drag.lastX, drag.lastY);
    if (detached !== drag.detached) {
      drag.detached = detached;
      drag.element.classList.toggle('tab-drag-detached', detached);
      if (detached) {
        // Out of the strip, the tab waits in its old place.
        this.stopAutoScroll();
        this.restoreOrder(drag.originalOrder);
        this.setDragOffset(drag.element, 0);
      }
      this.scheduleMainUpdate();
    }
    if (drag.detached) {
      this.scheduleMainUpdate();
      return;
    }
    this.followPointer();
    this.autoScroll();
  }

  private isOutsideStrip(x: number, y: number): boolean {
    const strip = this.host.strip.getBoundingClientRect();
    return (
      y < strip.top - DETACH_DISTANCE ||
      y > strip.bottom + DETACH_DISTANCE ||
      x < -DETACH_DISTANCE ||
      x > window.innerWidth + DETACH_DISTANCE
    );
  }

  // The dragged tab follows the pointer along its group, trading places with
  // a neighbour once it's past that neighbour's middle.
  private followPointer(): void {
    const drag = this.drag;
    if (!drag) return;
    const element = drag.element;
    const group = this.tabElements().filter(
      (t) => t.classList.contains('pinned') === drag.isPinned
    );
    const others = group.filter((t) => t !== element);
    const width = element.offsetWidth;
    const desiredLeft = drag.lastX - drag.grabX;
    const middle = desiredLeft + width / 2;

    const before = others.find((t) => this.slotLeft(t) + t.offsetWidth / 2 > middle) ?? null;
    if (before) {
      if (element.nextElementSibling !== before) {
        this.slideOthers(() => this.host.container.insertBefore(element, before));
      }
    } else if (others.length > 0) {
      const last = others[others.length - 1];
      if (last.nextElementSibling !== element) {
        this.slideOthers(() => this.host.container.insertBefore(element, last.nextElementSibling));
      }
    }

    // Kept within its group's span: it can't leave it, and the strip mustn't
    // grow under it.
    const groupStart = Math.min(...group.map((t) => this.slotLeft(t)));
    const groupEnd = Math.max(...group.map((t) => this.slotLeft(t) + t.offsetWidth));
    const left = Math.min(Math.max(desiredLeft, groupStart), groupEnd - width);
    this.setDragOffset(element, left - this.slotLeft(element));
  }

  // Moves the dragged tab in the DOM, and lets the tabs it passed slide to
  // their new places from where they were drawn.
  private slideOthers(move: () => void): void {
    const drag = this.drag;
    if (!drag) return;
    const others = this.tabElements().filter((t) => t !== drag.element);
    const drawnAt = new Map(others.map((t) => [t, t.getBoundingClientRect().left]));
    move();
    if (this.reducedMotion.matches) return;
    const shifted: HTMLElement[] = [];
    for (const tab of others) {
      const shift = (drawnAt.get(tab) ?? 0) - this.slotLeft(tab);
      if (Math.abs(shift) < 0.5) continue;
      tab.style.setProperty('--tab-shift', `${shift}px`);
      tab.classList.add('tab-shift');
      shifted.push(tab);
    }
    if (shifted.length === 0) return;
    // Lay them out where they were, then let them go.
    void this.host.container.offsetWidth;
    shifted.forEach((tab) => tab.classList.remove('tab-shift'));
  }

  // Scrolls an overflowing strip while the pointer is near either end.
  private autoScroll(): void {
    const drag = this.drag;
    if (!drag || drag.scrollFrame !== null || this.autoScrollStep() === 0) return;
    const tick = () => {
      drag.scrollFrame = null;
      if (this.drag !== drag || drag.detached) return;
      const step = this.autoScrollStep();
      if (step === 0) return;
      const container = this.host.container;
      const before = container.scrollLeft;
      container.scrollBy({ left: step, behavior: 'instant' });
      if (container.scrollLeft !== before) this.followPointer();
      drag.scrollFrame = window.requestAnimationFrame(tick);
    };
    drag.scrollFrame = window.requestAnimationFrame(tick);
  }

  private autoScrollStep(): number {
    const drag = this.drag;
    const container = this.host.container;
    if (!drag || container.scrollWidth <= container.clientWidth) return 0;
    const rect = container.getBoundingClientRect();
    const speed = (depth: number) =>
      Math.ceil(AUTO_SCROLL_MAX_STEP * Math.min(depth / AUTO_SCROLL_EDGE, 1));
    if (drag.lastX < rect.left + AUTO_SCROLL_EDGE) {
      return -speed(rect.left + AUTO_SCROLL_EDGE - drag.lastX);
    }
    if (drag.lastX > rect.right - AUTO_SCROLL_EDGE) {
      return speed(drag.lastX - (rect.right - AUTO_SCROLL_EDGE));
    }
    return 0;
  }

  private stopAutoScroll(): void {
    if (this.drag?.scrollFrame != null) {
      window.cancelAnimationFrame(this.drag.scrollFrame);
      this.drag.scrollFrame = null;
    }
  }

  // Main follows the pointer once a frame while the tab is out of the strip,
  // and hears when it comes back.
  private scheduleMainUpdate(): void {
    const drag = this.drag;
    if (!drag || !this.host.canDetach || drag.moveFrame !== null) return;
    drag.moveFrame = window.requestAnimationFrame(() => {
      drag.moveFrame = null;
      if (this.drag !== drag) return;
      window.BrowserAPI.tabDragMove(this.host.appWindowId, drag.tabId, drag.detached);
    });
  }

  // Ends the drag: a drop in the strip keeps the new order; a drop out of it
  // is main's to carry out; a cancelled drag puts the tab back.
  private finish(drop: boolean): void {
    const drag = this.drag;
    if (!drag) return;
    this.drag = null;
    this.stopListening();
    if (drag.moveFrame !== null) window.cancelAnimationFrame(drag.moveFrame);
    if (drag.scrollFrame !== null) window.cancelAnimationFrame(drag.scrollFrame);
    const container = this.host.container;
    container.removeEventListener('lostpointercapture', this.onLostCapture);
    try {
      if (container.hasPointerCapture(drag.pointerId)) {
        container.releasePointerCapture(drag.pointerId);
      }
    } catch {
      // Already released.
    }
    this.suppressClick = true;
    // Where the user last saw it, before the order changes under it.
    const drawnAt = drag.element.getBoundingClientRect().left;

    if (drop && !drag.detached) {
      const order = this.currentOrder();
      if (order.join() !== drag.originalOrder.join()) this.host.commitOrder(order);
    } else {
      this.restoreOrder(drag.originalOrder);
    }

    // The tab settles into its place from where it was drawn.
    drag.element.classList.remove('tab-dragging', 'tab-drag-detached');
    drag.element.style.removeProperty('--tab-drag-offset');
    this.host.container.classList.remove('tabs-dragging');
    const shift = drawnAt - this.slotLeft(drag.element);
    if (!this.reducedMotion.matches && Math.abs(shift) >= 0.5) {
      drag.element.style.setProperty('--tab-shift', `${shift}px`);
      drag.element.classList.add('tab-shift');
      void drag.element.offsetWidth;
      drag.element.classList.remove('tab-shift');
    }

    if (this.host.canDetach) {
      window.BrowserAPI.tabDragEnd(this.host.appWindowId, drag.tabId, drop && drag.detached);
    }
  }

  private stopListening(): void {
    window.removeEventListener('pointermove', this.onPointerMove, true);
    window.removeEventListener('pointerup', this.onPointerUp, true);
    window.removeEventListener('pointercancel', this.onPointerCancel, true);
  }

  private tabElements(): HTMLElement[] {
    return Array.from(this.host.container.children).filter((el): el is HTMLElement =>
      el.classList.contains('tab')
    );
  }

  private currentOrder(): string[] {
    return this.tabElements()
      .map((el) => el.dataset.tabId)
      .filter((id): id is string => !!id);
  }

  // Back to order; tabs that weren't in it keep their place after those that were.
  private restoreOrder(order: string[]): void {
    const container = this.host.container;
    const byId = new Map(this.tabElements().map((el) => [el.dataset.tabId, el]));
    const ordered = order.map((id) => byId.get(id)).filter((el): el is HTMLElement => !!el);
    const rest = this.tabElements().filter((el) => !ordered.includes(el));
    const wanted = [...ordered, ...rest];
    if (wanted.every((el, i) => container.children[i] === el)) return;
    wanted.forEach((el) => container.appendChild(el));
  }

  // A tab's place in the strip, in the window's coordinates, without any
  // transform it's drawn with (the container is the tabs' offsetParent).
  private slotLeft(tab: HTMLElement): number {
    const container = this.host.container;
    return (
      container.getBoundingClientRect().left +
      container.clientLeft +
      tab.offsetLeft -
      container.scrollLeft
    );
  }

  // The left edge of the strip's first tab when no scroll arrow shows (a new
  // window's strip, holding one tab).
  private firstSlotLeft(): number {
    const container = this.host.container;
    const arrow = this.host.scrollLeftButton;
    const arrowWidth = arrow.classList.contains('visible') ? arrow.offsetWidth : 0;
    const padding = parseFloat(window.getComputedStyle(container).paddingLeft) || 0;
    return container.getBoundingClientRect().left - arrowWidth + padding;
  }

  private setDragOffset(tab: HTMLElement, offset: number): void {
    tab.style.setProperty('--tab-drag-offset', `${offset}px`);
  }
}
