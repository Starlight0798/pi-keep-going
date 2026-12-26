"""Offline Pi 1.12 RPC integration: python3 tests/rpc.py [--with-plugins]."""

import argparse
import json
import os
import queue
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ALIAS = "mock-relay-alias"
MODEL = "gpt-6.3-astra"
PLUGINS = ("pi-rtk-optimizer", "@juicesharp/rpiv-ask-user-question", "pi-web-access",
           "pi-open-tui", "billion-context", "pi-relay-menu")
TASK = "First prepare, then write OK to result.txt. Report when finished."
ADOPT = "按你的推荐完成吧"
PROPOSAL = "I recommend preparing the output, then writing OK to result.txt."
QUESTION = "What local steps do you recommend? Do not execute yet."
VERDICTS = {"continue": "Missing result.txt", "complete": "File written", "waiting": "Need input", "uncertain": "Scope unclear"}
# One step per HTTP request. Only verdicts may come from the judge.
CASES = {
    "resume": ["pause", "continue", "write", "done", "complete"],
    "adopt": ["proposal", "uncertain", "pause", "continue", "write", "done", "complete"],
    "waiting": ["question", "waiting"],
    "cancel": ["abort"],
    "cancel-judge": ["pause", "abort-judge"],
    "override": ["pause", "steer-judge", "done"],
    "limit": ["pause", "continue", "pause", "continue", "pause"],
    "alias": ["pause", "continue", "done", "complete"],
    "yield": ["pause"],
}


def configure(home, url, plugins, case):
    agent = home / ".pi/agent"
    agent.mkdir(parents=True)
    packages = [str(ROOT)]
    for name in plugins:
        path = Path.home() / ".pi/agent/npm/node_modules" / name
        if not (path / "package.json").is_file():
            raise FileNotFoundError(path)
        packages.append(str(path))
    if case == "alias":
        packages.append(packages.pop(0))  # relay-menu rewrites model before keep-going observes it
    if case == "yield":
        legacy = agent / "extensions/pi-auto-goal"
        legacy.mkdir(parents=True)
        (legacy / "config.json").write_text(json.dumps({"enabled": True, "forcedDecision": "stop"}))

    settings = {"packages": packages, "retry": {"enabled": False}, "extensions": ["-builtin:llama.cpp"]}
    relay = {"id": "mock", "name": "mock", "baseUrl": url, "apiKey": "offline"}
    if case == "alias":
        relay["modelMap"] = {MODEL: ALIAS}
    profile = {"current": "mock", "relays": [relay], "defaults": {"headers": {"X-Mock-Relay": "yes"}}}
    # Pi alone reads models.json; with pi-relay-menu the extra header proves relay activation.
    provider = {"baseUrl": url, "apiKey": "offline", "api": "openai-responses",
                "models": [{"id": MODEL, "contextWindow": 128000, "maxTokens": 8192}]}
    (agent / "settings.json").write_text(json.dumps(settings))
    (agent / "models.json").write_text(json.dumps({"providers": {"openai": provider}}))
    (agent / "relay-profiles.json").write_text(json.dumps({"version": 1, "providers": {"openai": profile}}))
    return dict(HOME=str(home), PI_CODING_AGENT_DIR=str(agent), TMPDIR=str(home), PATH=os.environ["PATH"],
                LANG="en_US.UTF-8", PI_OFFLINE="1", PI_SKIP_VERSION_CHECK="1", npm_config_offline="true",
                ACP_AUTO_UPDATE="0", BILI_ADVISORY_CHECK="0", NODE_USE_ENV_PROXY="1", NO_PROXY="127.0.0.1,localhost",
                HTTP_PROXY="http://127.0.0.1:1", HTTPS_PROXY="http://127.0.0.1:1")


def stream(out, step, n):
    response = dict(id=f"resp_{n}", model=MODEL, object="response", status="in_progress", output=[],
                    created_at=int(time.time()))
    seq = 0

    def emit(kind, **fields):
        nonlocal seq
        seq += 1
        event = "response." + kind
        data = json.dumps(dict(type=event, sequence_number=seq, **fields))
        out.write(f"event: {event}\ndata: {data}\n\n".encode())

    emit("created", response=response)
    if step == "write":
        args = json.dumps({"path": "result.txt", "content": "OK"})
        item = dict(type="function_call", id="fc_1", call_id="call_1", name="write", arguments="", status="in_progress")
        emit("output_item.added", output_index=0, item=item)
        emit("function_call_arguments.delta", output_index=0, item_id=item["id"], delta=args)
        emit("function_call_arguments.done", output_index=0, item_id=item["id"], arguments=args)
        item.update(arguments=args)
    else:
        if step in VERDICTS:
            text = json.dumps(dict(decision=step, confidence=0.99, reason=VERDICTS[step]))
        else:
            text = {"proposal": PROPOSAL, "pause": f"Preparation step {n} finished. Next I will write the file.",
                    "done": "File written.", "question": "Which content should I write?"}[step]
        item = dict(type="message", id=f"msg_{n}", role="assistant", content=[], status="in_progress")
        part = dict(type="output_text", text="", annotations=[])
        index = dict(output_index=0, item_id=item["id"], content_index=0)
        emit("output_item.added", output_index=0, item=item)
        emit("content_part.added", **index, part=part)
        emit("output_text.delta", **index, delta=text)
        emit("output_text.done", **index, text=text)
        part.update(text=text)
        emit("content_part.done", **index, part=part)
        item.update(content=[part])
    item.update(status="completed")
    emit("output_item.done", output_index=0, item=item)
    usage = dict(input_tokens=25, output_tokens=12, total_tokens=37)
    emit("completed", response=dict(response, status="completed", output=[item], usage=usage))


def mock_handler(steps, seen, plugins, events, finished):
    class Responses(BaseHTTPRequestHandler):
        timeout = 5
        def log_message(self, *args):
            pass

        def do_POST(self):
            try:
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                judge = "KEEP_GOING_JUDGE" in json.dumps([body.get("instructions"), body["input"]])
                seen.append("judge" if judge else "main")
                model = ALIAS if steps is CASES["alias"] else MODEL
                assert self.path == "/v1/responses" and body["model"] == model, (self.path, body["model"], seen)
                if plugins:
                    assert self.headers.get("X-Mock-Relay") == "yes", "missing relay header"
                    if not judge:
                        assert any(t.get("name") == "ask_user_question" for t in body["tools"]), "missing questionnaire"
                assert len(seen) <= len(steps), f"unexpected request: {seen}"
                step = steps[len(seen) - 1]
                assert judge == (step in VERDICTS or step.endswith("-judge")), (step, seen)
                if not judge:
                    assert VERDICTS["continue"] not in json.dumps(body["input"]), "display reason leaked into model input"
                if step == "write" or (step == "done" and model == ALIAS):
                    assert "Automatic reminder" in json.dumps(body["input"]), "missing continuation message"
                if step == "steer-judge":
                    events.put({"type": "mock_steer"})
                    assert finished.wait(5), "follow-up was not acknowledged"
                    step = "continue"
                if step == "done" and "steer-judge" in steps:
                    assert "Stop now" in json.dumps(body["input"])
                    assert "Automatic reminder" not in json.dumps(body["input"])
                if judge:
                    assert not body.get("tools"), "judge unexpectedly has tools"
                    if steps is CASES["adopt"] and step != "uncertain":
                        entry = next(m for m in body["input"] if m.get("role") == "user")
                        snapshot = json.loads(entry["content"][0]["text"])
                        assert snapshot["request"] == ADOPT, snapshot
                        assert snapshot["context"] == [{"role": "user", "text": QUESTION},
                                                       {"role": "assistant", "text": PROPOSAL}], snapshot
                        if step == "complete":
                            assert [m["role"] for m in snapshot["progress"]] == ["assistant", "tool"], snapshot
                            assert snapshot["progress"][-1]["text"] == "write:ok", snapshot
                    else:
                        original = QUESTION if steps is CASES["adopt"] else TASK
                        assert original in json.dumps(body["input"]), "original request missing"
                if step in ("abort", "abort-judge"):
                    # Abort only once the real provider request is in flight.
                    events.put({"type": "mock_abort"})
                    finished.wait(30)
                    return
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.end_headers()
                stream(self.wfile, step, len(seen))
            except (BrokenPipeError, ConnectionResetError) as exc:
                # Steering cancels the in-flight check. Some transports close its
                # socket before the deliberately late verdict is written.
                if steps[len(seen) - 1] != "steer-judge":
                    events.put({"type": "mock_error", "error": repr(exc)})
                self.close_connection = True
            except Exception as exc:
                events.put({"type": "mock_error", "error": repr(exc)})
                self.close_connection = True

    return Responses


def rpc(proc, case, events, plugins, finished):
    def read():
        for line in proc.stdout:
            events.put(line)
        events.put(None)

    threading.Thread(target=read, daemon=True).start()
    deadline = time.monotonic() + 30
    pending = set()
    tools = []
    settled = False
    starts = 0

    def send(key, command, **fields):
        pending.add(key)
        proc.stdin.write(json.dumps(dict(id=key, type=command, **fields)).encode() + b"\n")
        proc.stdin.flush()

    send("commands", "get_commands")
    while True:
        try:
            raw = events.get(timeout=max(0, deadline - time.monotonic()))
        except queue.Empty:
            raise TimeoutError(f"{case}: pending={pending}, settled={settled}") from None
        if raw is None:
            assert proc.stdin.closed, "unexpected Pi exit"
            break
        event = json.loads(raw) if isinstance(raw, bytes) else raw
        kind = event["type"]
        assert not event.get("error") and event.get("notifyType") != "error", event
        if kind == "response":
            assert event["success"], event
            key = event["id"]
            pending.remove(key)
            if key == "commands":
                names = {cmd["name"] for cmd in event["data"]["commands"]}
                assert "keep-going" in names and ("auto-goal" in names) == (case == "yield"), names
                if plugins:
                    assert {"rtk", "websearch", "open-tui", "acp", "relay"} <= names, names
                send("enable", "prompt", message="/keep-going on")
            elif key == "enable":
                assert event["data"]["disposition"] == "handled", event
                if case == "limit":
                    send("limit", "prompt", message="/keep-going limit 2")
                elif case == "adopt":
                    send("proposal", "prompt", message=QUESTION)
                else:
                    send("task", "prompt", message=TASK)
            elif key == "limit":
                assert event["data"]["disposition"] == "handled", event
                send("task", "prompt", message=TASK)
            elif key == "task":
                assert event["data"]["disposition"] == "started", event
            elif key == "override":
                assert event["data"]["disposition"] == "queued", event
                finished.set()
        elif kind == "mock_steer":
            send("override", "prompt", message="Stop now", streamingBehavior="steer")
        elif kind == "mock_abort":
            send("abort", "abort")
        elif kind == "message_end":
            msg = event["message"]
            assert msg.get("stopReason") != "error", msg.get("errorMessage")
        elif kind == "tool_execution_end":
            assert not event["isError"], event
            tools.append(event["toolName"])
        elif kind == "agent_start":
            starts += 1
        elif kind == "agent_settled":
            if case == "adopt" and starts == 1:
                assert not event["aborted"]
                send("task", "prompt", message=ADOPT)
                continue
            assert starts == (2 if case == "adopt" else 1), f"unexpected agent_start count: {starts}"
            assert not settled and event["aborted"] == case.startswith("cancel"), event
            settled = True
        if settled and not pending and not proc.stdin.closed:
            proc.stdin.close()
    assert tools == (["write"] if case in ("resume", "adopt") else []), tools


def run(case, plugins):
    steps = CASES[case]
    seen = []
    events = queue.Queue()
    finished = threading.Event()
    handler = mock_handler(steps, seen, plugins, events, finished)
    with tempfile.TemporaryDirectory() as tmp, HTTPServer(("127.0.0.1", 0), handler) as server:
        home = Path(tmp)
        cwd = home / "work"
        cwd.mkdir()
        env = configure(home, f"http://127.0.0.1:{server.server_port}/v1", plugins, case)
        tools = "write,ask_user_question" if plugins else "write"
        cmd = ["pi", "--mode", "rpc", "--no-session", "--no-mcp", "-nc", "--tools", tools,
               "--provider", "openai", "--model", MODEL]
        if sys.platform == "darwin":
            policy = '(version 1)(allow default)(deny network-outbound (remote ip "*:*"))' \
                     '(allow network-outbound (remote ip "localhost:*"))'
            cmd = ["/usr/bin/sandbox-exec", "-p", policy, *cmd]
        with (home / "stderr").open("w+") as err, subprocess.Popen(
            cmd, cwd=cwd, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=err
        ) as proc:
            threading.Thread(target=server.serve_forever, args=(0.05,), daemon=True).start()
            try:
                rpc(proc, case, events, plugins, finished)
                code = proc.wait(timeout=3)
                assert code == 0, code
            finally:
                finished.set()
                if proc.poll() is None:
                    proc.kill()
                    proc.wait(timeout=3)
                server.shutdown()
                err.seek(0)
                diagnostics = err.read().strip()
                assert not diagnostics, diagnostics
        expected = ["judge" if step in VERDICTS or step.endswith("-judge") else "main" for step in steps]
        assert seen == expected, (expected, seen)
        result = cwd / "result.txt"
        if case in ("resume", "adopt"):
            assert result.read_bytes() == b"OK"
        else:
            assert not result.exists()
        print(f"ok {case}: {' -> '.join(seen)}", flush=True)


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Run without -O: these tests require assertions")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--with-plugins", action="store_true")
    args = parser.parse_args()
    for case in ("adopt", "resume", "waiting", "cancel", "cancel-judge", "override", "limit"):
        run(case, PLUGINS if args.with_plugins else ())
    if args.with_plugins:
        run("alias", PLUGINS)
        run("yield", PLUGINS + ("pi-auto-goal",))
