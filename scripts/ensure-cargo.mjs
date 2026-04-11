import { spawnSync } from 'node:child_process';
import path from 'node:path';

function run(command, args = []) {
  return spawnSync(command, args, {
    encoding: 'utf8',
    windowsHide: true,
  });
}

function resolveCargoCommand() {
  const direct = run('cargo', ['--version']);
  if (direct.status === 0) {
    return { result: direct, command: 'cargo' };
  }

  const userProfile = process.env.USERPROFILE || process.env.HOME || '';
  const fallbackPath = userProfile ? path.join(userProfile, '.cargo', 'bin', 'cargo.exe') : '';

  if (fallbackPath) {
    const fallback = run(fallbackPath, ['--version']);
    if (fallback.status === 0) {
      return { result: fallback, command: fallbackPath };
    }
  }

  return { result: direct, command: 'cargo' };
}

const { result: r } = resolveCargoCommand();

if (r.status !== 0) {
  console.error(`
[build:native] Rust toolchain(cargo)를 찾을 수 없습니다.

  1) https://rustup.rs 에서 rustup-init을 설치하세요.
  2) 설치 후 터미널을 다시 열고 다음을 확인하세요:
       cargo --version
  3) Windows에서 "Desktop development with C++"(MSVC)가 있으면
     x86_64-pc-windows-msvc 타겟 빌드가 수월합니다.

원문 오류: ${(r.stderr || r.stdout || '').trim() || 'cargo 실행 실패'}
`);
  process.exit(1);
}
