- data-stratum-id attribute 존재하면 "UI"는 상호작용하지 않는다.

# 프로젝트의 목적

- 이 프로젝트는 프로그램 실행시 오버레이를 띄워주게 하는 라이브러리입니다.
- 사용자는 손쉽게 processTracking 함수만을 호출해서 프로그램의 프로세스를 트래킹하여 인게임 오버레이를 띄워줍니다.
- 라이브러리는 ESM, CJS를 지원해야 합니다.
- 현재는 **Windows와 macOS**를 지원합니다. Windows 창 추적(`ch-overlay`)과 DXGI 색상 캡처(`dxgi-color-node`)는 Win32 API에 의존합니다. macOS 창 추적은 System Events/Accessibility 기반 adapter를 사용하고, 색상 캡처는 ScreenCaptureKit helper backend를 사용합니다. Linux에서는 런타임이 크래시 없이 추적/색상 기능만 비활성화합니다.
- macOS 권한은 창 추적에 Accessibility, 색상 캡처에 Screen Recording이 필요합니다. 리눅스는 지원 대상이 아닙니다.
- 메모리 접근 없이 순수 Win32 API(혹은 그 이상)만 사용합니다

아래와 같이 사용합니다.

```typescript
import { processTracking } from "the-overlay"; // 혹은 const { processTracking } = require('"the-overlay');

processTracking({
  envPath,
  renderer: {
    devServerUrl: 'http://localhost:3000',
    distIndexPath: path.join(__dirname, '..', 'dist', 'index.html'),
    controlRoute: 'main',
    overlayRoute: 'overlay',
  },
  targets: [
    { name: '메모장', mode: 'contains' },
    { name: '마비노기 모바일', mode: 'exact' },
    { name: 'MapleStory', mode: 'exact' },
    { name: 'Brood War', mode: 'exact' },
  ],
}).catch((error) => {
  console.error('[CH-OVERLAY] Failed to start overlay runtime:', error);
  process.exitCode = 1;
});
```

# RUST Guideline

See `.rust-skills/AGENTS.md` for Rust development guidelines.
