# Keep Going

## [0.5.0] - 2026-12-26

- Automatic continuation is now off by default. After installing or reloading, run `/keep-going on` to enable checks. While off, Keep Going makes no judge calls.
- Notifications now default to verbose, showing each verdict, reason, latency and reported token usage. Use `/keep-going mode normal` for the previous display.

## [0.4.0] - 2026-12-26

First public release as `@starlight0798/pi-keep-going` for Pi 1.12.0.

- Check normal text stops with the current model and resume authorized, unfinished work in the same run. Checks can incur extra usage.
- Respect corrections, user input, interruptions and pending work. Stop on uncertainty, repeated replies or the continuation cap (default: five).
- Use `/keep-going` for English and Simplified Chinese session controls, usage and verdicts. The footer shows the current state.
- Yield to `pi-auto-goal` when loaded. Keep only one installation and one continuation controller active.
