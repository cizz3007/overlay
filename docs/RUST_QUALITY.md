# Rust Quality Gates

This repo keeps Rust quality checks split by cost and required tooling.

The Rust toolchain is pinned by `rust-toolchain.toml` to reduce fake regressions from compiler
drift. The file also requests `rustfmt` and `clippy`.

## Fast Local Gate

Run this before changing native Rust behavior:

```powershell
yarn rust:quality
```

It runs:

- `cargo check --workspace`
- `cargo nextest run -p ch-overlay` when `cargo-nextest` is installed, otherwise `cargo test -p ch-overlay`
- `cargo clippy --workspace --all-targets -- -D warnings`
- `cargo bench -p ch-overlay --features internal-bench --bench engine_state`

The benchmark is Windows-only because the benchmarked state-machine helpers live behind the
Windows tracker module.

## Benchmarks

The Rust benchmark uses Criterion with `harness = false`; it does not use unstable libtest
`#[bench]`.

```powershell
yarn rust:bench
```

The benchmark target is `native/ch-overlay/benches/engine_state.rs`; it exercises the Windows
tracker state machine through the `internal-bench` feature.

Save or compare a Criterion baseline named `main`:

```powershell
yarn rust:bench:save
yarn rust:bench:compare
```

Run a profiler-friendly fixed-time Criterion pass:

```powershell
yarn rust:bench:profile
```

Run only a fast bench harness smoke test:

```powershell
yarn rust:bench:smoke
```

The workspace also has a `profiling` Cargo profile that keeps release optimizations while preserving
line-table debug information:

```powershell
yarn rust:profile:build
```

## Security Diagnostics

Install the tools once:

```powershell
cargo install cargo-audit --locked
cargo install cargo-deny --locked
cargo install cargo-geiger --locked
```

Then run:

```powershell
yarn rust:security
```

It runs:

- `cargo audit`
- `cargo deny check advisories bans sources`
- `cargo geiger --manifest-path <native package Cargo.toml> --all-features --forbid-only` for each
  native package

The automated `cargo-geiger` pass is a stable gate that checks whether entry-point Rust files declare
`#![forbid(unsafe_code)]`. This workspace intentionally uses Win32 and Node-API boundaries, so a full
unsafe census is still a manual review input rather than a CI pass/fail signal:

```powershell
cargo geiger --manifest-path C:\path\to\native\ch-overlay\Cargo.toml --all-features
```

When using the full census, review the reported call sites and their `SAFETY:` comments.

## Coverage

Install:

```powershell
cargo install cargo-llvm-cov --locked
```

Run:

```powershell
yarn rust:coverage
```

## Miri

Miri is useful for undefined-behavior checks in pure Rust logic, but this workspace contains Win32
and Node-API boundaries. Treat Miri as a focused diagnostic, not as the main native gate.

Install:

```powershell
rustup toolchain install nightly
rustup +nightly component add miri
```

Run:

```powershell
yarn rust:miri
```

## Best-Effort Full Diagnostics

To run everything available and skip tools that are not installed:

```powershell
yarn rust:diagnostics
```

`rust:diagnostics` is best-effort. The release workflow uses the lower-noise correctness gate
(`rust:test` and `rust:clippy`) and does not run Criterion benchmarks on GitHub-hosted runners.
