// A tab dragged out of its strip (TabDragManager in main, tab-drag.ts in the
// strip).

// The tab as its strip measured it when the drag began.
export interface TabDragInfo {
  // The tab's size in the strip.
  width: number;
  height: number;
  // Where the pointer holds the tab, from its top-left corner.
  grabX: number;
  grabY: number;
  // Where the pointer would hold the tab as a new window's first tab, from
  // the window's top-left corner: a window opened by a drop puts its tab
  // under the pointer.
  windowGrabX: number;
  windowGrabY: number;
  // Dragged with the system's own drag session (macOS): it carries on across
  // Spaces and full-screen windows, and the strips it passes over take the
  // drop themselves. Otherwise the strip follows the pointer and main finds
  // where it was dropped.
  native?: boolean;
}

// How a drag ended, as the strip it started in tells main.
// - 'cancel': nothing for main to do (put back, or dropped in its own strip).
// - 'drop': dropped out of its strip, followed by the pointer: main finds the
//   window it was dropped on, or opens a new one.
// - 'claimed' (native drag): something took the drop; another window's strip
//   says so itself (TAB_DRAG_DROP), maybe just after this.
// - 'unclaimed' (native drag): nothing took it: a new window, unless it was
//   let go over its own strip.
export type TabDragOutcome = 'cancel' | 'drop' | 'claimed' | 'unclaimed';

// The format a natively dragged tab carries. Its value says nothing about the
// tab (pages under the pointer can read it): main keeps the drag.
export const TAB_DRAG_MIME_TYPE = 'application/x-nav0-tab';
