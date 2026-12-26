import test from "node:test";
import assert from "node:assert/strict";
import { visibleWidth } from "@earendil-works/pi-tui";
import manifest from "../package.json" with { type: "json" };
import cases from "./judge-cases.json" with { type: "json" };
import keepGoing from "../index.ts";

const verdict = (decision = "continue", confidence = 0.9, reason = "Tests remain") => JSON.stringify({ decision, confidence, reason });
const assistant = (text, stopReason = "stop") => ({ role: "assistant", content: [{ type: "text", text }], stopReason });
const user = (content, timestamp = 1) => ({ role: "user", content, timestamp });
const answer = text => ({ role: "toolResult", toolName: "ask_user_question", content: [{ type: "text", text }] });
const reply = raw => ({ ...assistant(raw), provider: "mock", model: "test", usage: { input: 10, output: 2, totalTokens: 12 } });

function freshFixture(raw = verdict(), commands = []) {
  const events = {}, calls = [], notices = [], costs = [], statuses = [];
  const controller = new AbortController();
  let command;
  keepGoing({
    on: (type, fn) => { events[type] = fn; },
    registerCommand: (name, cmd) => { assert.equal(name, "keep-going"); command = cmd; },
    getCommands: () => commands.map(name => ({ name, source: "extension", sourceInfo: { path: "mock" } })),
    registerEntryRenderer: (name, render) => { assert.equal(name, "keep-going-notice"); assert.equal(typeof render, "function"); },
    appendUsage: usage => costs.push(usage),
  });
  const ctx = {
    hasUI: true, model: { id: "test" }, signal: controller.signal, hasPendingMessages: () => false,
    ui: { notify: msg => notices.push(msg), setStatus: (key, status) => statuses.push([key, status]) },
    modelRegistry: {
      streamSimple(model, data, options) {
        calls.push({ model, data, options, input: JSON.parse(data.messages[0].content) });
        return { result: async () => typeof raw === "function" ? raw() : reply(raw) };
      },
    },
  };
  const emit = (name, event) => events[name](event, ctx);
  const input = (msg = user("Implement and test"), options = {}) => {
    emit("input", { source: "interactive", text: msg.content, ...options });
    emit("message_start", { message: msg });
  };
  emit("session_start", {});
  input();
  const turn = (text = "Part 1 done", history = [user("Implement and test")], changes = {}) => {
    const message = assistant(text);
    return emit("turn_end", {
      outcome: "completed", entries: [], continue: false, toolResults: [], message,
      context: { contextMessages: [...history, message], pendingMessages: [] }, ...changes,
    });
  };
  return { ctx, emit, input, turn, calls, notices, statuses, costs, controller, cmd: arg => command.handler(arg, ctx) };
}

async function enabledFixture(...args) {
  const f = freshFixture(...args);
  await f.cmd("on");
  f.notices.length = 0;
  return f;
}

test("defaults: no checks until enabled, then verbose verdicts", async () => {
  const f = freshFixture(verdict("waiting", 1, "Worker pending"));
  await f.cmd("lang zh");
  await f.cmd("status");
  assert.match(f.notices.at(-1), /已关闭[\s\S]*详细/);
  assert.equal(await f.turn(), undefined);
  assert.equal(f.calls.length, 0);
  await f.cmd("on");
  f.input();
  await f.turn();
  assert.match(f.notices.at(-1), /等待后台任务\n  原因: Worker pending\n  耗时: \d+\.\ds · 12 tokens/);
});

test("one native continuation; preserve drafts, usage and current model, never inject judge text", async () => {
  const f = await enabledFixture();
  await f.cmd("mode normal");
  const draft = { type: "custom", customType: "other", data: 4 };
  const result = await f.turn(undefined, undefined, { entries: [draft] });
  assert.equal(result.continue, true);
  assert.equal(result.entries.length, 2);
  assert.deepEqual(result.entries[0], draft);
  assert.equal(result.entries[1].display, false);
  assert.equal(result.entries[1].type, "custom_message");
  assert.doesNotMatch(JSON.stringify(result), /Tests remain/);
  assert.match(f.notices.at(-1), /1\/5 · Tests remain/);
  assert.equal(f.calls[0].model, f.ctx.model);
  assert.equal(f.calls[0].options.toolChoice, "none");
  assert.equal(f.calls[0].options.maxRetries, 0);
  assert.equal(f.calls[0].options.cacheRetention, undefined);
  assert.equal(f.calls[0].options.headers, undefined);
  assert.equal(f.costs[0].kind, "keep-going");
  assert.equal(f.statuses.filter(([key]) => key === "keep-going").at(-1)[1], undefined);
});

for (const label of ["complete", "blocked", "waiting", "need_user", "no_progress", "uncertain"]) {
  test(`no continuation for ${label}`, async () => {
    const f = await enabledFixture(verdict(label));
    assert.equal(await f.turn(), undefined);
    assert.equal(f.calls.length, 1);
  });
}

test("low confidence, invalid, truncated and failed checks stop with a warning", async () => {
  for (const raw of [verdict("continue", .79), verdict("continue", 1.1), verdict("continue", "1"),
    "not JSON", "null", verdict("maybe"), "{}", () => assistant(verdict(), "length"),
    () => { throw Error("secret"); }]) {
    const f = await enabledFixture(raw);
    assert.equal(await f.turn(), undefined);
    assert.equal(f.notices.length, 1);
    assert.doesNotMatch(f.notices[0], /secret/);
  }
});

test("skip abort, failed or truncated replies, pending work, natural tool loops and other continuations", async () => {
  const f = await enabledFixture();
  for (const patch of [{ outcome: "error" }, { outcome: "aborted" }, { continue: true }, { toolResults: [{}] },
    { context: { pendingMessages: [{}] } }, { message: assistant("...", "length") },
    { message: { ...assistant(""), content: [{ type: "toolCall" }] } }]) {
    assert.equal(await f.turn(undefined, undefined, patch), undefined);
  }
  f.ctx.hasPendingMessages = () => true;
  await f.turn();
  f.ctx.hasPendingMessages = () => false;
  f.controller.abort();
  await f.turn();
  assert.equal(f.calls.length, 0);
});

test("scope: order answers, tools, stages and corrections; never send raw logs or reminders", async () => {
  const f = await enabledFixture();
  const extra = user("Don't publish", 2);
  f.input(extra, { streamingBehavior: "steer" });
  await f.turn("Tests remain", [user("Implement and test"), answer("Only local"),
    { role: "toolResult", toolName: "bash", content: "sensitive output" }, assistant("Implemented"),
    { role: "custom", customType: "keep-going", content: "hidden reminder" }, extra]);
  assert.deepEqual(f.calls[0].input, {
    context: [], request: "Implement and test", progress: [
      { role: "answer", text: "Only local" }, { role: "tool", text: "bash:ok" },
      { role: "assistant", text: "Implemented" }, { role: "user", text: "Don't publish" },
    ], reply: "Tests remain",
  });
});

// Expected decisions are mocked, not predictions. Verify exactly what the judge
// sees (no label leakage), and how the extension handles each reference label.
for (const { id, expected, ...data } of cases) {
  test(`offline ${id}: evidence and routing for ${expected}`, async () => {
    const f = await enabledFixture(verdict(expected));
    const request = user(data.request, 100);
    f.input(request);
    const message = ({ role, text }, i) => role === "user" ? user(text, i + 2) : ({ assistant, answer })[role](text);
    const result = await f.turn(data.reply, [...data.context.map(message), request, ...data.progress.map(message)]);
    assert.equal(f.calls.length, 1);
    assert.deepEqual(f.calls[0].input, data);
    assert.equal(!!result?.continue, expected === "continue");
    assert.equal(f.notices.length, 1);
  });
}

test("bound prior exchanges, preserve prior answers and exclude tool data, thinking and summary text", async () => {
  const f = await enabledFixture();
  const proposal = assistant("First option" + "x".repeat(5000) + "Second option");
  proposal.content.push({ type: "thinking", thinking: "private" });
  await f.turn("A", [user("old", 0), { role: "compactionSummary", summary: "private" },
    user("Which options?", 2), answer("Local only"), { role: "toolResult", toolName: "read", content: "private" },
    proposal, user("按你的建议做吧")]);
  const { context } = f.calls[0].input;
  assert.equal(context.length, 3);
  assert.deepEqual(context[1], { role: "answer", text: "Local only" });
  assert.match(context[2].text, /^First option.*\n\[…omitted…\]\n.*Second option$/);
  assert.doesNotMatch(JSON.stringify(context), /private|old|read/);
  assert.ok(JSON.stringify(context).length < 4800);
});

test("only recent anchored turns; never walk through a cancellation or a lost constraint", async () => {
  for (const boundary of [user("暂停", 6), answer("User declined to answer questions"),
      user("x".repeat(4801), 6), user("[acp_delegate completed] note", 6), { role: "branchSummary" }]) {
    const f = await enabledFixture();
    await f.turn("A", [user("old", 5), boundary, assistant("orphan"), user("按你的建议做吧")]);
    assert.deepEqual(f.calls[0].input.context, []);
  }
  const f = await enabledFixture();
  await f.turn("A", [...[2,3,4,5].flatMap(n => [user(`Q${n}`, n), assistant(`A${n}`)]), user("go ahead")]);
  assert.deepEqual(f.calls[0].input.context.map(m => m.text), ["Q3", "A3", "Q4", "A4", "Q5", "A5"]);
});

test("long prior runs keep the user constraint and final proposal ahead of interim stages", async () => {
  const f = await enabledFixture();
  await f.turn("A", [user("Give local-only recommendations", 5),
    ...Array.from({ length: 10 }, () => assistant("stage".repeat(200))),
    assistant("Recommendation: " + "a".repeat(3000)), user("按你的建议做吧")]);
  const { context } = f.calls[0].input;
  assert.equal(context[0].text, "Give local-only recommendations");
  assert.match(context.at(-1).text, /^Recommendation:/);
  assert.ok(context.reduce((n, m) => n + m.text.length, 0) <= 4800);
});

test("bound progress without dropping intervening user constraints", async () => {
  const f = await enabledFixture();
  const steps = Array.from({ length: 28 }, (_, i) => ({ role: "toolResult", toolName: `tool${i}`, isError: i === 4 }));
  await f.turn("A", [user("Do it"), assistant("early"), user("Don't publish", 2), ...steps,
    assistant("a"), assistant("b"), answer("Keep private"), assistant("c"), assistant("d")]);
  const { progress } = f.calls[0].input;
  assert.equal(progress.length, 30);
  assert.equal(progress[0].text, "Don't publish");
  assert.equal(progress[1].text, "tool4:error");
  assert.deepEqual(progress.slice(-5).map(m => m.text), ["a", "b", "Keep private", "c", "d"]);
});

test("explicit continue keeps previous constraints; no guessing after compaction", async () => {
  const f = await enabledFixture();
  const next = user("继续", 4);
  f.input(next);
  await f.turn("Phase two", [next]);
  await f.turn("Phase two", [user("Local only"), assistant("Phase one"), next]);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].input.request, "继续");
  assert.deepEqual(f.calls[0].input.context, [{ role: "user", text: "Local only" }, { role: "assistant", text: "Phase one" }]);
});

test("declines, missing goal, stop, oversize or image requests are not sent to the judge", async () => {
  const f = await enabledFixture();
  for (const messages of [[user("task"), answer("User declined to answer questions")],
    [user("task"), { ...answer("note"), details: { cancelled: true } }], [], [user("停止")],
    [user("不用做了")], [user("task"), answer("x".repeat(4001))], [user("task"), { role: "compactionSummary" }],
    [user("Stop now")], [user("x".repeat(12001))], [user([{ type: "image" }, { type: "text", text: "what?" }])]]) {
    assert.equal(await f.turn("Paused", messages), undefined);
  }
  assert.equal(f.calls.length, 0);
});

test("extension events, delegate notifications and headless runs never start a chain", async () => {
  const f = await enabledFixture();
  f.input(user("notification"), { source: "extension" });
  await f.turn();
  f.input();
  f.emit("before_agent_start", { messageType: "custom" });
  await f.turn();
  f.input();
  await f.turn("Paused", [user("[acp_delegate completed] something")]);
  f.ctx.hasUI = false;
  await f.turn();
  assert.equal(f.calls.length, 0);
});

test("legacy auto-goal always owns the run, including after /keep-going on", async () => {
  const f = freshFixture(verdict(), ["config:auto-goal"]);
  await f.cmd("on");
  await f.turn();
  assert.match(f.notices.at(-1), /pi-auto-goal/);
  assert.equal(f.calls.length, 0);
});

test("duplicate stop and budget survive steering; fresh prompt has fresh budget", async () => {
  const f = await enabledFixture();
  await f.cmd("limit 2");
  await f.cmd("limit 12");
  assert.ok((await f.turn()).continue);
  assert.equal(await f.turn("Part  1 done"), undefined);
  assert.ok((await f.turn("Part 2 done")).continue);
  f.input(user("one more thing", 2), { streamingBehavior: "steer" });
  assert.equal(await f.turn("Part 3 done"), undefined);
  f.input();
  assert.ok((await f.turn()).continue);
  assert.equal(f.calls.length, 3);
});

test("late verdict ignored after abort, queued work, user override, shutdown or off", async () => {
  for (const cancel of [f => f.controller.abort(), f => { f.ctx.hasPendingMessages = () => true; },
    f => f.input(), f => f.emit("session_shutdown", {}), f => f.cmd("off")]) {
    const { promise, resolve } = Promise.withResolvers();
    const f = await enabledFixture(() => promise);
    const result = f.turn();
    assert.equal(f.calls.length, 1);
    await cancel(f);
    resolve(reply(verdict()));
    assert.equal(await result, undefined);
    assert.equal(f.statuses.filter(([key]) => key === "keep-going").at(-1)[1], undefined);
  }
});

test("deadline works even if the provider never returns", async t => {
  const deadline = new AbortController();
  t.mock.method(AbortSignal, "timeout", ms => { assert.equal(ms, 30_000); return deadline.signal; });
  const f = await enabledFixture(() => new Promise(() => {}));
  await f.cmd("lang en");
  const pending = f.turn();
  deadline.abort();
  assert.equal(await pending, undefined);
  assert.match(f.notices.at(-1), /timed out/);
});

test("persistent footer indicator mirrors on/off commands, language, and session reload", async () => {
  const f = freshFixture();
  const indicator = () => f.statuses.filter(([key]) => key === "keep-going-toggle").at(-1)?.[1];
  await f.cmd("lang en");
  assert.equal(indicator(), "Keep Going: OFF");
  await f.cmd("lang zh");
  assert.equal(indicator(), "自动接续：关闭");
  await f.cmd("on");
  assert.equal(indicator(), "自动接续：开启");
  f.emit("session_start", {});
  assert.equal(indicator(), "自动接续：开启");
  await f.cmd("off");
  assert.equal(indicator(), "自动接续：关闭");
});

test("language switching, status, opt-out and billion-context auxiliary header", async () => {
  const f = await enabledFixture(verdict(), ["acp"]);
  await f.cmd("lang zh");
  await f.cmd("off");
  assert.match(f.notices.at(-1), /已关闭/);
  await f.turn();
  assert.equal(f.calls.length, 0);
  await f.cmd("on");
  assert.match((await f.turn()).entries[0].content, /自动提醒/);
  assert.equal(f.calls[0].options.headers["x-bili-passthrough"], "1");
  await f.cmd("lang en");
  await f.cmd("");
  assert.match(f.notices.at(-1), /This request\s+1\/5/);
  assert.match(f.calls[0].data.systemPrompt, /Simplified Chinese/);
});

test("normal: quiet for single replies, one summary after actual continuations", async () => {
  const f = await enabledFixture(() => reply(verdict(f.calls.length === 2 ? "continue" : "complete")));
  await f.cmd("mode normal");
  await f.cmd("lang en");
  f.notices.length = 0;
  await f.turn("First complete");
  assert.equal(f.notices.length, 0);
  f.input();
  await f.turn("In progress");
  await f.turn("Second complete");
  assert.equal(f.notices.length, 2);
  assert.match(f.notices.at(-1), /Auto-resumed 1 time/);
  assert.match(f.calls[1].data.systemPrompt, /reason in English/);
  f.input();
  await f.cmd("status");
  assert.match(f.notices.at(-1), /This request +0\/5[\s\S]*Checks +3\nContinuations +1\nJudge usage +36 tokens/);
  f.emit("session_start", {});
  await f.cmd("status");
  assert.match(f.notices.at(-1), /No checks yet[\s\S]*Checks +0\nContinuations +0\nJudge usage +0 tokens/);
});

test("quiet suppresses progress and success but keeps caps, warnings and statistics", async () => {
  const f = await enabledFixture();
  for (const arg of ["lang en", "mode quiet", "limit 1"]) await f.cmd(arg);
  f.notices.length = 0;
  assert.ok((await f.turn()).continue);
  assert.deepEqual(f.statuses.filter(([key]) => key !== "keep-going-toggle"), []);
  assert.deepEqual(f.notices, []);
  await f.turn("Next");
  assert.match(f.notices[0], /Limit reached \(1\/1\).*\/keep-going limit 4/);
  await f.cmd("status");
  assert.match(f.notices.at(-1), /Quiet[\s\S]*Limit reached[\s\S]*12 tokens/);
  f.input();
  await f.cmd("limit 10");
  await f.turn("Repeat");
  await f.turn("Repeat");
  assert.match(f.notices.at(-1), /Repeated reply/);
});

test("verbose reports non-continuations and timing; invalid mode is rejected", async () => {
  const f = await enabledFixture(verdict("waiting", 1, "Worker pending"));
  for (const arg of ["lang zh", "mode verbose", "mode loud"]) await f.cmd(arg);
  assert.match(f.notices.at(-1), /命令无效/);
  assert.equal(await f.turn(), undefined);
  assert.match(f.notices.at(-1), /等待后台任务\n  原因: Worker pending\n  耗时: \d+\.\ds · 12 tokens/);
});

test("display-only reason: sanitize controls, bound columns, preserve TUI drafts and isolate model context", async () => {
  const f = await enabledFixture(verdict("continue", 1, "\x1b[31mTest\x1b[0m\n\u202e\x1b]0;title\x07\t" + "中文".repeat(100)));
  await f.cmd("mode normal");
  f.ctx.mode = "tui";
  f.ctx.ui.theme = { fg: (_, str) => str };
  const draft = { type: "custom", customType: "other", data: 4 };
  const { entries } = await f.turn(undefined, undefined, { entries: [draft] });
  assert.deepEqual(entries[0], draft);
  assert.equal(entries[1].type, "custom");
  const notice = entries[1].data.message;
  assert.match(notice, /Test 中文/);
  assert.doesNotMatch(notice, /[\p{Cc}\p{Cf}]|title/u);
  assert.ok(visibleWidth(notice.split(" · ").at(-1)) <= 54);
  assert.equal(entries[2].type, "custom_message");
  assert.doesNotMatch(JSON.stringify(entries[2]), /Test|中文/);
  f.ctx.mode = "rpc";
  await f.cmd("lang en");
  await f.cmd("status");
  const status = f.notices.at(-1);
  assert.doesNotMatch(status, /\x1b|\u202e|title/);
  assert.ok(visibleWidth(status.match(/Reason  (.*)/)[1]) <= 96);
});

test("TUI settings apply atomically; cancel discards, narrow lines fit", async () => {
  const f = await enabledFixture();
  await f.cmd("lang en");
  f.ctx.mode = "tui";
  let closed = false;
  f.ctx.ui.custom = factory => {
    const view = factory({ requestRender() {} }, { fg: (_, str) => str, bold: str => str }, {
      matches: (key, id) => id.endsWith(`.${key}`), getKeys: id => [id.split(".").at(-1)],
    }, () => { closed = true; });
    const send = (...keys) => keys.forEach(k => view.handleInput(k));
    const read = () => view.render(40).join("\n");
    assert.ok(read().includes(`v${manifest.version}`));
    send("confirm", "cursorLeft", "down", "cursorRight", "down", "cursorRight", "down", "cursorLeft", "confirm");
    assert.match(read(), /已关闭[\s\S]*0\/6[\s\S]*安静[\s\S]*简体中文/);
    send("confirm", "cursorLeft", "cancel");
    assert.match(read(), /已关闭/);
    for (const w of [10, 24, 38, 80]) assert.ok(view.render(w).every(line => visibleWidth(line) <= w));
    send("cancel");
  };
  await f.cmd("");
  assert.equal(closed, true);
  await f.turn();
  assert.equal(f.calls.length, 0);
});
