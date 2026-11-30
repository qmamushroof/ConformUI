import { act, cleanup, render, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useOnline } from '../../../src/app/hooks';

// Online state is one shared hook over navigator.onLine plus the window online/offline events.

let onLine = true;
vi.spyOn(window.navigator, 'onLine', 'get').mockImplementation(() => onLine);

const go = (value: boolean) =>
  act(() => {
    onLine = value;
    window.dispatchEvent(new Event(value ? 'online' : 'offline'));
  });

afterEach(() => {
  cleanup();
  onLine = true;
});

describe('useOnline', () => {
  it('reads the current state on first render', () => {
    onLine = false;
    expect(renderHook(() => useOnline()).result.current).toBe(false);
  });

  it('offline then online flips back to true without a reload', () => {
    const { result } = renderHook(() => useOnline());
    expect(result.current).toBe(true);
    go(false);
    expect(result.current).toBe(false);
    go(true);
    expect(result.current).toBe(true);
  });

  it('online then offline flips to false', () => {
    const { result } = renderHook(() => useOnline());
    go(true);
    expect(result.current).toBe(true);
    go(false);
    expect(result.current).toBe(false);
  });

  it('survives several toggles and repeated events', () => {
    const { result } = renderHook(() => useOnline());
    for (const v of [false, false, true, false, true, true, false, true]) {
      go(v);
      expect(result.current).toBe(v);
    }
  });

  it('every consumer updates together', () => {
    const a = renderHook(() => useOnline());
    const b = renderHook(() => useOnline());
    go(false);
    expect([a.result.current, b.result.current]).toEqual([false, false]);
    go(true);
    expect([a.result.current, b.result.current]).toEqual([true, true]);
  });

  it('removes its listeners on unmount', () => {
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    const { unmount } = render(<Probe />);
    const added = add.mock.calls.filter(([t]) => t === 'online' || t === 'offline');
    expect(added.length).toBeGreaterThan(0);
    unmount();
    for (const [type, fn] of added) expect(remove).toHaveBeenCalledWith(type, fn);
    add.mockRestore();
    remove.mockRestore();
  });
});

function Probe() {
  return <span>{String(useOnline())}</span>;
}
