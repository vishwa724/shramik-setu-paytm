import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';

/**
 * localStorage in this environment.
 *
 * Node 26 defines its own experimental `localStorage` global which is unusable
 * unless the process is started with `--localstorage-file`, and it shadows the
 * one jsdom installs. The result is that bare `localStorage` is undefined in
 * tests while `window.localStorage` works — so anything reading the global
 * (which is all of the app code, and correctly so) breaks.
 *
 * Prefer jsdom's implementation; fall back to an in-memory one. Purely a
 * test-environment fix — in a real browser `localStorage` is the genuine
 * article and none of this runs.
 */
function createMemoryStorage(): Storage {
  let store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear: () => {
      store = new Map();
    },
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => [...store.keys()][index] ?? null,
    removeItem: (key: string) => {
      store.delete(key);
    },
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
  } as Storage;
}

function usableStorage(candidate: unknown): candidate is Storage {
  return (
    !!candidate &&
    typeof (candidate as Storage).getItem === 'function' &&
    typeof (candidate as Storage).setItem === 'function'
  );
}

function installLocalStorage(): void {
  let current: unknown;
  try {
    current = globalThis.localStorage;
  } catch {
    current = undefined;
  }
  if (usableStorage(current)) return;

  let fromJsdom: unknown;
  try {
    fromJsdom = typeof window !== 'undefined' ? window.localStorage : undefined;
  } catch {
    fromJsdom = undefined;
  }

  Object.defineProperty(globalThis, 'localStorage', {
    value: usableStorage(fromJsdom) ? fromJsdom : createMemoryStorage(),
    configurable: true,
    writable: true,
  });
}

installLocalStorage();

beforeEach(() => {
  installLocalStorage();
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
