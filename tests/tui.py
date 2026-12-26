"""Offline Pi TUI smoke test (requires tmux): python3 -B tests/tui.py."""

import argparse
import queue
import re
import subprocess
import sys
import tempfile
import threading
import time
from http.server import HTTPServer
from pathlib import Path

import rpc


def run(plugins):
    seen, events = [], queue.Queue()
    steps = rpc.CASES["resume"]
    progress = threading.Event()

    class Responses(rpc.mock_handler(steps, seen, plugins, events, progress)):
        def do_POST(self):
            # Allow a full timer tick before answering the first check.
            if len(seen) == 1:
                progress.wait()  # Also released on failure in finally.
            super().do_POST()

    # Keep the private Unix socket path short even with a long macOS TMPDIR.
    with tempfile.TemporaryDirectory(dir="/tmp") as tmp, HTTPServer(("127.0.0.1", 0), Responses) as server:
        home = Path(tmp)
        work = home / "work"
        work.mkdir()
        env = rpc.configure(home, f"http://127.0.0.1:{server.server_port}/v1", plugins, "resume")
        env["NODE_DISABLE_COMPILE_CACHE"] = "1"  # tmux can exit before Node flushes its cache.
        tools = "write,ask_user_question" if plugins else "write"
        cmd = ["pi", "--no-session", "--no-mcp", "-nc", "--tools", tools,
               "--tui-mode", "regular" if plugins else "fullscreen", "--use-theme", "dark" if plugins else "light",
               "--provider", "openai", "--model", rpc.MODEL]
        if sys.platform == "darwin":
            policy = '(version 1)(allow default)(deny network-outbound (remote ip "*:*"))' \
                     '(allow network-outbound (remote ip "localhost:*"))'
            cmd = ["/usr/bin/sandbox-exec", "-p", policy, *cmd]

        def tmux(*args, check=True):
            return subprocess.run(["tmux", "-u", "-f", "/dev/null", "-S", str(home / "sock"), *args],
                                  cwd=work, env=env, check=check, timeout=5,
                                  stdout=subprocess.PIPE, encoding="utf-8").stdout

        def wait(*texts, absent=None, pattern=None):
            deadline = time.monotonic() + 10
            while True:
                pane = tmux("capture-pane", "-p")
                if not events.empty():
                    raise AssertionError(events.get_nowait())
                screen = " ".join(pane.split())
                if (all(t in screen for t in texts) and (not absent or absent not in screen)
                        and (not pattern or re.search(pattern, screen))):
                    return
                if time.monotonic() >= deadline:
                    raise TimeoutError(f"wanted {texts}, pattern={pattern!r}, absent={absent!r}, seen={seen}\n{pane}")
                time.sleep(0.05)

        def submit(text):
            tmux("send-keys", "-l", text)
            wait(text.rstrip())
            tmux("send-keys", "Enter")

        def close(label):
            tmux("send-keys", "Escape")
            wait(absent=label)

        threading.Thread(target=server.serve_forever, args=(0.05,), daemon=True).start()
        try:
            tmux("new-session", "-d", "-x", "110", "-y", "36", *cmd)
            wait(rpc.MODEL, "Keep Going: OFF", absent="/keep-going on")
            submit("/keep-going")
            wait("Keep Going", "This session", "0/5")
            tmux("send-keys", "Enter")
            wait("Notifications Verbose", "Limit 5", absent="This session")
            tmux("send-keys", "Right", "Down", "Right", "Down", "Left")
            wait("Limit 6", "Notifications Normal")
            tmux("send-keys", "Enter")
            wait("This session", "0/6")
            close("This session")

            submit(rpc.TASK)
            wait(pattern=r"Keep Going · Checking [1-9]\d*s\b")
            progress.set()
            # A later summary must not overwrite the original reason.
            wait("Missing result.txt", "File written.", "Auto-resumed", absent="Checking")
            assert (work / "result.txt").read_bytes() == b"OK"
            submit("/keep-going")
            wait("This session", "74 tokens", "This request 1/6", "Checks 2", "Continuations 1", "Reason File written")
            close("This session")

            # A trailing space dismisses argument completion; otherwise Enter
            # accepts the suggestion instead of submitting the command.
            submit("/keep-going lang zh ")
            wait(absent="/keep-going lang zh")
            tmux("resize-window", "-x", "38")
            submit("/keep-going")
            wait("本次会话", "判定次数 2", "74 tokens")
            tmux("send-keys", "Enter", "Down", "Down", "Right")
            wait("提示程度 详细")
            tmux("send-keys", "Escape")
            wait("本次会话", "提示程度 标准")
            close("本次会话")
            assert seen == ["main", "judge", "main", "main", "judge"], seen
        finally:
            progress.set()
            server.shutdown()
            tmux("kill-server", check=False)  # Pi may already have exited.
    print("ok tui: settings, resume, narrow zh")


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Run without -O: these tests require assertions")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--with-plugins", action="store_true")
    run(rpc.PLUGINS if parser.parse_args().with_plugins else ())
