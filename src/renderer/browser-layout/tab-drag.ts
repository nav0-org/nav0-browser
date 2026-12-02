import { Tab } from './tab';
import { TAB_DRAG_MIME_TYPE, TabDragOutcome } from '../../types/tab-drag-types';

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

// A tab dragged with the system's drag session (macOS).
interface NativeDrag {
  tabId: string;
  element: HTMLElement;
  isPinned: boolean;
  // Dropped in its own strip, at this index among the other tabs.
  dropIndex: number | null;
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
//
// On macOS (normal windows) a tab is dragged with the system's drag session
// instead, so the drag survives a swipe to another Space or full-screen
// window: the system draws the tab under the pointer, the tab waits dimmed in
// its place, and every normal window's strip (its own too) marks where it
// would drop and takes the drop itself.
export class TabDragController {
  private pending: PendingDrag | null = null;
  private drag: ActiveDrag | null = null;
  private readonly native: boolean;
  private nativeDrag: NativeDrag | null = null;
  // A native drag from another window is under way (main says so), and
  // whether its tab is pinned.
  private incoming: { isPinned: boolean } | null = null;
  // The press that may start a native drag was on a close button.
  private pressedClose = false;
  // The click that ends a drag isn't a click on the tab. Cleared by the next
  // press, so it can't outlive the drag.
  private suppressClick = false;
  // The tab marked as the drop point of another window's dragged tab.
  private dropMarker: HTMLElement | null = null;
  private readonly reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  constructor(private readonly host: TabDragHost) {
    this.native = host.canDetach && window.BrowserAPI.platform === 'darwin';
    host.container.addEventListener('pointerdown', this.onPointerDown);
    host.container.addEventListener('click', this.onClickCapture, true);
    document.addEventListener('keydown', this.onKeyDown, true);
    if (this.native) {
      host.container.addEventListener('dragstart', this.onDragStart);
      host.strip.addEventListener('dragenter', this.onDragOver);
      host.strip.addEventListener('dragover', this.onDragOver);
      host.strip.addEventListener('dragleave', this.onDragLeave);
      host.strip.addEventListener('drop', this.onDrop);
      this.tabElements().forEach((el) => this.prepareTab(el));
    }
  }

  // A tab element joining the strip: draggable by the system on macOS.
  prepareTab(element: HTMLElement): void {
    if (this.native) element.draggable = true;
  }

  isDragging(tabId?: string): boolean {
    return !!this.drag && (tabId === undefined || this.drag.tabId === tabId);
  }

  // Puts the dragged tab back where it was: the strip changed under the drag
  // (a tab opened, closed or moved). A native drag carries on (the system
  // runs it): only its marker goes, to be placed again on the next move.
  cancel(): void {
    this.pending = null;
    if (this.drag) this.finish(false);
    else this.stopListening();
    if (this.nativeDrag) this.clearDropTarget();
  }

  // Another window's tab is dragged over this strip, x px from the window's
  // left edge: marks where it would drop, and tells main.
  showDropTarget(x: number, isPinned: boolean): void {
    if (this.drag) return;
    const index = this.markDropPoint(x, isPinned);
    if (index !== null) window.BrowserAPI.reportTabDropIndex(this.host.appWindowId, index);
  }

  // A native drag has started in some window, or ended (main says so): while
  // it's under way this strip takes it, and none of it moves the window (a
  // window-drag area might not get the drag's events).
  setIncomingDrag(active: boolean, isPinned: boolean): void {
    this.incoming = active ? { isPinned } : null;
    document.body.classList.toggle('tab-drag-incoming', active);
    if (!active) this.clearDropTarget();
  }

  // Marks where a tab dragged to x would drop, among the strip's tabs (all
  // but except, the tab dragged in its own strip), and returns that index:
  // within the pinned tabs for a pinned tab, after them for any other.
  private markDropPoint(x: number, isPinned: boolean, except?: HTMLElement): number | null {
    const tabs = this.tabElements().filter((t) => t !== except);
    if (tabs.length === 0) {
      this.clearDropTarget();
      return null;
    }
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
    return index;
  }

  clearDropTarget(): void {
    this.dropMarker?.classList.remove('tab-drop-before', 'tab-drop-after');
    this.dropMarker = null;
  }

  private onPointerDown = (e: PointerEvent): void => {
    this.suppressClick = false;
    if (this.native) {
      // The system starts the drag (dragstart); a press on × never does.
      this.pressedClose = !!(e.target as HTMLElement).closest('.tab-close');
      return;
    }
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
    if (this.drag) this.slideTabs(move, this.drag.element);
  }

  // Moves tabs in the DOM, and lets every tab but except slide to its new
  // place from where it was drawn.
  private slideTabs(move: () => void, except: HTMLElement | null): void {
    const others = this.tabElements().filter((t) => t !== except);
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
      const outcome: TabDragOutcome = drop && drag.detached ? 'drop' : 'cancel';
      window.BrowserAPI.tabDragEnd(this.host.appWindowId, drag.tabId, outcome);
    }
  }

  // --- Native drag (macOS) ---

  private onDragStart = (e: DragEvent): void => {
    const element = (e.target as HTMLElement).closest?.('.tab') as HTMLElement | null;
    const tabId = element?.dataset.tabId;
    const tab = tabId ? this.host.getTabs().find((t) => t.id === tabId) : undefined;
    if (
      !element ||
      !tab ||
      !e.dataTransfer ||
      this.pressedClose ||
      element.parentElement !== this.host.container
    ) {
      e.preventDefault();
      return;
    }
    const rect = element.getBoundingClientRect();
    const grabX = Math.min(Math.max(e.clientX - rect.left, 0), rect.width);
    const grabY = Math.min(Math.max(e.clientY - rect.top, 0), rect.height);
    e.dataTransfer.effectAllowed = 'move';
    // Nothing about the tab: pages the drag passes over can read it.
    e.dataTransfer.setData(TAB_DRAG_MIME_TYPE, 'tab');
    e.dataTransfer.setDragImage(element, grabX, grabY);
    this.nativeDrag = { tabId: tab.id, element, isPinned: tab.isPinned, dropIndex: null };
    element.addEventListener('dragend', this.onDragEnd, { once: true });
    // Dimmed in its place once the system has taken its picture.
    window.requestAnimationFrame(() => {
      if (this.nativeDrag?.element === element) element.classList.add('tab-drag-detached');
    });
    window.BrowserAPI.tabDragStart(this.host.appWindowId, tab.id, {
      width: rect.width,
      height: rect.height,
      grabX,
      grabY,
      windowGrabX: this.firstSlotLeft() + grabX,
      windowGrabY: rect.top + grabY,
      native: true,
    });
  };

  // Whether this strip takes the drag, and if so whether its tab is pinned:
  // this window's own tab, or another window's while main says one is
  // dragged.
  private draggedTabPinned(e: DragEvent): boolean | null {
    if (!e.dataTransfer || !Array.from(e.dataTransfer.types).includes(TAB_DRAG_MIME_TYPE)) {
      return null;
    }
    if (this.nativeDrag) return this.nativeDrag.isPinned;
    return this.incoming ? this.incoming.isPinned : null;
  }

  private onDragOver = (e: DragEvent): void => {
    const isPinned = this.draggedTabPinned(e);
    if (isPinned === null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    this.markDropPoint(e.clientX, isPinned, this.nativeDrag?.element);
  };

  // Out of the strip (not just onto another of its elements): no marker.
  private onDragLeave = (e: DragEvent): void => {
    const to = e.relatedTarget as Node | null;
    if (to && this.host.strip.contains(to)) return;
    this.clearDropTarget();
  };

  private onDrop = (e: DragEvent): void => {
    const isPinned = this.draggedTabPinned(e);
    if (isPinned === null) return;
    e.preventDefault();
    const own = this.nativeDrag;
    const index = this.markDropPoint(e.clientX, isPinned, own?.element);
    this.clearDropTarget();
    if (own) {
      // Moved when the drag ends, just after.
      own.dropIndex = index;
      return;
    }
    if (index !== null) window.BrowserAPI.tabDragDrop(this.host.appWindowId, index);
  };

  private onDragEnd = (e: DragEvent): void => {
    const drag = this.nativeDrag;
    if (!drag || e.currentTarget !== drag.element) return;
    this.nativeDrag = null;
    this.clearDropTarget();
    drag.element.classList.remove('tab-drag-detached');
    let outcome: TabDragOutcome;
    if (drag.dropIndex !== null) {
      this.moveWithin(drag.element, drag.dropIndex);
      outcome = 'cancel';
    } else {
      // macOS reports Esc and a drop where nothing takes a tab alike: main
      // puts the tab back if the pointer is over its strip.
      const claimed = !!e.dataTransfer && e.dataTransfer.dropEffect !== 'none';
      outcome = claimed ? 'claimed' : 'unclaimed';
    }
    window.BrowserAPI.tabDragEnd(this.host.appWindowId, drag.tabId, outcome);
  };

  // A tab dropped in its own strip: to index among the others, the tabs
  // sliding to their new places.
  private moveWithin(element: HTMLElement, index: number): void {
    if (element.parentElement !== this.host.container) return;
    const others = this.tabElements().filter((t) => t !== element);
    if (others.length === 0) return;
    const reference = index < others.length ? others[index] : others[others.length - 1];
    const before = index < others.length ? reference : reference.nextElementSibling;
    if (before === element || element.nextElementSibling === before) return;
    this.slideTabs(() => this.host.container.insertBefore(element, before), null);
    this.host.commitOrder(this.currentOrder());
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
