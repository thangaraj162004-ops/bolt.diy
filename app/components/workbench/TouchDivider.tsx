import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Separator, type Layout, type LayoutChangedMeta } from 'react-resizable-panels';
import { SCREEN_EDGE_GUARD_PX, isTouchWide } from '~/lib/touchLayout';

/**
 * Finger-draggable dividers for wide touch screens (a phone on "Desktop site").
 *
 * The divider library already drags with pointer events (touch, pen and
 * mouse) and sets touch-action: none on its handles. On wide touch screens we
 * add: a 28 px hit area (the line stays thin), a grip mark that is brighter
 * while dragging, sizes that are remembered (localStorage), a double-tap that
 * resets the default size, and no drag that starts at the screen edge.
 * The mouse desktop and the phone layout (below 768 px) are unchanged.
 */

/** Hit area of a divider: 28 px for a finger; the library's own 10 px for a mouse. */
export const TOUCH_RESIZE_TARGET = { coarse: 28, fine: 10 } as const;

/** Two taps on a divider within this time (and this distance) are a double-tap. */
export const DOUBLE_TAP_MS = 350;

const DOUBLE_TAP_DISTANCE_PX = 24;

const STORAGE_PREFIX = 'ca_panel_layout:';

/** True on a wide touch screen; read once, at the first render (the workbench only renders in the browser). */
export function useTouchWideOnce(): boolean {
  const [touchWide] = useState(() => isTouchWide());
  return touchWide;
}

/** A saved layout for this group, only when it has exactly these panels. */
export function readSavedLayout(groupId: string, panelIds: string[]): Layout | undefined {
  try {
    const value = localStorage.getItem(STORAGE_PREFIX + groupId);
    const layout = value ? (JSON.parse(value) as unknown) : undefined;

    if (!layout || typeof layout !== 'object') {
      return undefined;
    }

    const entries = Object.entries(layout as Record<string, unknown>);

    const valid =
      entries.length === panelIds.length &&
      panelIds.every((id) => typeof (layout as Layout)[id] === 'number' && Number.isFinite((layout as Layout)[id])) &&
      Math.abs(entries.reduce((sum, [, size]) => sum + (size as number), 0) - 100) < 1;

    return valid ? (layout as Layout) : undefined;
  } catch {
    return undefined;
  }
}

export function saveLayout(groupId: string, layout: Layout) {
  try {
    localStorage.setItem(STORAGE_PREFIX + groupId, JSON.stringify(layout));
  } catch {
    // private mode: the size is simply not remembered
  }
}

export function forgetLayout(groupId: string) {
  try {
    localStorage.removeItem(STORAGE_PREFIX + groupId);
  } catch {
    // nothing to forget
  }
}

/** One saved panel size (percent), for example the open terminal's height. */
export function readSavedSize(key: string, min = 0, max = 100): number | undefined {
  try {
    const value = Number(localStorage.getItem(STORAGE_PREFIX + key));

    return Number.isFinite(value) && value > min && value <= max ? value : undefined;
  } catch {
    return undefined;
  }
}

export function saveSize(key: string, size: number) {
  try {
    localStorage.setItem(STORAGE_PREFIX + key, String(Math.round(size * 10) / 10));
  } catch {
    // private mode: the size is simply not remembered
  }
}

/** onLayoutChanged for a Group: saves only what the user did (not window resizes or resets). */
export function saveUserLayout(groupId: string) {
  return (layout: Layout, meta: LayoutChangedMeta) => {
    if (meta.isUserInteraction) {
      saveLayout(groupId, meta.requestedLayout ?? layout);
    }
  };
}

let pointerDown = false;
let trackingPointer = false;

/** Per group: the latest layout, and whether it changed while a pointer was down. */
const dragged = new Map<string, { latest?: Layout; changed: boolean }>();

function flushDragged() {
  for (const [groupId, record] of dragged) {
    if (record.changed && record.latest) {
      saveLayout(groupId, record.latest);
    }

    record.changed = false;
  }
}

function trackPointer() {
  if (trackingPointer || typeof window === 'undefined') {
    return;
  }

  trackingPointer = true;
  window.addEventListener('pointerdown', () => (pointerDown = true), { capture: true });

  for (const type of ['pointerup', 'pointercancel'] as const) {
    window.addEventListener(
      type,
      () => {
        pointerDown = false;

        // the library applies the last move as the pointer is released: save just after
        setTimeout(flushDragged, 50);
      },
      { capture: true },
    );
  }
}

/**
 * onLayoutChange for a Group: when a drag ends, saves the layout it changed
 * to while a finger (or pointer) was held down. A window resize or a reset is
 * never saved. (The library's own "user interaction" flag does not reach a
 * Group nested inside another one, like the file list inside the workbench.)
 */
export function saveWhileDragging(groupId: string) {
  trackPointer();

  const record = dragged.get(groupId) ?? { changed: false };
  dragged.set(groupId, record);

  return (layout: Layout) => {
    record.latest = layout;

    if (pointerDown) {
      record.changed = true;
    }
  };
}

/** A reset: forget the saved layout, and any save still waiting from the taps that asked for it. */
export function resetSavedLayout(groupId: string) {
  forgetLayout(groupId);

  const record = dragged.get(groupId);

  if (record) {
    record.changed = false;
    record.latest = undefined;
  }
}

/** For tests: press or release the pointer, as the window listeners would. */
export function setPointerDownForTests(down: boolean) {
  pointerDown = down;

  if (!down) {
    flushDragged();
  }
}

/** Calls `onDoubleTap` when the pointer is released twice, quickly and in the same place. */
export function useDoubleTap(onDoubleTap: () => void) {
  const last = useRef<{ time: number; x: number; y: number } | undefined>(undefined);

  return useCallback(
    (event: ReactPointerEvent) => {
      const now = event.timeStamp || Date.now();
      const previous = last.current;

      if (
        previous &&
        now - previous.time <= DOUBLE_TAP_MS &&
        Math.hypot(event.clientX - previous.x, event.clientY - previous.y) <= DOUBLE_TAP_DISTANCE_PX
      ) {
        last.current = undefined;
        onDoubleTap();

        return;
      }

      last.current = { time: now, x: event.clientX, y: event.clientY };
    },
    [onDoubleTap],
  );
}

/** True when a point is within the screen-edge zone that belongs to the system Back gesture. */
export function isAtScreenEdge(x: number, width = typeof window === 'undefined' ? 0 : window.innerWidth) {
  return x < SCREEN_EDGE_GUARD_PX || x > width - SCREEN_EDGE_GUARD_PX;
}

/**
 * Wide touch screens: a press at the screen edge never starts a divider drag
 * (it belongs to the system Back gesture). The divider library ignores a
 * pointerdown that was already "prevented"; this runs first, on window.
 */
export function useDividerEdgeGuard(enabled: boolean) {
  useEffect(() => {
    if (!enabled) {
      return undefined;
    }

    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType === 'mouse' || !isAtScreenEdge(event.clientX)) {
        return;
      }

      const reach = TOUCH_RESIZE_TARGET.coarse / 2;

      const onDivider = [...document.querySelectorAll('[data-separator], [data-touch-divider]')].some((divider) => {
        const rect = divider.getBoundingClientRect();

        return (
          event.clientX >= rect.left - reach &&
          event.clientX <= rect.right + reach &&
          event.clientY >= rect.top - reach &&
          event.clientY <= rect.bottom + reach
        );
      });

      if (onDivider) {
        event.preventDefault();
      }
    };

    window.addEventListener('pointerdown', onPointerDown, { capture: true });

    return () => window.removeEventListener('pointerdown', onPointerDown, { capture: true });
  }, [enabled]);
}

interface TouchSeparatorProps {
  /** Wide touch screen: add the grip and the double-tap reset. Otherwise a plain Separator. */
  touchWide: boolean;
  onReset: () => void;
}

/** A Separator; on wide touch screens with a grip mark and a double-tap reset. */
export function TouchSeparator({ touchWide, onReset }: TouchSeparatorProps) {
  const onPointerUp = useDoubleTap(onReset);

  if (!touchWide) {
    return <Separator />;
  }

  return (
    <Separator className="ca-touch-divider" onPointerUp={onPointerUp}>
      <span className="ca-touch-divider-grip" aria-hidden="true" />
    </Separator>
  );
}

/** The chat | workbench divider: the chat's width (px) is remembered. */
export const CHAT_WIDTH_KEY = 'chat-width';
export const CHAT_MIN_WIDTH = 360;
export const WORKBENCH_MIN_WIDTH = 420;

/** The chat width for a finger at `x`, kept between the chat's and the workbench's minimum widths. */
export function clampChatWidth(x: number, screenWidth: number): number {
  return Math.round(Math.max(CHAT_MIN_WIDTH, Math.min(x, screenWidth - WORKBENCH_MIN_WIDTH)));
}

function applyChatWidth(width: number | undefined) {
  if (width === undefined) {
    document.documentElement.style.removeProperty('--chat-min-width');
  } else {
    document.documentElement.style.setProperty('--chat-min-width', `${width}px`);
  }
}

/**
 * Wide touch screens, chat and workbench side by side: a finger-draggable
 * divider between them. It sets --chat-min-width (the workbench takes the
 * rest), follows the finger without delay, and double-tap resets it.
 */
export function ChatWorkbenchDivider() {
  const [dragging, setDragging] = useState(false);

  const reset = useCallback(() => {
    forgetLayout(CHAT_WIDTH_KEY);
    applyChatWidth(undefined);
  }, []);

  const onDoubleTap = useDoubleTap(reset);

  // the remembered width, once
  useEffect(() => {
    const saved = readSavedSize(CHAT_WIDTH_KEY, CHAT_MIN_WIDTH - 1, 100_000);

    if (saved !== undefined) {
      applyChatWidth(clampChatWidth(saved, window.innerWidth));
    }
  }, []);

  const move = (event: ReactPointerEvent) => {
    applyChatWidth(clampChatWidth(event.clientX, window.innerWidth));
  };

  const stop = (event: ReactPointerEvent) => {
    if (!dragging) {
      return;
    }

    setDragging(false);
    delete document.documentElement.dataset.touchResizing;

    const width = parseFloat(document.documentElement.style.getPropertyValue('--chat-min-width'));

    if (Number.isFinite(width)) {
      saveSize(CHAT_WIDTH_KEY, width);
    }

    event.currentTarget.releasePointerCapture?.(event.pointerId);
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize chat and workbench"
      data-touch-divider="vertical"
      data-dragging={dragging}
      data-testid="chat-workbench-divider"
      className="ca-touch-divider fixed bottom-6 top-[calc(var(--header-height)+1.2rem)] z-10 w-7 -translate-x-1/2 cursor-col-resize"
      style={{ left: 'calc(var(--workbench-left) + 8px)' }}
      onPointerDown={(event) => {
        if (isAtScreenEdge(event.clientX)) {
          return;
        }

        event.currentTarget.setPointerCapture?.(event.pointerId);
        document.documentElement.dataset.touchResizing = 'true';
        setDragging(true);
      }}
      onPointerMove={(event) => {
        if (dragging) {
          move(event);
        }
      }}
      onPointerUp={(event) => {
        stop(event);
        onDoubleTap(event);
      }}
      onPointerCancel={stop}
    >
      <span className="ca-touch-divider-grip" aria-hidden="true" />
    </div>
  );
}
