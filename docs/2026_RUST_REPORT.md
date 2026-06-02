# 2026년 Rust 벤치마킹과 성능 회귀 테스트 실무 보고서

## 경영진 요약

2026년 시점의 Rust 성능 검증에서 가장 중요한 변화는, **stable Rust에서 전통적인 libtest `#[bench]` 경로를 기본 선택으로 보지 않는 것**입니다. Cargo와 rustc 문서는 오래전부터 `#[bench]`를 nightly 전용 불안정 기능으로 분류해 왔고, Rust 1.88.0 릴리스 노트는 `#![feature(custom_test_frameworks)]` 없이 `#[bench]`를 쓰는 경우 하드 에러가 된다고 명시합니다. 따라서 실무의 기본 조합은 `cargo bench` 자체보다도, `harness = false` 기반의 **Criterion.rs / Divan / Iai-Callgrind** 같은 외부 하네스를 명시적으로 선택하는 방식입니다. citeturn13view0turn13view1turn27view0turn28view0

도구 선택은 “하나로 통일”하는 것보다 **측정 대상별로 계층화**하는 편이 더 정확합니다. 함수·메서드 단위의 미세 시간 변화는 Criterion.rs나 Divan이 적합하고, 가상화된 CI에서 재현 가능한 미세 회귀 검출은 Valgrind/Callgrind 기반의 Iai-Callgrind나 시뮬레이션 계열 도구가 더 안정적입니다. 반대로 파일 I/O, 네트워크, syscall, 병렬성 효과를 포함하는 거시 벤치마크는 실제 wall-clock을 측정하는 도구와 **고정된 하드웨어**가 필요합니다. Criterion은 통계 기반 wall-time 미세 벤치마크에 강하고, Iai-Callgrind는 CI 친화적 정밀도와 일관성에 강하며, CodSpeed의 walltime/simulation 분리는 거시·미시 워크로드를 분리 운영하는 데 유용합니다. citeturn17view5turn10search0turn31view0turn30view1turn30view2

통계 해석은 “단일 평균값 비교”가 아니라 **신뢰구간, p-value, noise threshold, 분산 원인 분석** 중심으로 가야 합니다. Criterion.rs는 수정 Tukey 방식의 이상치 분류, 선형 회귀, bootstrap 신뢰구간, 저장된 베이스라인과의 T-test 비교를 제공하고, 기본 noise threshold는 ±2%입니다. 즉, 실무의 회귀 판정은 “X ns 빨라졌다/느려졌다”보다 “신뢰구간이 유의하게 이동했고 noise threshold 밖으로 벗어났는가”로 보는 것이 맞습니다. citeturn17view0turn17view1

재현성은 프레임워크보다 **환경 통제**가 더 크게 좌우합니다. GitHub-hosted runner는 새 VM 기반이며 `-latest` 이미지도 벤더의 최신 OS와 완전히 동일하지 않을 수 있으므로, 성능 기준선은 self-hosted 또는 bare-metal에 두는 것이 안전합니다. Linux에서는 CPU affinity 고정(`taskset`), governor 고정, 병렬 벤치 프로세스 억제, toolchain/dependency pinning이 핵심입니다. 이 때문에 correctness CI와 performance CI를 분리하는 운영 모델이 가장 현실적입니다. citeturn14view1turn14view2turn16view5turn36search1turn30view0turn37view3

비동기 Rust에서는 `tracing` 계측과 `tokio-console`을 함께 쓰는 흐름이 표준적입니다. Tokio 문서상 `tokio-console`은 태스크·리소스·오퍼레이션의 상세 진단 데이터를 제공하며, 현재도 Tokio `tracing` 기능과 `tokio_unstable` 빌드 설정이 요구됩니다. 또한 `spawn_blocking`은 **짧고 bounded한 blocking 작업**에만 적합하고, 장기 실행 blocking 루프는 dedicated thread가 권장됩니다. citeturn18view0turn18view1turn19view0turn19view1turn18view3

마지막으로, **공식적인 “Rust 2026 Edition”은 2026-06-03 기준으로 지정되어 있지 않습니다**. 공식 Edition Guide가 가리키는 최신 edition은 Rust 2024이며, 2026과 관련된 것은 프로젝트 목표와 릴리스 진화이지 “2026 edition” 자체는 아닙니다. 따라서 본 보고서의 “Rust 2026 변화”는 2025–2026 안정 릴리스와 도구 생태계 변화로 해석합니다. citeturn29search0turn29search4turn29search9

## 가정과 범위

이 보고서는 2026-06-03 Asia/Seoul 시점을 기준으로, **Rust 성능 측정과 회귀 검출의 실무 운영**에 초점을 둡니다. 언어 기능 전체가 아니라, 벤치마킹 하네스, 통계 해석, 프로파일링, CI 운영, 베이스라인 관리, 비동기 런타임 진단, 그리고 코드 수준의 성능 패턴과 안티패턴을 다룹니다. 최신 1차 자료는 공식 Rust 문서, RFC, crate 문서, 유지보수 저장소 문서, CI 공급자 공식 문서를 우선했습니다. citeturn13view0turn17view5turn31view0turn35view0turn13view5turn13view6

본 보고서의 몇 가지 실무 권고는 **공식 표준**이 아니라 **도구 기본값과 문서화된 분산 특성에 근거한 정책 제안**입니다. 특히 회귀 임계치, 권장 CI 분리 전략, 채택 타임라인은 공식 Rust 표준이 아니라 운영 권고입니다. 반면, `#[bench]`의 불안정성, Criterion의 통계 방식, Iai-Callgrind의 CI 적합성, GitHub-hosted runner의 특성, Tokio Console의 설정 요구사항은 문서화된 사실입니다. citeturn27view0turn17view0turn31view0turn14view1turn19view0

또한 공식적으로 “정답인 테스트/벤치마크 매트릭스”는 없습니다. GitHub Actions, GitLab CI, Buildkite 모두 매트릭스·job variation 기능을 제공하지만, **어느 OS/CPU/toolchain 조합을 반드시 써야 한다**는 Rust 프로젝트 차원의 규정은 발견되지 않았습니다. 그래서 아래 매트릭스는 “정확성 검증은 넓게, 성능 검증은 좁고 고정되게”라는 원칙에 맞춘 권고안입니다. citeturn13view4turn14view3turn14view0

## 도구 지형도와 선택 기준

실무에서는 도구를 “벤치마크 실행기”와 “프로파일러/관측기”로 분리해서 보는 것이 좋습니다. `cargo bench`는 Cargo 엔트리포인트일 뿐이며, 실제로는 libtest 불안정 벤치 혹은 `harness = false` 커스텀 하네스를 실행합니다. stable Rust에서 주력으로 써야 할 것은 통계형 하네스(Criterion, Divan), 결정적 CI 하네스(Iai-Callgrind), 샘플링/카운터 프로파일러(perf, flamegraph), async 런타임 진단(tokio-console)입니다. citeturn13view0turn17view5turn10search0turn31view0turn21view2turn18view0

아래 표는 2026년 실무에서 자주 쓰는 도구를 용도별로 비교한 것입니다.

| 도구 | 주 용도 | 기본 측정값 | 강점 | 약점 | 권장 위치 | 근거 |
|---|---|---|---|---|---|---|
| `cargo bench` | 벤치 엔트리포인트 | 하네스에 따라 다름 | Cargo 통합, `harness=false` 커스텀 실행 가능 | libtest `#[bench]` 자체는 unstable/nightly | 실행 진입점 | citeturn13view0turn13view1turn27view0 |
| libtest `#[bench]` | 레거시 microbench | wall-time 반복 | rustc 내장 하네스 | nightly 전용, stable 기본 경로 아님 | 신규 도입 비추천 | citeturn13view1turn27view0turn28view0 |
| Criterion.rs 0.8.2 | 통계형 microbench | 기본 wall-clock, 확장 측정 가능 | bootstrap CI, p-value, noise threshold, plots, baselines | 바이너리 크레이트 직접 벤치 한계 | 로컬 개발 + 통계형 PR 회귀 | citeturn17view5turn17view6turn17view1turn17view3turn37view2 |
| `cargo-criterion` | Criterion 확장 실행기 | Criterion 기반 | JSON 출력, 더 많은 설정 | alpha 성격, baselines 미지원 | 파서/자동화가 필요한 실험적 CI | citeturn17view4 |
| Divan 0.1.21 | stable-friendly microbench | wall-time 샘플링 + counters | 간단한 API, sample/time/threads/counters 제공 | 통계 해석 생태계는 Criterion보다 익숙하지 않을 수 있음 | 개발자 친화 microbench | citeturn10search0turn10search2 |
| Iai-Callgrind 0.16.1 | 결정적 CI microbench / binary bench | 명령 수, 캐시/브랜치 계열 Valgrind 지표 | 정확·일관, 가상화 CI 적합, binary bench 지원, differential flamegraph | Valgrind 지원 플랫폼 제약, 실 wall-time 아님 | CI 게이트, 미세 회귀 탐지 | citeturn31view0turn37view0 |
| `perf` | Linux 샘플링/PMU 프로파일링 | PMU 이벤트, sample, CPU overhead | 하드웨어 카운터, `stat/record/report` 전반 | Linux 전용, 환경권한 필요 | 리눅스 병목 분석 | citeturn21view2turn21view3turn21view4 |
| `flamegraph` / Inferno | 핫패스 시각화 | folded stacks → SVG flamegraph | 빠른 hotspot 파악, perf/DTrace 연동 | 샘플링 품질은 원 profiler에 의존 | perf 이후 시각화 | citeturn21view0turn21view5turn20search5 |
| `tokio-console` | async 진단/실시간 관측 | task/resource/span telemetry | 태스크 지연, 리소스 대기, async 병목 가시화 | `tracing` + `tokio_unstable` 필요 | async 앱 개발/트리아지 | citeturn18view0turn18view1turn19view0turn19view1 |
| CodSpeed simulation/walltime | CI 보고·회귀 알림 | simulated CPU / bare-metal walltime | PR 상태체크, per-benchmark threshold, 시뮬레이션과 walltime 분리 | 외부 SaaS 의존, 기본 threshold 10%는 보수적 설정 필요 | SaaS 기반 PR 경고/대시보드 | citeturn30view1turn30view2turn14view6 |

미시 벤치마크와 거시 벤치마크도 분명히 구분해야 합니다. 함수·메서드·알고리즘 한 조각의 변화를 보고 싶다면 라이브러리 함수 수준의 microbench가 맞습니다. 이런 경우 Criterion, Divan, Iai-Callgrind의 library benchmarks가 적합합니다. 반대로 CLI 전체 실행, 서비스 엔드포인트, 파일·네트워크 I/O, 병렬성 효과를 보고 싶다면 binary benchmark나 외부 드라이버 기반 macrobench가 필요합니다. Criterion은 바이너리 크레이트를 직접 벤치마킹할 수 없다고 FAQ가 명시하며, Iai-Callgrind는 바이너리 벤치마크를 정식 지원합니다. CodSpeed walltime은 system call, file system, network I/O, 병렬성 효과를 포함한 실제 elapsed time 측정에 맞도록 설계되어 있습니다. citeturn37view2turn37view0turn37view3

실무적으로는 다음 같은 구성이 가장 안정적입니다. **로컬에서는 Criterion 또는 Divan으로 빠르게 microbench**, **CI에서는 Iai-Callgrind 또는 simulation 도구로 미세 회귀 게이팅**, **릴리스 직전이나 주기적 성능 검증 때는 self-hosted bare-metal에서 walltime macrobench**, **병목 분석이 필요하면 perf/flamegraph**, **async 서비스면 tracing + tokio-console**. 이 계층화를 하면 “회귀 검출”과 “원인 분석”을 같은 도구 하나에 억지로 맡기지 않아도 됩니다. citeturn17view1turn31view0turn21view2turn18view0

## 측정 설계와 통계 해석

Criterion.rs의 분석 모델은 2026년에도 여전히 가장 교육적이고 실무적인 기준점입니다. Criterion은 측정 샘플에 대해 수정 Tukey 방법으로 이상치를 분류하고, 반복 횟수 대 실행 시간 사이의 선형 회귀로 iteration time을 추정한 뒤, bootstrap resampling으로 신뢰구간을 계산합니다. 이전 실행과의 비교에서는 bootstrap 샘플 기반 T-test를 사용하며, 기본 noise threshold는 ±2%입니다. 또한 출력에는 R²가 포함되어 벤치마크가 반복마다 동일한 양의 일을 하는지 점검할 수 있습니다. citeturn17view0turn17view1

이 통계 모델이 의미하는 바는 단순합니다. **PR에서 ns 수치 하나만 보고 fail/pass를 정하지 말라**는 것입니다. 좋은 회귀 판정은 대체로 다음 네 단계를 따릅니다. 첫째, 신뢰구간이 충분히 좁은가. 둘째, 이전 baseline과의 차이가 p-value 기준으로 유의한가. 셋째, 그 차이가 noise threshold 밖인가. 넷째, 저변의 분산 원인이 환경인가 코드인가. Criterion이 “No change in performance detected”와 “Performance has regressed/improved”를 나눠 보여주는 이유가 바로 이것입니다. citeturn17view1

build 설정도 측정 설계의 일부입니다. Rust Performance Book은 빌드 설정만으로 런타임 성능이 크게 변할 수 있다고 강조하고, 프로파일링 시에는 `[profile.release] debug = "line-tables-only"`를 권장합니다. Cargo profile 문서는 `line-tables-only`가 백트레이스/파일·라인 수준의 최소 디버그 정보를 제공한다고 설명하고, rustc codegen 문서는 `codegen-units = 1`이 더 느린 빌드와 맞바꾸어 더 빠른 코드를 만들 수 있다고 설명합니다. 즉, **“릴리스 최적화 + 최소한의 라인 디버그 + 필요시 codegen-units=1/ThinLTO”**가 기본 출발점이 되어야 합니다. citeturn21view1turn23view0turn23view3turn16view2

PGO는 선택 사항이지만, 상한 성능을 검증할 때는 강력합니다. rustc book의 PGO 문서는 Cargo 워크플로에서 `RUSTFLAGS`로 계측/사용 플래그를 전달하고, build script에 불필요한 `.profraw`가 생기지 않도록 `--target`을 넘기며, `-Cprofile-generate`/`-Cprofile-use`에 **절대 경로**를 쓰는 것이 좋다고 권합니다. 즉, PGO는 “평소 회귀 CI”가 아니라 “릴리스 최적화 레인”에 두는 것이 적절합니다. citeturn23view1turn23view2

재현성을 좌우하는 것은 환경 통제입니다. GitHub 문서는 GitHub-hosted runner가 새 VM이며 `-latest` 이미지가 OS 벤더의 최신과 동일하지 않을 수 있다고 밝힙니다. Self-hosted runner 문서는 워크로드에 맞는 충분한 하드웨어 리소스를 갖춘 머신을 쓰라고 합니다. GitLab Runner 문서는 shell executor와 `concurrent = 1` 구성이 가장 단순한 격리 모델임을 설명하고, autoscaling 환경에서는 머신 타입별 성능 검증을 권장합니다. 성능 기준선이 중요한 job은 shared hosted runner가 아니라 **고정 큐/고정 머신**으로 분리해야 하는 이유입니다. citeturn14view1turn14view2turn14view4

Linux 커널과 유틸리티 문서는 CPU affinity와 주파수 정책 제어 수단을 제공합니다. `taskset`은 프로세스를 특정 CPU 집합에 묶을 수 있고, cpufreq 문서는 `performance` governor가 허용 범위 내 최고 주파수에 고정된다고 설명합니다. 반대로 `ondemand`는 부하에 따라 비정규적인 주파수 변동을 만들어 벤치마크에 노이즈를 유입시킬 수 있습니다. 따라서 walltime 벤치의 표준 운영은 **CPU pinning + governor 고정 + 단일 벤치 프로세스 + 백그라운드 부하 제거**입니다. citeturn16view5turn16view6turn36search1

아래 표는 실무에서 추천할 수 있는 회귀 임계치 정책입니다. 이는 공식 표준이 아니라, Criterion의 기본 ±2% noise threshold, CodSpeed의 기본 글로벌 10% threshold, Iai-Callgrind의 높은 정밀도를 바탕으로 정리한 **운영 권고안**입니다. citeturn17view1turn14view6turn31view0

| 워크로드 종류 | 주 측정법 | 권장 경고 임계치 | 권장 실패 임계치 | 비고 |
|---|---|---:|---:|---|
| 결정적 microbench | Iai-Callgrind / simulation | 0.5–1% | 1–2% | instruction/cache 변화는 walltime보다 작게 잡아도 됨 |
| 잘 통제된 bare-metal microbench | Criterion/Divan walltime | 1.5% | 3% | Criterion 기본 noise threshold(±2%)보다 약간 보수적 |
| 병렬/락 경쟁/async contention | walltime + tokio-console | 2–3% | 5% | 스케줄링 분산이 커서 완전 미세 임계치를 피함 |
| I/O 포함 macrobench | walltime | 5% | 10% | CodSpeed 기본값 10%는 이 클래스에는 현실적 출발점 |
| 네트워크/외부 의존성 포함 | walltime + 추세 관찰 | 정보성 경고 | 하드 fail 비권장 | flaky benchmark는 분리/무시/threshold 상향 고려 |

다음 명령 조합은 재현성과 기준선 관리를 시작하는 데 실용적입니다.

```bash
# 프로파일링 가능한 release 빌드
cargo build --release

# Criterion 기준선 저장 및 비교
cargo bench -- --save-baseline main
cargo bench -- --baseline main

# 벤치가 "실행 가능한지"만 빠르게 점검
cargo test --benches

# CPU 고정 후 벤치 실행
taskset --cpu-list 2 cargo bench -- --baseline main
```

Criterion은 사용자 정의 baseline을 지원하고, `target/criterion` 아래에 `raw.csv`, `estimates.json`, plot, report를 저장합니다. 반면 `cargo-criterion`은 현재 baselines를 지원하지 않습니다. Iai-Callgrind는 실행 결과 차이를 보고하고 differential flamegraph도 생성할 수 있으며, flamegraph 출력은 `target/iai` 아래에 생성됩니다. citeturn17view3turn17view2turn17view4turn31view0

## 프로파일링과 회귀 탐지 워크플로

좋은 성능 운영은 “수치가 나빠졌다”에서 멈추지 않고, **어디서 왜 나빠졌는지**까지 이어져야 합니다. Rust Performance Book은 `perf`, `flamegraph`, `Cachegrind/Callgrind`, `DHAT`, `heaptrack`, `samply` 같은 도구를 용도별로 구분하며, 릴리스 빌드 프로파일링에는 라인 디버그 정보를 켜라고 권합니다. Linux의 `perf`는 PMU·소프트웨어 카운터·tracepoint를 포괄하는 범용 도구이고, `perf stat`은 이벤트 카운터를, `perf record`는 프로파일 데이터를, `perf report`는 저장된 프로파일을 보여줍니다. flamegraph-rs는 Linux에서 perf를, 그 외 DTrace 계열 플랫폼에서 스택 샘플을 이용해 flamegraph를 만듭니다. citeturn21view1turn21view2turn21view3turn21view4turn21view0

비동기 서비스는 여기에 한 단계가 더 필요합니다. `tracing`은 구조화된 event/span 기반 계측 프레임워크이고, Tokio 문서는 `tokio-console`을 태스크와 리소스를 실시간으로 보는 `htop` 유사 도구로 설명합니다. `console-subscriber` README는 Tokio `tracing` 기능 활성화, `tokio_unstable` cfg, 관련 tracing target의 TRACE 레벨 활성화가 필요하다고 명시합니다. 따라서 async 회귀 분석은 보통 **Criterion/Divan 또는 walltime macrobench → tokio-console로 태스크/락/세마포어 정체 확인 → perf/flamegraph로 CPU hotspot 확인** 순서가 가장 효율적입니다. citeturn18view2turn18view1turn19view0turn19view1

```mermaid
flowchart LR
    A[코드 변경] --> B[정확성 테스트]
    B --> C{벤치 종류 선택}
    C -->|micro| D[Criterion 또는 Divan]
    C -->|deterministic CI| E[Iai-Callgrind 또는 simulation]
    C -->|macro/I-O| F[bare-metal walltime]
    D --> G[기준선과 통계 비교]
    E --> G
    F --> G
    G -->|회귀 의심| H[perf stat/record/report]
    H --> I[flamegraph 시각화]
    G -->|async 병목 의심| J[tracing + tokio-console]
    I --> K[원인 수정]
    J --> K
    K --> L[기준선 갱신 또는 임계치 조정]
```

아래 명령 조합은 흔히 쓰는 프로파일링 레시피입니다.

```bash
# Criterion 샘플링 오버헤드를 줄이고 profiler 친화적으로 실행
cargo bench -- --profile-time 10

# Linux perf로 벤치 바이너리 기록
perf stat -e cycles,instructions,cache-misses -- target/release/my-bench-binary
perf record -g -- target/release/my-bench-binary
perf report

# cargo flamegraph
cargo flamegraph --bench parse_json

# Tokio Console 활성화 예시
RUSTFLAGS="--cfg tokio_unstable" cargo run --release
tokio-console
```

Criterion의 `--profile-time`은 정상적인 동적 샘플링/통계 분석 대신 고정 시간 반복으로 프로파일링을 쉽게 해 주고, `cargo test --benches`는 CI에서 “벤치 스위트가 깨지지 않았는지”만 확인하는 빠른 smoke stage로 적합합니다. Tokio Console은 개발 단계의 성능 문제 이해에 특히 유효하며, TRACE/`tokio_unstable` 설정이 빠지면 동작하지 않습니다. citeturn17view3turn19view0turn19view1

알림 정책은 **하드 fail과 정보성 fail을 분리**하는 것이 좋습니다. CodSpeed는 글로벌 기본 regression threshold가 10%이며, per-benchmark threshold를 별도 설정할 수 있고, 실패 시 informational status check로 보낼 수도 있습니다. 문서상 flaky benchmark 무시는 최후 수단이며, 먼저 per-benchmark threshold를 고려하라고 합니다. 이 철학은 SaaS를 쓰지 않더라도 그대로 적용할 수 있습니다. 즉, “핫 루프 microbench는 엄격 fail, I/O·통합 macrobench는 정보성 경고”가 실무적으로 안전합니다. citeturn14view6turn30view3

## 베스트 프랙티스 코드 패턴

Rust의 성능 베스트 프랙티스는 “저수준으로 쓰라”가 아니라 **안전하고 관용적인 코드를 먼저 쓰고, 그 코드가 제로코스트로 내려가는지 확인하라**는 쪽에 가깝습니다. Rust Book은 제네릭의 monomorphization이 런타임 비용을 발생시키지 않는다고 설명하고, 이터레이터 역시 제로코스트 추상화라고 설명합니다. Ownership과 slice는 불필요한 복사·할당을 줄이는 기본 도구입니다. citeturn23view6turn23view5turn23view7turn24search2turn24search5

가장 먼저 추천할 패턴은 **입력 소유권 최소화**입니다. `Vec<T>`를 받아서 소비할 필요가 없다면 `&[T]`, `String`을 소유할 필요가 없다면 `&str`을 기본값으로 두는 편이 낫습니다. slice는 소유권을 갖지 않고, 이터레이터는 대부분 수기 루프와 동등한 성능으로 최적화됩니다. citeturn24search5turn23view5

```rust
pub fn sum_positive(xs: &[i64]) -> i64 {
    xs.iter().copied().filter(|&x| x > 0).sum()
}
```

두 번째는 **벤치 코드에서 `std::hint::black_box`를 쓰는 것**입니다. `std::hint::black_box`는 컴파일러가 값에 대해 최대한 비관적으로 가정하도록 힌트를 주며, Criterion 쪽의 `criterion::black_box`는 최신 문서에서 `std::hint::black_box` 사용을 권장하며 deprecated 처리되어 있습니다. 벤치 입력이 상수이거나 컴파일타임에 소거될 수 있을 때 이 패턴은 특히 중요합니다. citeturn23view4turn16view0turn32search11

```toml
# Cargo.toml
[dev-dependencies]
criterion = "0.8"

[[bench]]
name = "parse"
harness = false
```

```rust
// benches/parse.rs
use criterion::{criterion_group, criterion_main, BenchmarkId, Criterion};
use std::hint::black_box;

fn parse_u64(s: &str) -> u64 {
    s.parse().unwrap()
}

fn bench_parse(c: &mut Criterion) {
    let mut g = c.benchmark_group("parse_u64");

    for len in [1usize, 4, 8, 16] {
        let input = "9".repeat(len);
        g.bench_with_input(BenchmarkId::from_parameter(len), &input, |b, s| {
            b.iter(|| parse_u64(black_box(s)))
        });
    }

    g.finish();
}

criterion_group!(benches, bench_parse);
criterion_main!(benches);
```

Criterion은 async 함수도 벤치마킹할 수 있으며, executor를 명시적으로 연결합니다. docs.rs에는 Tokio runtime에 대한 executor 구현이 제공된다고 나와 있습니다. 따라서 async 벤치의 핵심은 “executor·스케줄링 비용을 포함해 무엇을 측정할지”를 명확히 하는 것입니다. citeturn32search0turn32search3turn32search1

```rust
use criterion::{criterion_group, criterion_main, Criterion};
use tokio::runtime::Runtime;
use std::hint::black_box;

async fn handle(buf: &[u8]) -> usize {
    buf.iter().copied().filter(|b| *b != 0).count()
}

fn bench_async(c: &mut Criterion) {
    let rt = Runtime::new().unwrap();
    let payload = vec![1u8; 4096];

    c.bench_function("handle_async_4k", |b| {
        b.to_async(&rt).iter(|| handle(black_box(&payload)))
    });
}

criterion_group!(benches, bench_async);
criterion_main!(benches);
```

비동기 코드에서는 **blocking 작업을 executor에 오래 붙잡아 두지 않는 것**이 중요합니다. Tokio는 `spawn_blocking`을 짧고 bounded한 blocking 작업에 권장하고, 장기 실행 blocking 루프는 dedicated thread를 권장합니다. 또한 `tokio::fs`는 대부분의 플랫폼에서 실제 비동기 파일 API가 아니라 내부적으로 `spawn_blocking` 풀을 사용하므로, 파일 I/O는 “완전 논블로킹”이라고 가정하면 안 됩니다. citeturn18view3turn18view4turn18view5

```rust
use tokio::task;

fn compress_blocking(data: Vec<u8>) -> Vec<u8> {
    // CPU 또는 블로킹 라이브러리 호출
    data
}

async fn compress(data: Vec<u8>) -> Vec<u8> {
    task::spawn_blocking(move || compress_blocking(data))
        .await
        .expect("spawn_blocking failed")
}
```

핫한 자료구조에서는 **`HashMap::entry`, `copy_from_slice`, `copied`, slice 기반 API** 같은 표준 라이브러리 패턴이 대개 수기 최적화보다 더 명료하고 빠릅니다. 또한 Performance Book은 `SmallVec`가 할당 감소에는 유용하지만 자동으로 더 빠른 것은 아니며, 오히려 일반 연산은 `Vec`보다 약간 느릴 수 있다고 경고합니다. 따라서 inline storage류 최적화는 반드시 **프로파일링과 벤치마크 후** 도입해야 합니다. citeturn26view0turn26view2turn26view4turn16view4turn6search3

```rust
use std::collections::HashMap;

pub fn count_words<'a>(words: impl IntoIterator<Item = &'a str>) -> HashMap<&'a str, usize> {
    let mut map = HashMap::new();
    for w in words {
        *map.entry(w).or_insert(0) += 1;
    }
    map
}
```

```toml
# 성능 프로파일 템플릿
[profile.release]
lto = "thin"
codegen-units = 1
debug = "line-tables-only"
```

위 프로파일은 “항상 정답”은 아니지만, Cargo/rustc 문서가 설명하는 trade-off에 비추어 볼 때 **프로파일링 가능한 최적화 릴리스**의 무난한 출발점입니다. `codegen-units = 1`은 더 느린 컴파일과 교환해 더 좋은 코드 생성 가능성을 높이고, `debug = "line-tables-only"`는 프로파일러 친화성을 제공합니다. citeturn23view0turn23view3turn21view1

## 피해야 할 안티패턴

성능 안티패턴의 상당수는 “복잡한 알고리즘 실수”보다 **사소한 할당, 불필요한 clone, 잘못된 하네스, 부정확한 측정**에서 나옵니다. Clippy는 성능과 가독성을 동시에 해치는 패턴을 다수 lint로 제공하므로, 성능 관리에서는 Clippy를 회귀 방어선의 일부로 보는 것이 좋습니다. citeturn25search0turn26view0turn26view1turn26view2turn26view3turn26view4

아래 표는 특히 자주 보이는 안티패턴입니다.

| 안티패턴 | 왜 문제인가 | 더 나은 패턴 | 근거 |
|---|---|---|---|
| `iterator.collect::<Vec<_>>().len()` | 불필요한 할당을 만든다 | `iterator.count()` | citeturn26view1 |
| `42u64.clone()` | `Copy` 타입에 clone은 불필요 | 값 그대로 사용 | citeturn26view3 |
| `iter().cloned()` on `Copy` | 의미가 덜 정확함 | `iter().copied()` | citeturn26view4 |
| 수동 복사 루프 | `memcpy` 최적화를 놓침 | `copy_from_slice` / `clone_from_slice` | citeturn26view2 |
| `contains_key` 후 `insert` | 이중 조회 | `entry().or_insert(...)` | citeturn26view0 |
| 장기 루프를 `spawn_blocking`에 투입 | blocking pool을 잠식 | dedicated thread 사용 | citeturn18view3 |
| `criterion::black_box` 계속 유지 | 최신 표준 경로 아님 | `std::hint::black_box` | citeturn32search11turn23view4 |
| `SmallVec`를 습관적으로 도입 | inline check/큰 타입 복사 비용 가능 | 측정 후 선택 | citeturn16view4turn6search3 |

다음 코드는 대표적인 “필요 없는 수집” 안티패턴입니다.

```rust
// 나쁜 예
fn count_even_bad(xs: &[u32]) -> usize {
    xs.iter().filter(|x| **x % 2 == 0).collect::<Vec<_>>().len()
}

// 좋은 예
fn count_even_good(xs: &[u32]) -> usize {
    xs.iter().filter(|x| **x % 2 == 0).count()
}
```

다음은 수동 복사 루프 안티패턴입니다.

```rust
// 나쁜 예
fn copy_bad(src: &[u8], dst: &mut [u8]) {
    for i in 0..src.len() {
        dst[i] = src[i];
    }
}

// 좋은 예
fn copy_good(src: &[u8], dst: &mut [u8]) {
    dst[..src.len()].copy_from_slice(src);
}
```

비동기 코드에서 특히 위험한 패턴은 “blocking 일을 async처럼 보이게 포장”하는 것입니다. Tokio 문서상 `spawn_blocking`은 오래 사는 작업에 적합하지 않고, runtime shutdown 시 blocking 작업은 반환할 때까지 계속 실행될 수 있습니다. 따라서 다음과 같은 무기한 루프는 전형적인 안티패턴입니다. citeturn18view3turn18view5

```rust
// 나쁜 예
tokio::task::spawn_blocking(|| {
    loop {
        do_blocking_work_forever();
    }
});

// 더 나은 예
std::thread::spawn(|| {
    loop {
        do_blocking_work_forever();
    }
});
```

또 하나의 실무상 안티패턴은 **야간 기능이나 unsafe 힌트를 성능 “지름길”로 쓰는 것**입니다. `std::hint::likely`/`unlikely`는 여전히 experimental이고, `unreachable_unchecked`나 `assert_unchecked`는 안전성 뿐 아니라 실제로 더 느린 코드를 만들 수도 있습니다. 2026년 실무 기준으로 이들은 “핫패스 프로파일링으로 입증되고 코드 리뷰가 끝난 뒤 제한적으로 쓰는 도구”이지 기본 최적화 수단이 아닙니다. citeturn23view4turn7search21turn7search9turn7search23

## CI 파이프라인, 마이그레이션 메모, 체크리스트

권장 CI 구조는 **두 레인**입니다. 첫 번째는 correctness 레인으로, 여러 OS와 여러 toolchain을 넓게 검사합니다. 두 번째는 performance 레인으로, Linux 중심의 고정된 호스트와 제한된 toolchain으로 좁게 검사합니다. GitHub Actions는 matrix strategy를 공식 지원하고, GitLab은 `parallel:matrix`와 matrix expression을 지원하며, Buildkite는 build matrix 또는 explicit step fan-out을 지원합니다. 하지만 성능 기준선 용 job은 어느 플랫폼이든 **고정 queue/self-hosted/bare-metal**로 만드는 것이 핵심입니다. citeturn13view4turn14view3turn14view0turn14view2turn14view4

권장 매트릭스는 다음과 같습니다. 명시적 공식 제약은 없으므로, “no specific constraint”라는 기본 원칙 아래 운영 목적별로 나눕니다.

| 레인 | OS | CPU | Toolchain | 목적 |
|---|---|---|---|---|
| correctness | Ubuntu / macOS / Windows | no specific constraint | stable / beta / nightly | 이식성, 미래 호환성, 빌드/테스트 |
| lint/docs | 보통 Ubuntu | no specific constraint | stable | clippy, rustfmt, docs |
| performance micro | Linux only | **고정된 self-hosted CPU SKU** | **pinned stable** | 기준선 회귀 게이트 |
| performance candidate | Linux only | same pinned CPU | beta 또는 next stable candidate | 릴리스 전 변동 탐지 |
| async observability | Linux dev/perf host | same pinned CPU | pinned stable + `tokio_unstable` when needed | tokio-console/manual triage |

GitHub 문서는 Rust 빌드·테스트 워크플로, 캐시, 아티팩트 업로드, Rust 버전 오버라이드를 예시로 제공합니다. 성능 job에서는 GitHub-hosted runner 대신 self-hosted label을 쓰고, correctness job만 hosted matrix를 쓰는 구성이 실무적으로 가장 안전합니다. citeturn35view0turn14view1turn14view2

```yaml
# .github/workflows/rust-ci.yml
name: rust-ci

on:
  pull_request:
  push:
    branches: [main]

jobs:
  correctness:
    strategy:
      fail-fast: false
      matrix:
        os: [ubuntu-latest, macos-latest, windows-latest]
        toolchain: [stable, beta, nightly]
    runs-on: ${{ matrix.os }}
    steps:
      - uses: actions/checkout@v6

      - name: Select Rust toolchain
        run: |
          rustup toolchain install ${{ matrix.toolchain }}
          rustup override set ${{ matrix.toolchain }}
          rustc --version
          cargo --version

      - name: Cache cargo
        uses: actions/cache@v4
        with:
          path: |
            ~/.cargo/registry
            ~/.cargo/git
            target
          key: ${{ runner.os }}-cargo-${{ matrix.toolchain }}-${{ hashFiles('**/Cargo.lock') }}

      - name: Lint
        run: cargo clippy --workspace --all-targets --all-features -- -D warnings

      - name: Test
        run: cargo test --workspace --all-features

      - name: Bench smoke test
        run: cargo test --benches

  performance:
    runs-on: [self-hosted, linux, perf]
    steps:
      - uses: actions/checkout@v6

      - name: Pin Rust toolchain
        run: |
          rustup toolchain install stable
          rustup override set stable
          rustc --version

      - name: Stabilize host
        run: |
          sudo cpupower frequency-set -g performance || true
          echo "CPU stabilization done"

      - name: Run benchmark baseline compare
        run: |
          taskset --cpu-list 2 cargo bench -- --baseline main | tee bench.txt

      - name: Upload benchmark artifacts
        uses: actions/upload-artifact@v4
        with:
          name: perf-artifacts
          path: |
            bench.txt
            target/criterion
            target/iai
```

GitLab CI는 `.gitlab-ci.yml` 문법과 `parallel:matrix`를 공식 지원하며, matrix expression은 GitLab 18.6에 도입되었습니다. 성능용 runner는 shell executor + `concurrent = 1`이 가장 단순한 격리 모델입니다. citeturn13view5turn14view3turn14view4

```yaml
# .gitlab-ci.yml
stages:
  - test
  - perf

variables:
  CARGO_TERM_COLOR: always

correctness:
  stage: test
  parallel:
    matrix:
      - TOOLCHAIN: ["stable", "beta", "nightly"]
  tags: ["linux"]
  script:
    - rustup toolchain install "$TOOLCHAIN"
    - rustup override set "$TOOLCHAIN"
    - cargo clippy --workspace --all-targets --all-features -- -D warnings
    - cargo test --workspace --all-features
    - cargo test --benches

performance:
  stage: perf
  tags: ["perf-linux"]
  script:
    - rustup toolchain install stable
    - rustup override set stable
    - cpupower frequency-set -g performance || true
    - taskset --cpu-list 2 cargo bench -- --baseline main | tee bench.txt
  artifacts:
    when: always
    paths:
      - bench.txt
      - target/criterion
      - target/iai
```

Buildkite는 pipeline YAML과 explicit step 정의를 공식 문서로 제공하며, build matrix로 fan-out도 할 수 있습니다. 성능 queue를 별도로 두는 것이 핵심이며, correctness는 test queue, performance는 perf queue로 분리하면 됩니다. citeturn13view6turn14view0

```yaml
# .buildkite/pipeline.yml
steps:
  - label: ":rust: correctness / stable"
    agents:
      queue: "test"
    command:
      - "rustup toolchain install stable"
      - "rustup override set stable"
      - "cargo clippy --workspace --all-targets --all-features -- -D warnings"
      - "cargo test --workspace --all-features"
      - "cargo test --benches"

  - label: ":rust: correctness / beta"
    agents:
      queue: "test"
    command:
      - "rustup toolchain install beta"
      - "rustup override set beta"
      - "cargo test --workspace --all-features"

  - label: ":chart_with_upwards_trend: performance / pinned stable"
    agents:
      queue: "perf"
    command:
      - "rustup toolchain install stable"
      - "rustup override set stable"
      - "cpupower frequency-set -g performance || true"
      - "taskset --cpu-list 2 cargo bench -- --baseline main | tee bench.txt"
      - "buildkite-agent artifact upload bench.txt"
      - "buildkite-agent artifact upload 'target/criterion/**/*'"
      - "buildkite-agent artifact upload 'target/iai/**/*'"
```

기준선 운영은 브랜치 단위가 아니라 **수명주기 단위**로 잡는 것이 좋습니다. Criterion의 custom baseline 기능을 이용해 `main`, `release-x.y`, `monthly-yyyy-mm` 같은 이름을 운영하면, 일상 PR 비교와 릴리스 비교를 분리할 수 있습니다. 반대로 `cargo-criterion`은 현재 baseline을 지원하지 않으므로, baseline이 핵심이면 Criterion 본체를 유지하는 편이 낫습니다. Iai-Callgrind는 diff 리포트를 기본적으로 잘 보여 주므로, CI 아티팩트에 이전 callgrind 결과를 남겨서 비교하는 방식이 실용적입니다. citeturn17view3turn17view4turn31view0

Rust 2026 관련 마이그레이션 메모는 다음처럼 정리할 수 있습니다. 첫째, **`#[bench]`/libtest 경로는 신규 도입 기본값으로 삼지 말 것**. 둘째, 공식 custom test framework와 libtest JSON 기반의 더 나은 통합은 RFC 2318과 RFC 3558에서 방향이 논의되지만, 2026-06-03 기준으로 stable 완료 상태가 아닙니다. 셋째, 공식 “Rust 2026 edition”은 지정되어 있지 않으며, 최신 공식 edition은 Rust 2024입니다. 넷째, `std::hint`에는 `black_box`, `cold_path` 등이 있으나 `likely/unlikely`는 여전히 experimental이므로, 일반 성능 코딩 가이드로 채택하기보다는 제한적으로 다루는 것이 안전합니다. citeturn27view0turn28view0turn13view3turn29search0turn23view4

```mermaid
gantt
    title 성능 엔지니어링 도입 타임라인 예시
    dateFormat  YYYY-MM-DD
    section 기반 구축
    Baseline 정의                     :a1, 2026-06-03, 14d
    correctness/perf 레인 분리        :a2, after a1, 14d
    section 측정 체계
    Criterion/Divan 로컬 벤치 도입    :b1, after a1, 21d
    Iai-Callgrind CI 게이트 도입      :b2, after a2, 21d
    section 관측/분석
    perf + flamegraph 워크플로 표준화 :c1, after b1, 14d
    tracing + tokio-console 도입      :c2, after b1, 14d
    section 운영 고도화
    임계치 세분화                     :d1, after b2, 21d
    PGO/릴리스 레인 추가              :d2, after c1, 21d
```

마지막 체크리스트는 아래 표 하나로 운영하는 것이 효과적입니다.

| 점검 항목 | 완료 기준 | 왜 중요한가 |
|---|---|---|
| 벤치 도구가 stable-friendly 인가 | `harness=false` + Criterion/Divan/Iai 사용 | `#[bench]` 레거시 의존 제거 |
| correctness와 performance CI가 분리됐는가 | 별도 job/queue/runner | 성능 분산과 이식성 검사를 동시에 만족 |
| toolchain/dependencies가 pin 되었는가 | `rust-toolchain.toml`, `Cargo.lock`, 명시 버전 | 툴체인 변동으로 인한 가짜 회귀 방지 |
| 기준선 이름 정책이 있는가 | `main`, `release-x.y`, `monthly-*` | 추세 비교와 릴리스 비교 분리 |
| walltime 벤치는 고정 머신인가 | self-hosted/bare-metal | hosted VM 노이즈 최소화 |
| CPU affinity/governor 제어를 하는가 | `taskset`, `performance` governor | run-to-run variance 축소 |
| 벤치 아티팩트를 보존하는가 | `target/criterion`, `target/iai`, `perf.data`, SVG 업로드 | 회귀 원인 분석 가능성 확보 |
| async 서비스에 tracing/tokio-console이 있는가 | `tracing` + `console-subscriber` + `tokio_unstable` | 태스크/락 병목 가시화 |
| Clippy perf lint를 활용하는가 | CI lint 포함 | 잔잔한 성능 실수 사전 차단 |
| 임계치가 benchmark class별로 다른가 | micro/macro/async/I-O별 threshold | 과민·과소 경보 방지 |

열린 질문과 한계도 명확합니다. 공식 Rust 문서에는 **보편적인 회귀 임계치 표준**이 없고, `cargo-criterion`은 여전히 실험적이며 baseline이 없습니다. 또한 custom benchmark/test framework의 장기 방향은 RFC 2318과 RFC 3558이 가리키지만, 이것이 stable Cargo UX로 완결되었다고 보기는 어렵습니다. 따라서 2026년 실무의 최선책은 “정교한 외부 하네스 + 고정 호스트 + 문서화된 기준선 정책”입니다. citeturn17view4turn28view0turn13view3