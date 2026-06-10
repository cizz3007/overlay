import { vi } from 'vitest';

export function createOverlayApiMock(overrides = {}) {
  const screenColor = {
    isReady: vi.fn().mockResolvedValue(false),
    listDisplays: vi.fn().mockResolvedValue([]),
    sampleClientPoint: vi.fn().mockResolvedValue({
      screenPoint: { x: 0, y: 0 },
      color: { r: 0, g: 0, b: 0, a: 255, hex: '#000000' },
    }),
    samplePoint: vi.fn().mockResolvedValue({ r: 0, g: 0, b: 0, a: 255, hex: '#000000' }),
    sampleClientAverageColor: vi.fn().mockResolvedValue({
      screenRegion: { x: 0, y: 0, width: 1, height: 1 },
      color: { r: 0, g: 0, b: 0, a: 255, hex: '#000000' },
    }),
    sampleAverageColor: vi.fn().mockResolvedValue({ r: 0, g: 0, b: 0, a: 255, hex: '#000000' }),
    captureClientRegionRaw: vi.fn().mockResolvedValue({
      clientRegion: { x: 0, y: 0, width: 1, height: 1 },
      screenRegion: { x: 0, y: 0, width: 1, height: 1 },
      capture: {
        width: 1,
        height: 1,
        stride: 4,
        pixelFormat: 'rgba',
        data: new Uint8Array([0, 0, 0, 255]),
      },
    }),
    captureRegionRaw: vi.fn().mockResolvedValue({
      width: 1,
      height: 1,
      stride: 4,
      pixelFormat: 'rgba',
      data: new Uint8Array([0, 0, 0, 255]),
    }),
    ...(overrides.screenColor ?? {}),
  };

  const visibility = {
    getState: vi.fn().mockResolvedValue({
      mode: 'controlled',
      inactiveWindowBehavior: 'hide-window',
      visible: false,
      windowVisible: false,
      contentVisible: false,
      userIntent: false,
      targetActive: false,
      gameActive: false,
      runtimeWindowActive: false,
      effectiveVisible: false,
      exists: true,
      overlayReady: true,
      inputMode: false,
      overlayMouseIgnored: true,
    }),
    setUserIntent: vi.fn().mockResolvedValue({ userIntent: true }),
    toggleUserIntent: vi.fn().mockResolvedValue({ userIntent: true }),
    forceFocusOverlay: vi.fn().mockResolvedValue(true),
    onChange: vi.fn().mockReturnValue(() => {}),
    ...(overrides.visibility ?? {}),
  };

  return {
    onEvent: vi.fn().mockReturnValue(() => {}),
    setIgnore: vi.fn().mockResolvedValue(true),
    setInputMode: vi.fn().mockResolvedValue(true),
    focusLastTarget: vi.fn().mockResolvedValue(true),
    notifyGameState: vi.fn(),
    getOverlayState: vi.fn().mockResolvedValue({ visible: false }),
    toggleOverlayVisibility: vi.fn().mockResolvedValue(true),
    forceFocusOverlay: vi.fn().mockResolvedValue(true),
    visibility,
    window: {
      setContentSize: vi.fn().mockResolvedValue({ width: 1220, height: 980 }),
      ...(overrides.window ?? {}),
    },
    screenColor,
    debugLog: vi.fn(),
    ...overrides,
  };
}
