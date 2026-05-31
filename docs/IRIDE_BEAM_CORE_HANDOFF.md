# Iride Beam Core 조율 핸드오프

> 작성일: 2026-05-31
> 작성: IRIDE 앱 레이어
> 대상: the-overlay Core 개발자 / 다운로드커뮤니티 웹사이트 담당자
>
> IRIDE 기준 브랜치: `hyeondori` (`c952ccd`)
> Core 확인 기준: `examples2` `main` (`cf4242a`)

## 0. 요약

Beam 편입의 UI/UX 작업은 대부분 IRIDE 앱 레이어에서 선행할 수 있다.
다만 아래 두 항목은 Core 확인 또는 Core 작업 여부 결정이 필요하다.

1. DRM OTT 지원 전략
   - Beam 프리셋에 포함하려는 OTT 서비스가 Widevine DRM을 요구한다.
   - 현재 Core repo 기준으로는 표준 `electron` 패키지를 사용하며, ECS/castLabs 설정은 확인되지 않는다.
   - OTT를 MVP 핵심 기능으로 둘지, 비 DRM 라이브/공략 프리셋으로 시작할지 결정이 필요하다.

2. Beam 가시성 정책 분리
   - 기본 Core visibility 모델은 `controlled` 모드에서 `userIntent && (targetActive || runtimeWindowActive)`일 때만 overlay를 표시한다.
   - 기본값은 기존처럼 조건이 false가 되면 `overlayWindow.hide()`를 호출한다.
   - Beam처럼 같은 `overlayWindow` 내부에서 별도 webview를 유지해야 하는 앱은 `visibility.inactiveWindowBehavior: 'keep-window-visible'` 옵션으로 window 유지 정책을 opt-in할 수 있다.

Core 회신 없이 선행 가능한 작업은 Beam 명칭 롤아웃, Alt+B 전환, 대시보드 탭 구조, capability 분기, 비 DRM 프리셋 구성이다.

## 1. DRM OTT 지원 여부

### 확정 사실

| 구분 | 확인 내용 |
| --- | --- |
| Core package | `package.json`은 `electron: ^28.0.0`과 `electron-builder: ^24.9.0`을 사용한다. |
| Core lockfile | `yarn.lock` 기준 설치 버전은 `electron@28.3.3`이다. |
| 배포 라이브러리 | 생성 패키지는 Electron을 번들하지 않고 `peerDependencies.electron: >=28`을 요구한다. |
| ECS 흔적 | `castlabs`, `electron-releases`, Widevine provisioning 관련 설정은 현재 Core repo에서 확인되지 않는다. |
| 빌드 설정 | `scripts/electron-builder-config.cjs`는 일반 electron-builder Windows 설정만 포함한다. |

### IRIDE 앱 레이어 관측

| 항목 | 내용 |
| --- | --- |
| 런타임 생성 | `createOverlayRuntime()` / `processTracking()` 사용 |
| IRIDE Electron 버전 | 앱 checkout 기준 별도 확인 필요. 초안의 `41.2.1`은 Core repo 기준값이 아니다. |
| DRM 서비스 등록 | IRIDE allowlist에는 이미 포함된 것으로 관측 |
| autoplay 설정 | IRIDE 앱 레이어에 존재 |
| Widevine 검증 코드 | 아직 확인되지 않음 |

### 가설

현재 IRIDE가 표준 Electron을 사용 중이라면 Netflix, Disney+, TVING, Wavve, 쿠팡플레이 같은 DRM OTT의 실제 재생은 실패할 가능성이 높다.
로그인, 목록 표시, 비 DRM 영상 재생 가능 여부와 DRM 본편 재생 가능 여부는 분리해서 검증해야 한다.

### Core 확인 요청

1. IRIDE packaged runtime이 표준 Electron인지, castLabs ECS인지 확인한다.
2. 표준 Electron이면 ECS 전환 의향과 예상 공수를 판단한다.
3. ECS 전환을 하지 않는다면 MVP에서 DRM OTT를 제외해도 되는지 결정한다.

### 검증 순서

1. 빌드 파이프라인 확인
   - `electron` 패키지 사용 여부
   - `castlabs/electron-releases` 또는 mirror 설정 여부
   - `electron-builder` 설정

2. 런타임 버전 확인

```js
console.log(process.versions.electron, process.versions.chrome);
```

3. Widevine 직접 확인

```js
navigator.requestMediaKeySystemAccess('com.widevine.alpha', [
  {
    initDataTypes: ['cenc'],
    videoCapabilities: [
      {
        contentType: 'video/mp4;codecs="avc1.42E01E"',
      },
    ],
  },
]);
```

### 결정 의존성

| 결정 | Beam 범위 |
| --- | --- |
| ECS 사용 가능 | OTT를 Beam 핵심 기능으로 노출 |
| ECS 미사용 | YouTube, 치지직, SOOP, DCInside, ArcaLive 중심으로 MVP 출시 |

ECS 전환 시에는 electron-builder 설정, castLabs 릴리스 연동, VMP 서명, native addon ABI, 코드서명, 라이선스 검토가 함께 필요하다.

## 2. Beam 가시성 정책 분리

### 확정 사실

Core runtime은 두 개의 `BrowserWindow`를 만든다.

```text
controlWindow
overlayWindow
```

`controlled` visibility의 기본 표시 조건은 다음과 같다.

```text
visible =
  userIntent &&
  (targetActive || runtimeWindowActive)
```

기본값에서는 조건이 false가 되면 Core가 실제로 `overlayWindow.hide()`를 호출한다.
Beam이 `overlayWindow` 내부 webview라면 기본값에서는 Prism과 같은 lifecycle을 상속한다.

### 문제

Prism은 대상 게임의 포커스 상태와 강하게 결합되어 있으므로 현재 정책이 적절하다.
Beam은 자동전투, 공략 확인, 영상/라이브 시청이 핵심이므로 게임 포커스 해제 후에도 유지되어야 한다.

### 경로 A: 앱 레이어 우회

조건:

- Core가 `overlayWindow`를 실제 hide하지 않아야 한다.
- Prism 영역만 opacity, DOM 상태, pointer policy로 soft-hide할 수 있어야 한다.

기본 Core 구현은 `overlayWindow.hide()`를 사용하므로 앱 레이어만으로 이 경로를 안정적으로 보장하기 어렵다.
다만 `visibility.inactiveWindowBehavior: 'keep-window-visible'`을 사용하면 Core가 실제 window를 유지하고, renderer는 `contentVisible`, `targetActive`, `runtimeWindowActive`를 기준으로 Prism DOM만 soft-hide할 수 있다.

### 경로 B: Core 지원

권장 후보는 둘 중 하나다.

1. Beam을 별도 `BrowserWindow` 또는 별도 surface로 분리한다.

```text
Prism Window
Beam Window
```

2. controlled visibility에 예외 정책을 추가한다.

```ts
visibility: {
  mode: 'controlled',
  inactiveWindowBehavior: 'keep-window-visible',
}
```

이 옵션은 실제 `overlayWindow` 유지까지만 담당한다.
Prism과 Beam이 같은 `overlayWindow` 안에서 서로 다른 표시 정책을 가져야 하므로, IRIDE renderer에서 Prism soft-hide와 입력 정책을 함께 적용해야 한다.

### 수용 기준

| 시나리오 | 기대 결과 |
| --- | --- |
| Beam ON 후 게임 Alt-Tab | Beam 유지 |
| Prism ON 후 게임 Alt-Tab | Prism은 기존 정책대로 숨김 |
| Beam 표시 중 입력 | click-through/input capture 회귀 없음 |
| Prism scan/marker 표시 | Beam과 겹쳐도 Prism 우선 표시 가능 |

## 3. Z-order 정책

### IRIDE 앱 레이어 관측

| Layer | 현재 우선순위 |
| --- | --- |
| Prism canvas/mask/marker | `z-index` 4~7 |
| Beam | `z-index` 18 |
| Control panel | `z-index` 9997+ |

현재 구조에서는 Beam이 Prism 위에 표시된다.

### 요구사항

Prism의 scan mask, marker, 결과 표시가 Beam 위에 보여야 한다.

```text
Prism
Beam
```

### Core 확인 요청

Beam을 별도 surface로 분리할 경우 Core가 다음 합성 순서를 보장할 수 있는지 확인이 필요하다.

```text
Prism Surface
Beam Surface
```

같은 `overlayWindow` 내부 DOM이라면 IRIDE 앱 레이어에서 임시 z-order 조정이 가능하다.
별도 `BrowserWindow` 구조라면 OS window z-order와 click-through 정책이 함께 검증되어야 한다.

## 4. 공략 사이트 추가

### 앱 레이어 변경 예정

- DC 에반 갤러리
- 아카라이브 모비챈

예상 수정 위치:

- `shared/in-game-browser-catalog.js`
- `renderer/.../inGameBrowserData.js`

### Core repo 기준 사실

현재 `examples2` Core repo에는 `registerWebviewPolicy`, `will-attach-webview`, OAuth 예외, popup/redirect allowlist 정책이 없다.
따라서 위 사이트 추가의 직접 충돌 여부는 IRIDE 앱 repo의 webview policy 기준으로 확인해야 한다.

### Core 확인 요청

IRIDE 앱 정책에서 다음 항목과 충돌이 없는지 확인한다.

- `registerWebviewPolicy`
- OAuth 예외 처리
- popup 정책
- redirect 정책
- CSP의 `frame-src`, `child-src`, `connect-src`

특별한 충돌이 없다면 Core 작업은 필요하지 않다.

## 5. 웹사이트 활용

Beam은 Prism보다 진입 장벽이 낮은 신규 유입 메시지로 사용할 수 있다.

예시:

- 게임 위에서 YouTube 시청
- 게임 위에서 치지직/SOOP 시청
- 게임 위에서 공략 사이트 확인

다만 웹사이트 노출 문구와 다운로드커뮤니티 랜딩 반영은 Core runtime 결정과 분리해 추후 별도 조율하는 것이 안전하다.

## 6. Core 회신 요청

1. IRIDE packaged runtime은 표준 Electron인가, castLabs ECS인가?
2. ECS 미사용이면 전환 의향과 예상 공수는 어느 정도인가?
3. Beam 가시성 분리가 앱 레이어만으로 가능한가?
4. Core 지원이 필요하다면 BrowserWindow 분리와 visibility 예외 플래그 중 어느 방향이 맞는가?
5. surface 분리 시 Prism 우선 합성이 가능한가?
6. DCInside / ArcaLive 추가가 IRIDE webview policy와 충돌하지 않는가?
7. Beam 관련 웹사이트 노출은 runtime 결정 이후 별도 조율로 진행해도 되는가?

## 7. IRIDE 선행 가능 항목

Core 회신과 무관하게 진행 가능:

- Beam 명칭 롤아웃
- Alt+B 단축키 전환
- Alt+6 제거
- Prism / Beam 탭 구조
- capability 기반 분기 (`canBeam`)
- 라이브 프리셋 구성
  - YouTube
  - 치지직
  - SOOP
- 공략 프리셋 구성
  - DC 에반 갤러리
  - 아카라이브 모비챈
- 같은 `overlayWindow` 내부 DOM 기준 임시 z-order 조정

## 결론

Core 의사결정이 필요한 항목은 두 가지다.

1. DRM OTT 지원 전략
2. Beam 가시성 정책 분리 방식

나머지 Beam UI/UX, 단축키, 대시보드 구조, 비 DRM 프리셋 작업은 IRIDE 앱 레이어에서 독립적으로 진행 가능하다.
