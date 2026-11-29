import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Group, Panel } from 'react-resizable-panels';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHAT_MIN_WIDTH,
  ChatWorkbenchDivider,
  DOUBLE_TAP_MS,
  TOUCH_RESIZE_TARGET,
  TouchSeparator,
  WORKBENCH_MIN_WIDTH,
  clampChatWidth,
  forgetLayout,
  isAtScreenEdge,
  readSavedLayout,
  readSavedSize,
  saveLayout,
  resetSavedLayout,
  saveUserLayout,
  saveWhileDragging,
  setPointerDownForTests,
  useDividerEdgeGuard,
} from './TouchDivider';

const chatWidth = () => document.documentElement.style.getPropertyValue('--chat-min-width');

function pointer(
  type: 'pointerDown' | 'pointerMove' | 'pointerUp',
  target: Element,
  clientX: number,
  timeStamp?: number,
) {
  const event = new Event(type.replace('pointer', 'pointer').toLowerCase(), { bubbles: true }) as Event &
    Record<string, unknown>;
  Object.assign(event, { clientX, clientY: 300, pointerId: 1, pointerType: 'touch' });

  if (timeStamp !== undefined) {
    Object.defineProperty(event, 'timeStamp', { value: timeStamp });
  }

  fireEvent(target, event);
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.style.removeProperty('--chat-min-width');
  Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });
});

afterEach(cleanup);

describe('finger-draggable dividers on wide touch screens (Task 11H)', () => {
  it('have a 28 px hit area for a finger and keep the 10 px one for a mouse', () => {
    expect(TOUCH_RESIZE_TARGET).toEqual({ coarse: 28, fine: 10 });
  });

  it('dragging the chat | workbench divider follows the finger, within min and max', () => {
    render(<ChatWorkbenchDivider />);

    const divider = screen.getByTestId('chat-workbench-divider');

    pointer('pointerDown', divider, 533);
    expect(divider.getAttribute('data-dragging')).toBe('true');
    expect(document.documentElement.dataset.touchResizing).toBe('true');

    pointer('pointerMove', divider, 700);
    expect(chatWidth()).toBe('700px');

    // never narrower than the chat's minimum, never wider than leaves the workbench its minimum
    pointer('pointerMove', divider, 100);
    expect(chatWidth()).toBe(`${CHAT_MIN_WIDTH}px`);
    pointer('pointerMove', divider, 1270);
    expect(chatWidth()).toBe(`${1280 - WORKBENCH_MIN_WIDTH}px`);

    pointer('pointerMove', divider, 640);
    pointer('pointerUp', divider, 640, 1_000);

    expect(divider.getAttribute('data-dragging')).toBe('false');
    expect(document.documentElement.dataset.touchResizing).toBeUndefined();

    // remembered, and applied again after a reload
    expect(readSavedSize('chat-width', 0, 100_000)).toBe(640);
    document.documentElement.style.removeProperty('--chat-min-width');
    cleanup();
    render(<ChatWorkbenchDivider />);
    expect(chatWidth()).toBe('640px');
  });

  it('a double-tap resets the chat | workbench divider to the default', () => {
    render(<ChatWorkbenchDivider />);

    const divider = screen.getByTestId('chat-workbench-divider');

    pointer('pointerDown', divider, 600);
    pointer('pointerMove', divider, 700);
    pointer('pointerUp', divider, 700, 1_000);
    expect(chatWidth()).toBe('700px');

    pointer('pointerUp', divider, 700, 1_000 + DOUBLE_TAP_MS - 50);
    expect(chatWidth()).toBe('');
    expect(readSavedSize('chat-width', 0, 100_000)).toBeUndefined();
  });

  it('a press at the screen edge never starts the chat | workbench drag', () => {
    render(<ChatWorkbenchDivider />);

    const divider = screen.getByTestId('chat-workbench-divider');

    pointer('pointerDown', divider, 10);
    pointer('pointerMove', divider, 700);

    expect(divider.getAttribute('data-dragging')).toBe('false');
    expect(chatWidth()).toBe('');
    expect(isAtScreenEdge(10, 1280)).toBe(true);
    expect(isAtScreenEdge(1270, 1280)).toBe(true);
    expect(isAtScreenEdge(600, 1280)).toBe(false);
  });

  it('clamps the chat width', () => {
    expect(clampChatWidth(100, 1280)).toBe(CHAT_MIN_WIDTH);
    expect(clampChatWidth(700, 1280)).toBe(700);
    expect(clampChatWidth(1200, 1280)).toBe(1280 - WORKBENCH_MIN_WIDTH);
  });

  it('saves only layouts the user made, and reads back only valid ones', () => {
    const onChanged = saveUserLayout('files-editor');

    onChanged({ files: 30, editor: 70 }, { isUserInteraction: false });
    expect(readSavedLayout('files-editor', ['files', 'editor'])).toBeUndefined();

    onChanged({ files: 34, editor: 66 }, { isUserInteraction: true });
    expect(readSavedLayout('files-editor', ['files', 'editor'])).toEqual({ files: 34, editor: 66 });

    // another set of panels, a broken value or sizes that do not add up are ignored
    expect(readSavedLayout('files-editor', ['files', 'editor', 'extra'])).toBeUndefined();
    saveLayout('files-editor', { files: 34, editor: 10 });
    expect(readSavedLayout('files-editor', ['files', 'editor'])).toBeUndefined();
    localStorage.setItem('ca_panel_layout:files-editor', 'not json');
    expect(readSavedLayout('files-editor', ['files', 'editor'])).toBeUndefined();

    forgetLayout('files-editor');
    expect(localStorage.getItem('ca_panel_layout:files-editor')).toBeNull();
  });

  it('library dividers: a grip and a double-tap reset only on wide touch screens', () => {
    const onReset = vi.fn();

    // the panel library measures with ResizeObserver, which the test DOM does not have
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {
          return undefined;
        }

        unobserve() {
          return undefined;
        }

        disconnect() {
          return undefined;
        }
      },
    );

    const { rerender } = render(
      <Group orientation="horizontal">
        <Panel id="a" defaultSize={20} />
        <TouchSeparator touchWide={false} onReset={onReset} />
        <Panel id="b" defaultSize={80} />
      </Group>,
    );
    expect(document.querySelector('.ca-touch-divider-grip')).toBeNull();

    rerender(
      <Group orientation="horizontal">
        <Panel id="a" defaultSize={20} />
        <TouchSeparator touchWide onReset={onReset} />
        <Panel id="b" defaultSize={80} />
      </Group>,
    );

    const divider = document.querySelector('.ca-touch-divider')!;
    expect(divider.querySelector('.ca-touch-divider-grip')).toBeTruthy();
    expect(divider.className).toContain('ca-touch-divider');

    pointer('pointerUp', divider, 200, 1_000);
    pointer('pointerUp', divider, 200, 1_000 + DOUBLE_TAP_MS + 100);
    expect(onReset).not.toHaveBeenCalled();

    pointer('pointerUp', divider, 200, 1_000 + DOUBLE_TAP_MS + 200);
    expect(onReset).toHaveBeenCalledTimes(1);
  });

  it('the edge guard stops a finger press at the screen edge on a divider, and nothing else', () => {
    function Guard() {
      useDividerEdgeGuard(true);
      return <div data-touch-divider="vertical" data-testid="d" />;
    }

    render(<Guard />);
    vi.spyOn(screen.getByTestId('d'), 'getBoundingClientRect').mockReturnValue({
      left: 0,
      right: 4,
      top: 0,
      bottom: 800,
      width: 4,
      height: 800,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    const press = (clientX: number, pointerType: string) => {
      const event = new Event('pointerdown', { bubbles: true, cancelable: true }) as Event & Record<string, unknown>;
      Object.assign(event, { clientX, clientY: 300, pointerType });
      act(() => {
        document.body.dispatchEvent(event);
      });

      return event.defaultPrevented;
    };

    expect(press(5, 'touch')).toBe(true);
    expect(press(5, 'mouse')).toBe(false);
    expect(press(600, 'touch')).toBe(false);
  });

  it('a nested group saves the layout it was dragged to, when the drag ends; never a resize or a reset', () => {
    const onChange = saveWhileDragging('files-editor');

    // no pointer held down (a window resize): nothing saved
    onChange({ files: 25, editor: 75 });
    setPointerDownForTests(false);
    expect(readSavedLayout('files-editor', ['files', 'editor'])).toBeUndefined();

    // a drag: the last layout is saved when the finger lifts
    setPointerDownForTests(true);
    onChange({ files: 30, editor: 70 });
    onChange({ files: 41, editor: 59 });
    setPointerDownForTests(false);
    expect(readSavedLayout('files-editor', ['files', 'editor'])).toEqual({ files: 41, editor: 59 });

    // a double-tap reset forgets it, even if the taps themselves moved the layout
    setPointerDownForTests(true);
    onChange({ files: 41, editor: 59 });
    resetSavedLayout('files-editor');
    setPointerDownForTests(false);
    expect(readSavedLayout('files-editor', ['files', 'editor'])).toBeUndefined();
  });
});
