
- data-stratum-id attribute 존재하면 "UI"는 상호작용하지 않는다.



# 프로젝트의 목적
- 이 프로젝트는 프로그램 실행시 오버레이를 띄워주게 하는 라이브러리입니다.
- 사용자는 손쉽게 processTracking 함수만을 호출해서 프로그램의 프로세스를 트래킹하여 인게임 오버레이를 띄워줍니다. 
- 라이브러리는 ESM, CJS를 지원해야 합니다.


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
