import { spawnSync } from 'node:child_process';

const r = spawnSync('cargo', ['--version'], {
  encoding: 'utf8',
  windowsHide: true,
});

if (r.status !== 0) {
  console.error(`
[build:ch-overlay] Rust toolchain(cargo)를 찾을 수 없습니다.

  1) https://rustup.rs 에서 rustup-init을 설치하세요.
  2) 설치 후 터미널을 다시 열고 다음을 확인하세요:
       cargo --version
  3) Windows에서 "Desktop development with C++"(MSVC)가 있으면
     x86_64-pc-windows-msvc 타겟 빌드가 수월합니다.

원문 오류: ${(r.stderr || r.stdout || '').trim() || 'cargo 실행 실패'}
`);
  process.exit(1);
}
