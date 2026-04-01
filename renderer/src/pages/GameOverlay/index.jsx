import React, { useEffect, useMemo, useRef, useState } from 'react';
import Draggable from 'react-draggable';

const INTERACTION_GRACE_MS = 400;
const DEBUG_LOG_THROTTLE_MS = 120;
const BLUR_INTENT_TTL_MS = 250;

const initialDebugState = {
  nativeEventType: '-',
  nativeX: 0,
  nativeY: 0,
  nativeHitId: '-',
  nativeHitMode: '-',
  domX: '-',
  domY: '-',
  domHitId: '-',
  dpr: typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1,
  ignore: true,
  inputMode: false,
  dragging: false,
  focused: false,
  transient: false,
  hot: false,
  zones: '-',
};

const GameOverlay = () => {
  const rectsRef = useRef([]);
  const isDraggingRef = useRef(false);
  const isFocusedRef = useRef(false);
  const isHotRef = useRef(false);
  const isTransientControlRef = useRef(false);
  const suppressBlurRef = useRef(false);
  const dragNeedsFocusRestoreRef = useRef(false);
  const transientNeedsFocusRestoreRef = useRef(false);
  const pointerInsideOverlayRef = useRef(false);
  const blurIntentRef = useRef({ type: 'none', at: 0 });
  const ignoreStateRef = useRef(true);
  const inputModeRef = useRef(false);
  const interactionGraceUntilRef = useRef(0);
  const debugLogRef = useRef({
    nativeAt: 0,
    nativeKey: '',
    domAt: 0,
    domKey: '',
    zonesAt: 0,
    zonesKey: '',
  });

  const rootRef = useRef(null);
  const inputRef = useRef(null);
  const containerRef = useRef(null);
  const panelRef = useRef(null);
  const panel2Ref = useRef(null);

  const [isHot, setIsHot] = useState(false);
  const [isFocused, setIsFocused] = useState(false);
  const [panelPos, setPanelPos] = useState({ x: 0, y: 0 });
  const [panel2Pos, setPanel2Pos] = useState({ x: 0, y: 0 });
  const [todoInput, setTodoInput] = useState('');
  const [dragResetKey, setDragResetKey] = useState(0);
  const [debugState, setDebugState] = useState(initialDebugState);
  const [todos, setTodos] = useState([
    { id: 1, text: 'Overlay bounds check', done: true },
    { id: 2, text: 'Cursor hit-test wiring', done: false },
    { id: 3, text: 'Focus restore test', done: false },
    { id: 4, text: 'v1 docs', done: false },
  ]);

  const panelPosRef = useRef(panelPos);
  const panel2PosRef = useRef(panel2Pos);

  const setPanelPosSafe = (pos) => {
    panelPosRef.current = pos;
    setPanelPos(pos);
  };

  const setPanel2PosSafe = (pos) => {
    panel2PosRef.current = pos;
    setPanel2Pos(pos);
  };

  const syncDebugFlags = () => {
    setDebugState((prev) => ({
      ...prev,
      ignore: ignoreStateRef.current,
      inputMode: inputModeRef.current,
      dragging: isDraggingRef.current,
      focused: isFocusedRef.current,
      transient: isTransientControlRef.current,
      hot: isHotRef.current,
    }));
  };

  const armInteractionGrace = () => {
    interactionGraceUntilRef.current = Date.now() + INTERACTION_GRACE_MS;
  };

  const setBlurIntent = (type) => {
    blurIntentRef.current = {
      type,
      at: Date.now(),
    };
  };

  const clearBlurIntent = () => {
    blurIntentRef.current = {
      type: 'none',
      at: 0,
    };
  };

  const getBlurIntent = () => {
    const { type, at } = blurIntentRef.current;
    if (!type || type === 'none') {
      return 'none';
    }

    if (Date.now() - at > BLUR_INTENT_TTL_MS) {
      return 'none';
    }

    return type;
  };

  const classifyOverlayPointerTarget = (target) => {
    if (!(target instanceof Element)) {
      return 'none';
    }

    if (target === inputRef.current) {
      return 'input';
    }

    if (target.closest('[data-overlay-control="transient"]')) {
      return 'transient';
    }

    if (target.closest('.drag-handle') || target.closest('.drag-handle-2')) {
      return 'drag';
    }

    if (rootRef.current?.contains(target)) {
      return 'overlay';
    }

    return 'none';
  };

  const emitDebugLog = (channel, payload) => {
    if (!window.overlayAPI?.debugLog) {
      return;
    }

    const key = JSON.stringify(payload);
    const keyField = `${channel}Key`;
    const atField = `${channel}At`;
    const now = Date.now();
    const previousAt = debugLogRef.current[atField];

    if (now - previousAt < DEBUG_LOG_THROTTLE_MS) {
      return;
    }

    debugLogRef.current[keyField] = key;
    debugLogRef.current[atField] = now;
    window.overlayAPI.debugLog({ channel, ...payload });
  };

  const setHotState = (nextHot) => {
    if (isHotRef.current === nextHot) {
      return;
    }

    isHotRef.current = nextHot;
    setIsHot(nextHot);
    syncDebugFlags();
  };

  const setOverlayIgnore = async (nextIgnore, reason) => {
    const normalizedIgnore = !!nextIgnore;
    if (!window.overlayAPI) {
      ignoreStateRef.current = normalizedIgnore;
      syncDebugFlags();
      return false;
    }

    if (ignoreStateRef.current === normalizedIgnore) {
      return true;
    }

    ignoreStateRef.current = normalizedIgnore;
    if (!normalizedIgnore) {
      armInteractionGrace();
    }

    syncDebugFlags();
    emitDebugLog('dom', {
      reason,
      type: 'ignore-state',
      ignore: normalizedIgnore,
      inputMode: inputModeRef.current,
    });
    return window.overlayAPI.setIgnore(normalizedIgnore);
  };

  const setOverlayInputMode = async (enabled, reason) => {
    const normalizedEnabled = !!enabled;
    if (!window.overlayAPI) {
      inputModeRef.current = normalizedEnabled;
      syncDebugFlags();
      return false;
    }

    if (inputModeRef.current === normalizedEnabled) {
      return true;
    }

    inputModeRef.current = normalizedEnabled;
    if (normalizedEnabled) {
      armInteractionGrace();
    }

    syncDebugFlags();
    emitDebugLog('dom', {
      reason,
      type: 'input-mode',
      ignore: ignoreStateRef.current,
      inputMode: normalizedEnabled,
    });
    return window.overlayAPI.setInputMode(normalizedEnabled);
  };

  const refreshRects = () => {
    const dpr = window.devicePixelRatio || 1;
    const nodes = Array.from(document.querySelectorAll('[data-stratum-id]'));
    const nextRects = nodes.map((el) => {
      const rect = el.getBoundingClientRect();
      return {
        id: el.getAttribute('data-stratum-id') || 'unknown',
        cssX: rect.left,
        cssY: rect.top,
        cssW: rect.width,
        cssH: rect.height,
        nativeX: rect.left * dpr,
        nativeY: rect.top * dpr,
        nativeW: rect.width * dpr,
        nativeH: rect.height * dpr,
      };
    });

    rectsRef.current = nextRects;

    const zonesSummary = nextRects.length > 0
      ? nextRects.map((zone) => (
        `${zone.id}:${Math.round(zone.nativeX)},${Math.round(zone.nativeY)},${Math.round(zone.nativeW)}x${Math.round(zone.nativeH)}`
      )).join(' | ')
      : '-';

    setDebugState((prev) => ({
      ...prev,
      dpr,
      zones: zonesSummary,
    }));

    emitDebugLog('zones', {
      dpr: Number(dpr.toFixed(2)),
      zones: nextRects.map((zone) => ({
        id: zone.id,
        css: [
          Math.round(zone.cssX),
          Math.round(zone.cssY),
          Math.round(zone.cssW),
          Math.round(zone.cssH),
        ],
        native: [
          Math.round(zone.nativeX),
          Math.round(zone.nativeY),
          Math.round(zone.nativeW),
          Math.round(zone.nativeH),
        ],
      })),
    });
  };

  const clampPanel = (panelEl, posRef, setPosSafe) => {
    if (!containerRef.current || !panelEl.current) return;
    const containerRect = containerRef.current.getBoundingClientRect();
    const panelRect = panelEl.current.getBoundingClientRect();
    let { x, y } = posRef.current;

    if (panelRect.left < containerRect.left) x += containerRect.left - panelRect.left;
    if (panelRect.top < containerRect.top) y += containerRect.top - panelRect.top;
    if (panelRect.right > containerRect.right) x -= panelRect.right - containerRect.right;
    if (panelRect.bottom > containerRect.bottom) y -= panelRect.bottom - containerRect.bottom;

    if (x !== posRef.current.x || y !== posRef.current.y) {
      setPosSafe({ x, y });
    }
  };

  const clampAll = () => {
    clampPanel(panelRef, panelPosRef, setPanelPosSafe);
    clampPanel(panel2Ref, panel2PosRef, setPanel2PosSafe);
  };

  const hitTest = (x, y, mode) => rectsRef.current.find((zone) => {
    if (mode === 'native') {
      return (
        x >= zone.nativeX &&
        x <= zone.nativeX + zone.nativeW &&
        y >= zone.nativeY &&
        y <= zone.nativeY + zone.nativeH
      );
    }

    return (
      x >= zone.cssX &&
      x <= zone.cssX + zone.cssW &&
      y >= zone.cssY &&
      y <= zone.cssY + zone.cssH
    );
  }) || null;

  const resolveNativeHit = (x, y) => {
    const nativeHit = hitTest(x, y, 'native');
    if (nativeHit) {
      return { ...nativeHit, mode: 'native' };
    }

    const dpr = window.devicePixelRatio || 1;
    const cssHit = hitTest(dpr > 0 ? x / dpr : x, dpr > 0 ? y / dpr : y, 'css');
    if (cssHit) {
      return { ...cssHit, mode: 'css-fallback' };
    }

    return null;
  };

  const resolveDomHit = (clientX, clientY) => {
    const domHit = hitTest(clientX, clientY, 'css');
    return domHit ? { ...domHit, mode: 'dom-css' } : null;
  };

  const updateNativeDebug = (event, hit) => {
    const dpr = window.devicePixelRatio || 1;
    setDebugState((prev) => ({
      ...prev,
      nativeEventType: event.eventType,
      nativeX: event.x,
      nativeY: event.y,
      nativeHitId: hit?.id || '-',
      nativeHitMode: hit?.mode || '-',
      dpr,
      ignore: ignoreStateRef.current,
      inputMode: inputModeRef.current,
      dragging: isDraggingRef.current,
      focused: isFocusedRef.current,
      transient: isTransientControlRef.current,
      hot: isHotRef.current,
    }));

    emitDebugLog('native', {
      eventType: event.eventType,
      x: event.x,
      y: event.y,
      hitId: hit?.id || '',
      hitMode: hit?.mode || '',
      dpr: Number(dpr.toFixed(2)),
      ignore: ignoreStateRef.current,
      inputMode: inputModeRef.current,
    });
  };

  const updateDomDebug = (clientX, clientY, hit, eventType = 'pointer-move') => {
    const rootRect = rootRef.current?.getBoundingClientRect();
    const relativeX = rootRect ? Math.round(clientX - rootRect.left) : Math.round(clientX);
    const relativeY = rootRect ? Math.round(clientY - rootRect.top) : Math.round(clientY);

    setDebugState((prev) => ({
      ...prev,
      domX: relativeX,
      domY: relativeY,
      domHitId: hit?.id || '-',
      ignore: ignoreStateRef.current,
      inputMode: inputModeRef.current,
      dragging: isDraggingRef.current,
      focused: isFocusedRef.current,
      transient: isTransientControlRef.current,
      hot: isHotRef.current,
    }));

    emitDebugLog('dom', {
      eventType,
      x: relativeX,
      y: relativeY,
      hitId: hit?.id || '',
      ignore: ignoreStateRef.current,
      inputMode: inputModeRef.current,
    });
  };

  useEffect(() => {
    const handleResize = () => {
      refreshRects();
      clampAll();
    };
    const handleScroll = () => {
      refreshRects();
    };

    refreshRects();
    clampAll();

    const resizeObserver = new ResizeObserver(handleResize);
    resizeObserver.observe(document.body);

    const mutationObserver = new MutationObserver(handleResize);
    mutationObserver.observe(document.body, { childList: true, subtree: true, attributes: true });

    window.addEventListener('resize', handleResize);
    window.addEventListener('scroll', handleScroll);

    return () => {
      resizeObserver.disconnect();
      mutationObserver.disconnect();
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('scroll', handleScroll);
    };
  }, []);

  useEffect(() => {
    if (!window.overlayAPI) return undefined;

    const unsubscribe = window.overlayAPI.onEvent(async (event) => {
      if (!event || typeof event !== 'object') {
        return;
      }

      if (event.eventType === 'focus' || event.eventType === 'move') {
        window.requestAnimationFrame(() => {
          refreshRects();
          clampAll();
        });
      }

      if (event.eventType === 'cursor') {
        const hit = resolveNativeHit(event.x, event.y);
        updateNativeDebug(event, hit);

        if (isDraggingRef.current || isFocusedRef.current || isTransientControlRef.current) {
          return;
        }

        if (hit) {
          setHotState(true);
          armInteractionGrace();
          await setOverlayIgnore(false, `native-hit:${hit.id}`);
        } else {
          setHotState(false);
          await setOverlayIgnore(true, 'native-miss');
        }
        return;
      }

      if (event.eventType === 'cursor-leave') {
        updateNativeDebug(event, null);

        if (isDraggingRef.current || isFocusedRef.current || isTransientControlRef.current) {
          return;
        }

        pointerInsideOverlayRef.current = false;
        setHotState(false);
        await setOverlayIgnore(true, 'native-leave');
        return;
      }

      if (event.eventType === 'blur') {
        updateNativeDebug(event, null);

        const withinGrace = Date.now() < interactionGraceUntilRef.current;
        if (
          isDraggingRef.current ||
          isFocusedRef.current ||
          isTransientControlRef.current ||
          pointerInsideOverlayRef.current ||
          withinGrace
        ) {
          return;
        }

        setHotState(false);
        isDraggingRef.current = false;
        setDragResetKey((key) => key + 1);
        syncDebugFlags();
        await setOverlayInputMode(false, 'native-blur');
        await setOverlayIgnore(true, 'native-blur');
      }
    });

    return () => {
      if (typeof unsubscribe === 'function') {
        unsubscribe();
      }
    };
  }, []);

  const panelStyle = useMemo(() => ({
    position: 'absolute',
    top: 40,
    left: 40,
    width: 280,
    padding: 12,
    borderRadius: 10,
    border: `2px solid ${isFocused ? '#ff5c5c' : isHot ? '#ff2b2b' : '#b52b2b'}`,
    background: 'rgba(0,0,0,0.35)',
    color: '#fff',
    fontFamily: 'Segoe UI, sans-serif',
    pointerEvents: 'auto',
    boxShadow: '0 6px 20px rgba(0,0,0,0.25)',
  }), [isHot, isFocused]);

  const panel2Style = useMemo(() => ({
    position: 'absolute',
    top: 240,
    left: 80,
    width: 260,
    padding: 12,
    borderRadius: 10,
    border: `2px solid ${isHot ? '#ff2b2b' : '#b52b2b'}`,
    background: 'rgba(0,0,0,0.35)',
    color: '#fff',
    fontFamily: 'Segoe UI, sans-serif',
    pointerEvents: 'auto',
    boxShadow: '0 6px 20px rgba(0,0,0,0.25)',
  }), [isHot]);

  const hitZoneStyle = {
    position: 'absolute',
    inset: 0,
    pointerEvents: 'none',
  };

  const handleDragStart = async () => {
    isDraggingRef.current = true;
    pointerInsideOverlayRef.current = true;
    armInteractionGrace();
    dragNeedsFocusRestoreRef.current = !!(
      inputRef.current &&
      document.activeElement === inputRef.current
    );
    syncDebugFlags();

    if (window.overlayAPI) {
      if (dragNeedsFocusRestoreRef.current) {
        suppressBlurRef.current = true;
        inputRef.current.blur();
        setIsFocused(false);
        isFocusedRef.current = false;
        syncDebugFlags();
        await setOverlayInputMode(false, 'drag-start-blur');
      }
      await setOverlayIgnore(false, 'drag-start');
    }
  };

  const beginTransientControlInteraction = async () => {
    isTransientControlRef.current = true;
    pointerInsideOverlayRef.current = true;
    transientNeedsFocusRestoreRef.current = inputModeRef.current || isFocusedRef.current;
    if (inputRef.current && document.activeElement === inputRef.current) {
      inputRef.current.blur();
    }
    armInteractionGrace();
    syncDebugFlags();
    await setOverlayIgnore(false, 'transient-begin');
  };

  const endTransientControlInteraction = async () => {
    if (!isTransientControlRef.current) return;
    const shouldRestoreFocus = transientNeedsFocusRestoreRef.current;
    transientNeedsFocusRestoreRef.current = false;
    isTransientControlRef.current = false;
    syncDebugFlags();

    if (window.overlayAPI) {
      await setOverlayInputMode(false, 'transient-end');
      await setOverlayIgnore(!pointerInsideOverlayRef.current, 'transient-end');
      if (shouldRestoreFocus) {
        void window.overlayAPI.focusLastTarget();
      }
    }
  };

  const handleDragStop = async () => {
    refreshRects();
    clampAll();
    isDraggingRef.current = false;
    setDragResetKey((key) => key + 1);
    syncDebugFlags();
    if (window.overlayAPI) {
      await setOverlayIgnore(true, 'drag-stop');
      if (dragNeedsFocusRestoreRef.current) {
        dragNeedsFocusRestoreRef.current = false;
        void window.overlayAPI.focusLastTarget();
      }
    }
  };

  const addTodo = () => {
    const text = todoInput.trim();
    if (!text) return;
    setTodos((prev) => [
      ...prev,
      { id: Date.now(), text, done: false },
    ]);
    setTodoInput('');
  };

  const toggleTodo = (id) => {
    setTodos((prev) => prev.map((todo) => (
      todo.id === id ? { ...todo, done: !todo.done } : todo
    )));
  };

  const handleTransientTodoToggle = (id) => {
    toggleTodo(id);
    void endTransientControlInteraction();
  };

  const handleOverlayMouseDown = (event) => {
    pointerInsideOverlayRef.current = true;
    armInteractionGrace();

    if (!inputRef.current) return;
    if (document.activeElement !== inputRef.current) return;
    if (event.target === inputRef.current) return;
    if (event.target instanceof Element) {
      if (event.target.closest('[data-overlay-control="transient"]')) {
        return;
      }
      if (event.target.closest('.drag-handle') || event.target.closest('.drag-handle-2')) {
        return;
      }
    }
    inputRef.current.blur();
  };

  const handleOverlayPointerMove = (event) => {
    pointerInsideOverlayRef.current = true;
    const hit = resolveDomHit(event.clientX, event.clientY);
    updateDomDebug(event.clientX, event.clientY, hit);

    if (isDraggingRef.current || isFocusedRef.current || isTransientControlRef.current) {
      return;
    }

    if (hit) {
      setHotState(true);
      if (ignoreStateRef.current) {
        void setOverlayIgnore(false, `dom-hit:${hit.id}`);
      }
      return;
    }

    setHotState(false);
    if (!ignoreStateRef.current && !inputModeRef.current) {
      void setOverlayIgnore(true, 'dom-miss');
    }
  };

  const handleOverlayPointerLeave = () => {
    pointerInsideOverlayRef.current = false;
    setDebugState((prev) => ({
      ...prev,
      domX: '-',
      domY: '-',
      domHitId: '-',
    }));
    emitDebugLog('dom', {
      eventType: 'pointer-leave',
      hitId: '',
      ignore: ignoreStateRef.current,
      inputMode: inputModeRef.current,
    });

    if (isDraggingRef.current || isFocusedRef.current || isTransientControlRef.current || inputModeRef.current) {
      return;
    }

    setHotState(false);
    void setOverlayIgnore(true, 'dom-leave');
  };

  return (
    <div
      ref={rootRef}
      className="overlay-component"
      style={{ position: 'fixed', inset: 0, pointerEvents: 'auto' }}
      onPointerDownCapture={(event) => {
        const blurIntent = classifyOverlayPointerTarget(event.target);
        if (blurIntent !== 'none') {
          setBlurIntent(blurIntent);
        }
      }}
      onMouseDown={handleOverlayMouseDown}
      onPointerMove={handleOverlayPointerMove}
      onPointerLeave={handleOverlayPointerLeave}
    >
      <div
        style={{
          position: 'fixed',
          inset: 0,
          border: '2px solid #ff2b2b',
          boxSizing: 'border-box',
          background: 'transparent',
          pointerEvents: 'none',
        }}
      />

      <div
        style={{
          position: 'fixed',
          right: 16,
          bottom: 16,
          maxWidth: 420,
          padding: '10px 12px',
          borderRadius: 10,
          background: 'rgba(10, 10, 10, 0.82)',
          color: '#f3f3f3',
          fontFamily: 'Consolas, monospace',
          fontSize: 11,
          lineHeight: 1.45,
          pointerEvents: 'none',
          boxShadow: '0 10px 24px rgba(0,0,0,0.3)',
        }}
      >
        <div>native: {debugState.nativeEventType} {debugState.nativeX}, {debugState.nativeY} hit={debugState.nativeHitId} mode={debugState.nativeHitMode}</div>
        <div>dom: {debugState.domX}, {debugState.domY} hit={debugState.domHitId}</div>
        <div>dpr: {Number(debugState.dpr).toFixed(2)} ignore={String(debugState.ignore)} input={String(debugState.inputMode)} hot={String(debugState.hot)}</div>
        <div>drag={String(debugState.dragging)} focus={String(debugState.focused)} transient={String(debugState.transient)}</div>
        <div>zones: {debugState.zones}</div>
      </div>

      <div ref={containerRef} style={{ position: 'relative', width: '100%', height: '100%', pointerEvents: 'auto' }}>
        <Draggable
          key={`panel-${dragResetKey}`}
          bounds="parent"
          grid={[10, 10]}
          handle=".drag-handle"
          position={panelPos}
          onStart={handleDragStart}
          onDrag={(_event, data) => {
            setPanelPosSafe({ x: data.x, y: data.y });
            refreshRects();
          }}
          onStop={async (_event, data) => {
            setPanelPosSafe({ x: data.x, y: data.y });
            await handleDragStop();
          }}
        >
          <div ref={panelRef} style={panelStyle}>
            <div aria-hidden="true" data-stratum-id="panel" style={hitZoneStyle} />

            <div
              className="drag-handle"
              style={{
                cursor: 'move',
                height: 14,
                marginBottom: 8,
                borderRadius: 6,
                background: 'rgba(255,255,255,0.12)',
                userSelect: 'none',
              }}
            />

            <div style={{ fontWeight: 600, marginBottom: 8 }}>
              Stratum Overlay
            </div>

            <div style={{ fontSize: 12, marginBottom: 8, opacity: 0.8 }}>
              Drag me / Focus for input
            </div>

            <input
              ref={inputRef}
              type="text"
              placeholder="Type and press Enter..."
              value={todoInput}
              onChange={(event) => setTodoInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  addTodo();
                }
              }}
              onMouseDown={async () => {
                pointerInsideOverlayRef.current = true;
                armInteractionGrace();
                await setOverlayInputMode(true, 'input-mousedown');
                await setOverlayIgnore(false, 'input-mousedown');
              }}
              onFocus={async () => {
                clearBlurIntent();
                setIsFocused(true);
                isFocusedRef.current = true;
                pointerInsideOverlayRef.current = true;
                syncDebugFlags();
                await setOverlayInputMode(true, 'input-focus');
                await setOverlayIgnore(false, 'input-focus');
              }}
              onBlur={async () => {
                if (suppressBlurRef.current) {
                  suppressBlurRef.current = false;
                  clearBlurIntent();
                  return;
                }

                const blurIntent = getBlurIntent();
                clearBlurIntent();

                setIsFocused(false);
                isFocusedRef.current = false;
                syncDebugFlags();

                if (blurIntent === 'transient' || isTransientControlRef.current) {
                  return;
                }

                if (blurIntent === 'drag' || blurIntent === 'overlay') {
                  pointerInsideOverlayRef.current = true;
                  await setOverlayInputMode(false, `input-blur:${blurIntent}`);
                  await setOverlayIgnore(false, `input-blur:${blurIntent}`);
                  return;
                }

                pointerInsideOverlayRef.current = false;
                await setOverlayInputMode(false, 'input-blur');
                await setOverlayIgnore(true, 'input-blur');
                await window.overlayAPI.focusLastTarget();
              }}
              style={{
                width: '100%',
                padding: '8px 10px',
                borderRadius: 6,
                border: `1px solid ${isFocused ? '#ff5c5c' : '#555'}`,
                background: '#1c1c1c',
                color: '#fff',
                outline: 'none',
              }}
            />
          </div>
        </Draggable>

        <Draggable
          key={`panel2-${dragResetKey}`}
          bounds="parent"
          grid={[10, 10]}
          handle=".drag-handle-2"
          position={panel2Pos}
          onStart={handleDragStart}
          onDrag={(_event, data) => {
            setPanel2PosSafe({ x: data.x, y: data.y });
            refreshRects();
          }}
          onStop={async (_event, data) => {
            setPanel2PosSafe({ x: data.x, y: data.y });
            await handleDragStop();
          }}
        >
          <div ref={panel2Ref} style={panel2Style}>
            <div aria-hidden="true" data-stratum-id="panel2" style={hitZoneStyle} />

            <div
              className="drag-handle-2"
              style={{
                cursor: 'move',
                height: 14,
                marginBottom: 8,
                borderRadius: 6,
                background: 'rgba(255,255,255,0.12)',
                userSelect: 'none',
              }}
            />

            <div style={{ fontWeight: 600, marginBottom: 8 }}>
              Tasks
            </div>

            {todos.length === 0 && (
              <div style={{ fontSize: 12, opacity: 0.7 }}>
                No tasks yet.
              </div>
            )}
            {todos.map((todo) => (
              <div
                key={todo.id}
                role="checkbox"
                aria-checked={todo.done}
                data-overlay-control="transient"
                onPointerDown={(event) => {
                  if (event.button !== 0) return;
                  void beginTransientControlInteraction();
                }}
                onClick={() => {
                  handleTransientTodoToggle(todo.id);
                }}
                onPointerCancel={() => {
                  void endTransientControlInteraction();
                }}
                style={{
                  display: 'flex',
                  gap: 8,
                  marginBottom: 6,
                  alignItems: 'center',
                  cursor: 'pointer',
                  userSelect: 'none',
                }}
              >
                <div
                  aria-hidden="true"
                  style={{
                    width: 16,
                    height: 16,
                    borderRadius: 4,
                    border: `1px solid ${todo.done ? '#ff7a7a' : '#888'}`,
                    background: todo.done ? 'rgba(255, 92, 92, 0.22)' : 'rgba(255,255,255,0.06)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: '#fff',
                    fontSize: 11,
                    lineHeight: 1,
                    flex: '0 0 auto',
                  }}
                >
                  {todo.done ? '✓' : ''}
                </div>
                <span style={{ opacity: todo.done ? 0.6 : 1, textDecoration: todo.done ? 'line-through' : 'none' }}>
                  {todo.text}
                </span>
              </div>
            ))}
          </div>
        </Draggable>
      </div>
    </div>
  );
};

export default GameOverlay;
