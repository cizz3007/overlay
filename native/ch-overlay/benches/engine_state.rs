use std::hint::black_box;
use std::sync::atomic::AtomicIsize;

use ch_overlay::bench_support::{clear_active, update_active_layout};
use criterion::{criterion_group, criterion_main, Criterion};

fn bench_focus_move_cycle(c: &mut Criterion) {
    c.bench_function("engine_focus_move_cycle", |b| {
        b.iter(|| {
            let last_target = AtomicIsize::new(0);
            let mut active = None;
            let mut event_count = 0usize;

            update_active_layout(
                black_box(10),
                black_box("GameWindow"),
                black_box(100),
                black_box(200),
                black_box(1280),
                black_box(720),
                &last_target,
                &mut active,
                &mut |_| event_count += 1,
            );

            for offset in 0..64 {
                update_active_layout(
                    black_box(10),
                    black_box("GameWindow"),
                    black_box(100 + offset),
                    black_box(200 + offset),
                    black_box(1280),
                    black_box(720),
                    &last_target,
                    &mut active,
                    &mut |_| event_count += 1,
                );
            }

            black_box(event_count);
        });
    });
}

fn bench_window_switch_cycle(c: &mut Criterion) {
    c.bench_function("engine_window_switch_cycle", |b| {
        b.iter(|| {
            let last_target = AtomicIsize::new(0);
            let mut active = None;
            let mut event_count = 0usize;

            for hwnd in 1..64 {
                update_active_layout(
                    black_box(hwnd),
                    black_box("GameWindow"),
                    black_box(100),
                    black_box(200),
                    black_box(1280),
                    black_box(720),
                    &last_target,
                    &mut active,
                    &mut |_| event_count += 1,
                );
            }

            clear_active(&mut active, &mut |_| event_count += 1, true);
            black_box(event_count);
        });
    });
}

criterion_group!(benches, bench_focus_move_cycle, bench_window_switch_cycle);
criterion_main!(benches);
