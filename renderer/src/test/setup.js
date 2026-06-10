import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';

import { createOverlayApiMock } from './overlayApiMock';

class ResizeObserverMock {
  observe() {}
  unobserve() {}
  disconnect() {}
}

class WorkerMock {
  constructor() {
    this.onmessage = null;
    this.onerror = null;
  }

  postMessage() {}
  terminate() {}
  addEventListener() {}
  removeEventListener() {}
}

if (!globalThis.ResizeObserver) {
  globalThis.ResizeObserver = ResizeObserverMock;
}

if (!globalThis.Worker) {
  globalThis.Worker = WorkerMock;
}

if (!globalThis.PointerEvent) {
  globalThis.PointerEvent = MouseEvent;
}

if (!globalThis.requestAnimationFrame) {
  globalThis.requestAnimationFrame = (callback) => setTimeout(() => callback(Date.now()), 0);
}

if (!globalThis.cancelAnimationFrame) {
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
}

if (!URL.createObjectURL) {
  URL.createObjectURL = vi.fn(() => 'blob:test-object-url');
}

if (!URL.revokeObjectURL) {
  URL.revokeObjectURL = vi.fn();
}

if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = vi.fn();
}

if (!HTMLImageElement.prototype.decode) {
  HTMLImageElement.prototype.decode = vi.fn().mockResolvedValue(undefined);
}

Object.defineProperty(window, 'overlayAPI', {
  configurable: true,
  writable: true,
  value: createOverlayApiMock(),
});

beforeEach(() => {
  window.location.hash = '';
  window.overlayAPI = createOverlayApiMock();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
