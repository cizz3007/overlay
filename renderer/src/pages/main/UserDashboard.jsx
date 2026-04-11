import React, { useEffect, useMemo, useRef, useState } from 'react';

const exampleImageSrc = new URL('../../../../example.png', import.meta.url).href;

const SAMPLE_POINTS = [
  { label: 'P1', x: 10, y: 10 },
  { label: 'P2', x: 100, y: 100 },
  { label: 'P3', x: 316, y: 305 },
  { label: 'P4', x: 475, y: 152 },
  { label: 'P5', x: 613, y: 590 },
];

const AVERAGE_REGION = {
  x: 300,
  y: 280,
  width: 24,
  height: 24,
};

const DEFAULT_WINDOW_SIZE = {
  width: 1220,
  height: 980,
};

const toHex = ({ r, g, b }) => `#${[r, g, b].map((value) => value.toString(16).padStart(2, '0')).join('').toUpperCase()}`;

const toColor = (data) => ({
  r: data[0],
  g: data[1],
  b: data[2],
  a: data[3],
  hex: toHex({ r: data[0], g: data[1], b: data[2] }),
});

const colorsEqual = (left, right) => (
  left.r === right.r &&
  left.g === right.g &&
  left.b === right.b &&
  left.a === right.a
);

const averageColorFromImageData = (data) => {
  let r = 0;
  let g = 0;
  let b = 0;
  let a = 0;
  const count = data.length / 4;

  for (let index = 0; index < data.length; index += 4) {
    r += data[index];
    g += data[index + 1];
    b += data[index + 2];
    a += data[index + 3];
  }

  return {
    r: Math.round(r / count),
    g: Math.round(g / count),
    b: Math.round(b / count),
    a: Math.round(a / count),
    hex: toHex({
      r: Math.round(r / count),
      g: Math.round(g / count),
      b: Math.round(b / count),
    }),
  };
};

const swatchStyle = (color) => ({
  width: 18,
  height: 18,
  borderRadius: 5,
  border: '1px solid rgba(255,255,255,0.18)',
  background: `rgba(${color.r}, ${color.g}, ${color.b}, ${Math.max(color.a, 32) / 255})`,
  boxShadow: 'inset 0 0 0 1px rgba(0,0,0,0.15)',
});

const UserDashboard = () => {
  const imageRef = useRef(null);
  const autoRunRef = useRef(false);

  const [nativeReady, setNativeReady] = useState(false);
  const [displays, setDisplays] = useState([]);
  const [imageReady, setImageReady] = useState(false);
  const [imageInfo, setImageInfo] = useState(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [pointResults, setPointResults] = useState([]);
  const [averageResult, setAverageResult] = useState(null);

  useEffect(() => {
    let cancelled = false;

    const bootstrap = async () => {
      try {
        await window.overlayAPI?.window?.setContentSize?.(DEFAULT_WINDOW_SIZE);
      } catch (resizeError) {
        console.warn('[DXGI-TEST] Failed to resize control window:', resizeError);
      }

      try {
        const ready = await window.overlayAPI?.screenColor?.isReady?.();
        if (cancelled) {
          return;
        }

        setNativeReady(!!ready);
        if (ready) {
          const nextDisplays = await window.overlayAPI.screenColor.listDisplays();
          if (!cancelled) {
            setDisplays(Array.isArray(nextDisplays) ? nextDisplays : []);
          }
        }
      } catch (bootstrapError) {
        if (!cancelled) {
          setError(bootstrapError?.message || String(bootstrapError));
        }
      }
    };

    bootstrap();

    return () => {
      cancelled = true;
    };
  }, []);

  const getCanvasContext = () => {
    const image = imageRef.current;
    if (!image || !image.complete) {
      throw new Error('example.png is not ready yet.');
    }

    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) {
      throw new Error('Canvas 2D context is unavailable.');
    }

    context.drawImage(image, 0, 0);
    return context;
  };

  const waitForPaint = () => new Promise((resolve) => {
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(resolve);
    });
  });

  const runDxgiTest = async () => {
    if (!window.overlayAPI?.screenColor?.sampleClientPoint) {
      setError('preload bridge is missing screenColor.sampleClientPoint');
      return;
    }

    setRunning(true);
    setError('');

    try {
      await waitForPaint();

      const imageElement = imageRef.current;
      if (!imageElement) {
        throw new Error('example.png element is missing.');
      }

      const context = getCanvasContext();
      const imageRect = imageElement.getBoundingClientRect();

      const nextPointResults = [];
      for (const point of SAMPLE_POINTS) {
        const expected = toColor(context.getImageData(point.x, point.y, 1, 1).data);
        const clientPoint = {
          x: imageRect.left + point.x,
          y: imageRect.top + point.y,
        };
        const sampled = await window.overlayAPI.screenColor.sampleClientPoint(clientPoint);
        nextPointResults.push({
          ...point,
          clientPoint: {
            x: Math.round(clientPoint.x),
            y: Math.round(clientPoint.y),
          },
          screenPoint: sampled.screenPoint,
          expected,
          sampled: sampled.color,
          match: colorsEqual(expected, sampled.color),
        });
      }

      const expectedAverage = averageColorFromImageData(
        context.getImageData(
          AVERAGE_REGION.x,
          AVERAGE_REGION.y,
          AVERAGE_REGION.width,
          AVERAGE_REGION.height,
        ).data,
      );
      const averageSample = await window.overlayAPI.screenColor.sampleClientAverageColor({
        x: imageRect.left + AVERAGE_REGION.x,
        y: imageRect.top + AVERAGE_REGION.y,
        width: AVERAGE_REGION.width,
        height: AVERAGE_REGION.height,
      });

      setPointResults(nextPointResults);
      setAverageResult({
        region: AVERAGE_REGION,
        expected: expectedAverage,
        sampled: averageSample.color,
        screenRegion: averageSample.screenRegion,
        match: colorsEqual(expectedAverage, averageSample.color),
      });
    } catch (testError) {
      setError(testError?.message || String(testError));
    } finally {
      setRunning(false);
    }
  };

  const summary = useMemo(() => {
    const passedPoints = pointResults.filter((result) => result.match).length;
    const total = pointResults.length;
    const averagePassed = averageResult?.match ? 1 : 0;

    return {
      passed: passedPoints + averagePassed,
      total: total + (averageResult ? 1 : 0),
    };
  }, [averageResult, pointResults]);

  const handleImageLoad = async (event) => {
    const image = event.currentTarget;
    setImageReady(true);
    setImageInfo({
      naturalWidth: image.naturalWidth,
      naturalHeight: image.naturalHeight,
    });

    if (nativeReady && !autoRunRef.current) {
      autoRunRef.current = true;
      await runDxgiTest();
    }
  };

  useEffect(() => {
    if (nativeReady && imageReady && !autoRunRef.current) {
      autoRunRef.current = true;
      void runDxgiTest();
    }
  }, [imageReady, nativeReady]);

  return (
    <div
      style={{
        minHeight: '100vh',
        background: 'linear-gradient(180deg, #16181d 0%, #0f1116 100%)',
        color: '#f4f7fb',
        fontFamily: '"Segoe UI", "Noto Sans KR", sans-serif',
      }}
    >
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(720px, 1fr) 420px',
          gap: 24,
          padding: 24,
          alignItems: 'start',
        }}
      >
        <section
          style={{
            background: 'rgba(255,255,255,0.04)',
            border: '1px solid rgba(255,255,255,0.08)',
            borderRadius: 20,
            padding: 20,
            boxShadow: '0 24px 60px rgba(0,0,0,0.28)',
          }}
        >
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 16,
              marginBottom: 18,
            }}
          >
            <div>
              <div style={{ fontSize: 12, letterSpacing: '0.12em', textTransform: 'uppercase', color: '#89d1ff' }}>
                DXGI Validation
              </div>
              <h2 style={{ margin: '8px 0 4px', fontSize: 28, fontWeight: 700 }}>
                example.png On-Screen Pixel Test
              </h2>
              <div style={{ color: 'rgba(244,247,251,0.72)', fontSize: 14 }}>
                이미지 원본 픽셀과 Electron 창의 DXGI 샘플 결과를 같은 좌표에서 비교합니다.
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                autoRunRef.current = true;
                void runDxgiTest();
              }}
              disabled={!nativeReady || !imageReady || running}
              style={{
                border: 0,
                borderRadius: 12,
                padding: '12px 16px',
                minWidth: 148,
                background: running ? '#6b7280' : '#7ae582',
                color: '#112013',
                fontWeight: 700,
                cursor: !nativeReady || !imageReady || running ? 'not-allowed' : 'pointer',
              }}
            >
              {running ? 'Sampling...' : 'Run Test'}
            </button>
          </div>

          <div
            style={{
              display: 'inline-block',
              position: 'relative',
              padding: 14,
              background: 'rgba(0,0,0,0.28)',
              borderRadius: 18,
              border: '1px solid rgba(255,255,255,0.08)',
            }}
          >
            <img
              ref={imageRef}
              src={exampleImageSrc}
              alt="DXGI validation target"
              onLoad={handleImageLoad}
              style={{
                display: 'block',
                width: 'auto',
                height: 'auto',
                maxWidth: '100%',
                borderRadius: 12,
                imageRendering: 'auto',
              }}
            />

            {SAMPLE_POINTS.map((point) => (
              <div
                key={point.label}
                style={{
                  position: 'absolute',
                  left: 14 + point.x - 8,
                  top: 14 + point.y - 8,
                  width: 16,
                  height: 16,
                  borderRadius: 999,
                  background: 'rgba(255, 99, 71, 0.92)',
                  border: '2px solid white',
                  boxShadow: '0 0 0 4px rgba(255,99,71,0.2)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 9,
                  fontWeight: 700,
                  color: '#111',
                }}
                title={`${point.label} (${point.x}, ${point.y})`}
              >
                {point.label.slice(1)}
              </div>
            ))}

            <div
              style={{
                position: 'absolute',
                left: 14 + AVERAGE_REGION.x,
                top: 14 + AVERAGE_REGION.y,
                width: AVERAGE_REGION.width,
                height: AVERAGE_REGION.height,
                border: '2px solid #89d1ff',
                borderRadius: 8,
                boxShadow: '0 0 0 3px rgba(137,209,255,0.2)',
                pointerEvents: 'none',
              }}
              title={`Average ${AVERAGE_REGION.width}x${AVERAGE_REGION.height}`}
            />
          </div>
        </section>

        <aside
          style={{
            display: 'grid',
            gap: 16,
          }}
        >
          <section
            style={{
              background: 'rgba(255,255,255,0.04)',
              border: '1px solid rgba(255,255,255,0.08)',
              borderRadius: 20,
              padding: 18,
            }}
          >
            <div style={{ display: 'grid', gap: 10, fontSize: 14 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                <span>DXGI addon</span>
                <strong style={{ color: nativeReady ? '#7ae582' : '#ff8a8a' }}>
                  {nativeReady ? 'Ready' : 'Not Ready'}
                </strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                <span>Image</span>
                <strong>{imageInfo ? `${imageInfo.naturalWidth} x ${imageInfo.naturalHeight}` : 'Loading...'}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                <span>Display count</span>
                <strong>{displays.length}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                <span>Window DPR</span>
                <strong>{typeof window === 'undefined' ? '1' : (window.devicePixelRatio || 1).toFixed(2)}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                <span>Pass / Total</span>
                <strong>{summary.total > 0 ? `${summary.passed} / ${summary.total}` : '-'}</strong>
              </div>
            </div>
          </section>

          <section
            style={{
              background: 'rgba(255,255,255,0.04)',
              border: '1px solid rgba(255,255,255,0.08)',
              borderRadius: 20,
              padding: 18,
            }}
          >
            <div style={{ fontSize: 12, letterSpacing: '0.12em', textTransform: 'uppercase', color: '#89d1ff', marginBottom: 12 }}>
              Displays
            </div>
            <div style={{ display: 'grid', gap: 10 }}>
              {displays.map((display) => (
                <div
                  key={display.id}
                  style={{
                    borderRadius: 14,
                    padding: 12,
                    background: 'rgba(255,255,255,0.03)',
                    border: '1px solid rgba(255,255,255,0.06)',
                  }}
                >
                  <div style={{ fontWeight: 700, marginBottom: 6 }}>{display.name}</div>
                  <div style={{ fontSize: 13, color: 'rgba(244,247,251,0.72)' }}>
                    {display.left},{display.top} / {display.width}x{display.height}
                  </div>
                </div>
              ))}
              {displays.length === 0 && (
                <div style={{ color: 'rgba(244,247,251,0.6)', fontSize: 13 }}>
                  No display metadata loaded.
                </div>
              )}
            </div>
          </section>

          <section
            style={{
              background: 'rgba(255,255,255,0.04)',
              border: '1px solid rgba(255,255,255,0.08)',
              borderRadius: 20,
              padding: 18,
            }}
          >
            <div style={{ fontSize: 12, letterSpacing: '0.12em', textTransform: 'uppercase', color: '#89d1ff', marginBottom: 12 }}>
              Point Results
            </div>

            <div style={{ display: 'grid', gap: 10 }}>
              {pointResults.map((result) => (
                <div
                  key={result.label}
                  style={{
                    borderRadius: 14,
                    padding: 12,
                    background: result.match ? 'rgba(122,229,130,0.12)' : 'rgba(255,94,98,0.12)',
                    border: `1px solid ${result.match ? 'rgba(122,229,130,0.26)' : 'rgba(255,94,98,0.24)'}`,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginBottom: 8 }}>
                    <strong>{result.label}</strong>
                    <strong style={{ color: result.match ? '#7ae582' : '#ff8a8a' }}>
                      {result.match ? 'MATCH' : 'MISMATCH'}
                    </strong>
                  </div>
                  <div style={{ fontSize: 12, color: 'rgba(244,247,251,0.74)', marginBottom: 8 }}>
                    img({result.x}, {result.y}) / screen({result.screenPoint.x}, {result.screenPoint.y})
                  </div>
                  <div style={{ display: 'grid', gap: 6, fontSize: 13 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={swatchStyle(result.expected)} />
                      <span>Expected {result.expected.hex} / rgba({result.expected.r}, {result.expected.g}, {result.expected.b}, {result.expected.a})</span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={swatchStyle(result.sampled)} />
                      <span>Sampled {result.sampled.hex} / rgba({result.sampled.r}, {result.sampled.g}, {result.sampled.b}, {result.sampled.a})</span>
                    </div>
                  </div>
                </div>
              ))}

              {pointResults.length === 0 && (
                <div style={{ color: 'rgba(244,247,251,0.6)', fontSize: 13 }}>
                  Test has not produced point samples yet.
                </div>
              )}
            </div>
          </section>

          <section
            style={{
              background: 'rgba(255,255,255,0.04)',
              border: '1px solid rgba(255,255,255,0.08)',
              borderRadius: 20,
              padding: 18,
            }}
          >
            <div style={{ fontSize: 12, letterSpacing: '0.12em', textTransform: 'uppercase', color: '#89d1ff', marginBottom: 12 }}>
              Average Region
            </div>

            {averageResult ? (
              <div
                style={{
                  borderRadius: 14,
                  padding: 12,
                  background: averageResult.match ? 'rgba(122,229,130,0.12)' : 'rgba(255,94,98,0.12)',
                  border: `1px solid ${averageResult.match ? 'rgba(122,229,130,0.26)' : 'rgba(255,94,98,0.24)'}`,
                  display: 'grid',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                  <strong>{AVERAGE_REGION.width}x{AVERAGE_REGION.height} average</strong>
                  <strong style={{ color: averageResult.match ? '#7ae582' : '#ff8a8a' }}>
                    {averageResult.match ? 'MATCH' : 'MISMATCH'}
                  </strong>
                </div>
                <div style={{ fontSize: 12, color: 'rgba(244,247,251,0.74)' }}>
                  img({AVERAGE_REGION.x}, {AVERAGE_REGION.y}, {AVERAGE_REGION.width}, {AVERAGE_REGION.height}) / screen({averageResult.screenRegion.x}, {averageResult.screenRegion.y}, {averageResult.screenRegion.width}, {averageResult.screenRegion.height})
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                  <span style={swatchStyle(averageResult.expected)} />
                  <span>Expected {averageResult.expected.hex}</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                  <span style={swatchStyle(averageResult.sampled)} />
                  <span>Sampled {averageResult.sampled.hex}</span>
                </div>
              </div>
            ) : (
              <div style={{ color: 'rgba(244,247,251,0.6)', fontSize: 13 }}>
                Average region has not been sampled yet.
              </div>
            )}
          </section>

          {error && (
            <section
              style={{
                background: 'rgba(255,94,98,0.12)',
                border: '1px solid rgba(255,94,98,0.24)',
                borderRadius: 16,
                padding: 16,
                color: '#ffd7d8',
                fontSize: 13,
                whiteSpace: 'pre-wrap',
              }}
            >
              {error}
            </section>
          )}
        </aside>
      </div>
    </div>
  );
};

export default UserDashboard;
