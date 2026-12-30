import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const AUTOMATION_MODULE = pathToFileURL(
  resolve(ROOT, "npm/athena-opencode/automation.js"),
).href;
const { installAutomation } = await import(AUTOMATION_MODULE);

const SESSION_ID = "ses_root";
const LEARNING_METADATA = {
  "athena-opencode": { kind: "automatic-learn" },
};

async function waitFor(predicate, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error("Timed out waiting for the test condition.");
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 1));
  }
}

class FakeEvents {
  #closed = false;
  #pulls = 0;
  #queue = [];
  #signal = undefined;
  #waiters = [];

  get pulls() {
    return this.#pulls;
  }

  subscribe(options = {}) {
    this.#signal = options.signal;
    if (this.#signal) {
      if (this.#signal.aborted) this.close();
      else {
        this.#signal.addEventListener("abort", () => this.close(), {
          once: true,
        });
      }
    }
    return {
      [Symbol.asyncIterator]: () => ({
        next: () => {
          if (this.#closed) {
            return Promise.resolve({ done: true, value: undefined });
          }
          this.#pulls += 1;
          if (this.#queue.length > 0) {
            return Promise.resolve({
              done: false,
              value: this.#queue.shift(),
            });
          }
          return new Promise((resolvePromise) => {
            this.#waiters.push(resolvePromise);
          });
        },
        return: () => {
          this.close();
          return Promise.resolve({ done: true, value: undefined });
        },
      }),
    };
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    for (const resolvePromise of this.#waiters.splice(0)) {
      resolvePromise({ done: true, value: undefined });
    }
  }

  async started() {
    await waitFor(() => this.#pulls > 0 || this.#closed);
  }

  async push(event) {
    if (this.#closed) throw new Error("The event stream is closed.");
    await this.started();
    const previous = this.#pulls;
    const waiter = this.#waiters.shift();
    const item = { done: false, value: event };
    if (waiter) waiter(item);
    else this.#queue.push(event);
    await waitFor(() => this.#pulls > previous || this.#closed);
  }
}

function createHarness(overrides = {}) {
  const hooks = new Map();
  const calls = {
    get: [],
    generate: [],
    prompt: [],
    hook: [],
    dispose: [],
    subscribe: [],
  };
  const warnings = [];
  const events = new FakeEvents();
  const failHooks = new Set(overrides.failHooks ?? []);
  const get =
    overrides.get ??
    (async ({ sessionID }) => ({
      id: sessionID,
    }));
  const generate = overrides.generate ?? (async () => ({ text: "SKIP" }));
  const prompt = overrides.prompt ?? (async () => ({}));
  const context = {
    session: {
      get: async (input) => {
        calls.get.push(input);
        return get(input);
      },
      generate: async (input, options) => {
        calls.generate.push({ input, options });
        return generate(input, options);
      },
      prompt: async (input, options) => {
        calls.prompt.push({ input, options });
        return prompt(input, options);
      },
      hook: async (name, callback) => {
        calls.hook.push(name);
        if (failHooks.has(name)) throw new Error(`hook ${name} is unavailable`);
        hooks.set(name, callback);
        return {
          dispose: async () => {
            calls.dispose.push(name);
            if (hooks.get(name) === callback) hooks.delete(name);
          },
        };
      },
    },
    event: {
      subscribe: (options) => {
        calls.subscribe.push(options);
        return events.subscribe(options);
      },
    },
  };
  const options = {
    warn: (message) => warnings.push(message),
    classifierTimeoutMs: overrides.classifierTimeoutMs ?? 1000,
    ...(overrides.skillsAvailable === undefined
      ? {}
      : { skillsAvailable: overrides.skillsAvailable }),
  };
  return {
    context,
    hooks,
    calls,
    warnings,
    events,
    options,
    install: () => installAutomation(context, options),
  };
}

async function invokePrompt(harness, input = {}) {
  const hook = harness.hooks.get("prompt");
  assert.equal(typeof hook, "function", "The prompt hook is registered.");
  const event = {
    sessionID: input.sessionID ?? SESSION_ID,
    messageID: input.messageID ?? "msg_1",
    prompt: {
      text: input.text ?? "Implement a new feature.",
      ...(input.skills ? { skills: input.skills } : {}),
    },
    ...(input.metadata ? { metadata: input.metadata } : {}),
  };
  await hook(event);
  return event;
}

async function invokeIdle(harness, sessionID = SESSION_ID, background = []) {
  const hook = harness.hooks.get("experimental.idle");
  assert.equal(typeof hook, "function", "The idle hook is registered.");
  await hook({ sessionID, background });
}

async function pushEvent(harness, type, data) {
  await harness.events.push({
    id: "evt_test",
    type,
    created: Date.now(),
    data,
  });
}

async function finishSuccessfulTurn(
  harness,
  sessionID = SESSION_ID,
  background = [],
) {
  await pushEvent(harness, "session.execution.started", { sessionID });
  await invokeIdle(harness, sessionID, background);
  await pushEvent(harness, "session.execution.succeeded", { sessionID });
}

test("attaches the advise skill when the classifier selects ADVISE", async () => {
  const harness = createHarness({
    generate: async () => ({ text: "ADVISE" }),
  });
  const cleanup = await harness.install();
  try {
    await harness.events.started();
    const event = await invokePrompt(harness, {
      text: "Plan a migration for the image store.",
    });

    assert.equal(harness.calls.generate.length, 1);
    const generated = harness.calls.generate[0];
    assert.equal(generated.input.sessionID, SESSION_ID);
    assert.match(generated.input.prompt, /Plan a migration for the image store\./);
    assert.ok(generated.options.signal instanceof AbortSignal);
    assert.deepEqual(event.prompt.skills, [{ id: "advise" }]);
    assert.deepEqual(harness.warnings, []);
  } finally {
    await cleanup();
  }
});

test("leaves the prompt unchanged when the classifier selects SKIP", async () => {
  const harness = createHarness({
    generate: async () => ({ text: "SKIP" }),
  });
  const cleanup = await harness.install();
  try {
    await harness.events.started();
    const skills = [{ id: "repo-review" }];
    const event = await invokePrompt(harness, {
      text: "Continue with the existing plan.",
      skills,
    });

    assert.equal(harness.calls.generate.length, 1);
    assert.deepEqual(event.prompt.skills, [{ id: "repo-review" }]);
    assert.equal(event.prompt.skills, skills);
  } finally {
    await cleanup();
  }
});

test("keeps an explicit advise attachment without another model call", async () => {
  const harness = createHarness({
    generate: async () => {
      throw new Error("The classifier must not run.");
    },
  });
  const cleanup = await harness.install();
  try {
    await harness.events.started();
    const event = await invokePrompt(harness, {
      text: "Review the existing plan.",
      skills: [{ id: "advise" }],
    });

    assert.equal(harness.calls.generate.length, 0);
    assert.deepEqual(event.prompt.skills, [{ id: "advise" }]);
  } finally {
    await cleanup();
  }
});

test("keeps an explicit learn attachment without another model call", async () => {
  const harness = createHarness({
    generate: async () => {
      throw new Error("The classifier must not run.");
    },
  });
  const cleanup = await harness.install();
  try {
    await harness.events.started();
    const skills = [{ id: "learn" }];
    const event = await invokePrompt(harness, {
      text: "Preserve this lesson.",
      skills,
    });
    await finishSuccessfulTurn(harness);

    assert.equal(harness.calls.generate.length, 0);
    assert.equal(harness.calls.prompt.length, 0);
    assert.deepEqual(event.prompt.skills, [{ id: "learn" }]);
    assert.equal(event.prompt.skills, skills);
  } finally {
    await cleanup();
  }
});

test("fails open when the advice classifier is unusable", async () => {
  const timeoutSignals = [];
  const cases = [
    {
      name: "malformed verdict",
      generate: async () => ({ text: "Maybe" }),
      classifierTimeoutMs: 1000,
    },
    {
      name: "model failure",
      generate: async () => {
        throw new Error("model unavailable");
      },
      classifierTimeoutMs: 1000,
    },
    {
      name: "timeout",
      generate: (_input, options) => {
        timeoutSignals.push(options.signal);
        return new Promise((_resolve, reject) => {
          options.signal.addEventListener(
            "abort",
            () => reject(options.signal.reason ?? new Error("aborted")),
            { once: true },
          );
        });
      },
      classifierTimeoutMs: 15,
    },
    {
      name: "hung call",
      generate: () => new Promise(() => {}),
      classifierTimeoutMs: 15,
    },
  ];

  for (const item of cases) {
    const harness = createHarness({
      generate: item.generate,
      classifierTimeoutMs: item.classifierTimeoutMs,
    });
    const cleanup = await harness.install();
    try {
      await harness.events.started();
      const event = await invokePrompt(harness, {
        text: "Continue the current plan.",
      });

      assert.equal(event.prompt.skills, undefined, item.name);
      assert.ok(harness.warnings.length > 0, item.name);
    } finally {
      await cleanup();
    }
  }
  assert.equal(timeoutSignals[0].aborted, true);
});

test("leaves prompts unchanged when the Athena skills are not installed", async () => {
  const harness = createHarness({ skillsAvailable: false });
  const cleanup = await harness.install();
  try {
    assert.equal(typeof cleanup, "function");
    assert.ok(
      harness.warnings.some((message) => /skills are not installed/i.test(message)),
    );
    assert.equal(harness.calls.hook.length, 0);
    assert.equal(harness.calls.subscribe.length, 0);
  } finally {
    await cleanup();
  }
});

test("skips automatic behavior for internal learning prompts and child sessions", async () => {
  const internal = createHarness({
    generate: async () => {
      throw new Error("The classifier must not run.");
    },
  });
  let cleanup = await internal.install();
  try {
    await internal.events.started();
    await invokePrompt(internal, {
      text: "Analyze the completed session for reusable lessons.",
      metadata: LEARNING_METADATA,
    });
    await finishSuccessfulTurn(internal);

    assert.equal(internal.calls.get.length, 0);
    assert.equal(internal.calls.generate.length, 0);
    assert.equal(internal.calls.prompt.length, 0);
  } finally {
    await cleanup();
  }

  const child = createHarness({
    get: async ({ sessionID }) => ({
      id: sessionID,
      parentID: "ses_parent",
    }),
    generate: async () => {
      throw new Error("The classifier must not run.");
    },
  });
  cleanup = await child.install();
  try {
    await child.events.started();
    const event = await invokePrompt(child, {
      sessionID: "ses_child",
      text: "Continue the subagent task.",
    });
    await finishSuccessfulTurn(child, "ses_child");

    assert.equal(event.prompt.skills, undefined);
    assert.equal(child.calls.generate.length, 0);
    assert.equal(child.calls.prompt.length, 0);
  } finally {
    await cleanup();
  }
});

test("submits one marked read-only learn prompt after successful work", async () => {
  const harness = createHarness();
  const cleanup = await harness.install();
  try {
    await harness.events.started();
    await invokePrompt(harness);
    await finishSuccessfulTurn(harness);

    assert.equal(harness.calls.prompt.length, 1);
    const learning = harness.calls.prompt[0].input;
    assert.equal(learning.sessionID, SESSION_ID);
    assert.deepEqual(learning.skills, [{ id: "learn" }]);
    assert.deepEqual(learning.metadata, LEARNING_METADATA);
    assert.match(learning.text, /read-only/i);
    assert.match(learning.text, /do not/i);
    assert.match(learning.text, /pull request/i);

    const classifierCalls = harness.calls.generate.length;
    await invokePrompt(harness, {
      text: learning.text,
      skills: learning.skills,
      metadata: learning.metadata,
    });
    await finishSuccessfulTurn(harness);

    assert.equal(harness.calls.generate.length, classifierCalls);
    assert.equal(harness.calls.prompt.length, 1);
  } finally {
    await cleanup();
  }
});

test("defers learning analysis while background work is active", async () => {
  const harness = createHarness();
  const cleanup = await harness.install();
  try {
    await harness.events.started();
    await invokePrompt(harness);
    await finishSuccessfulTurn(harness, SESSION_ID, [
      { kind: "shell", sessionID: SESSION_ID, shellID: "sh_1", command: "sleep 1" },
    ]);
    assert.equal(harness.calls.prompt.length, 0);

    await finishSuccessfulTurn(harness);
    assert.equal(harness.calls.prompt.length, 1);
  } finally {
    await cleanup();
  }
});

test("does not learn from failed, interrupted, or idle-less executions", async () => {
  const terminalEvents = [
    ["session.execution.failed", { error: { message: "failed" } }],
    ["session.execution.interrupted", { reason: "user" }],
  ];
  for (const [type, extra] of terminalEvents) {
    const harness = createHarness();
    const cleanup = await harness.install();
    try {
      await harness.events.started();
      await invokePrompt(harness);
      await invokeIdle(harness);
      await pushEvent(harness, type, { sessionID: SESSION_ID, ...extra });
      await pushEvent(harness, "session.execution.succeeded", {
        sessionID: SESSION_ID,
      });
      await finishSuccessfulTurn(harness);

      assert.equal(harness.calls.prompt.length, 0, type);
    } finally {
      await cleanup();
    }
  }

  const idleLess = createHarness();
  const cleanup = await idleLess.install();
  try {
    await idleLess.events.started();
    await invokePrompt(idleLess);
    await pushEvent(idleLess, "session.execution.started", {
      sessionID: SESSION_ID,
    });
    await pushEvent(idleLess, "session.execution.succeeded", {
      sessionID: SESSION_ID,
    });

    assert.equal(idleLess.calls.prompt.length, 0);
  } finally {
    await cleanup();
  }
});

test("admits one learning turn for repeated idle notifications", async () => {
  const harness = createHarness();
  const cleanup = await harness.install();
  try {
    await harness.events.started();
    await invokePrompt(harness);
    await pushEvent(harness, "session.execution.started", {
      sessionID: SESSION_ID,
    });
    await invokeIdle(harness);
    await invokeIdle(harness);
    await pushEvent(harness, "session.execution.succeeded", {
      sessionID: SESSION_ID,
    });

    assert.equal(harness.calls.prompt.length, 1);
  } finally {
    await cleanup();
  }
});

test("suppresses automatic learning for explicit learn use", async () => {
  const attached = createHarness({
    generate: async () => {
      throw new Error("The classifier must not run.");
    },
  });
  let cleanup = await attached.install();
  try {
    await attached.events.started();
    await invokePrompt(attached, {
      text: "Preserve this lesson.",
      skills: [{ id: "learn" }],
    });
    await finishSuccessfulTurn(attached);

    assert.equal(attached.calls.generate.length, 0);
    assert.equal(attached.calls.prompt.length, 0);
  } finally {
    await cleanup();
  }

  const activated = createHarness();
  cleanup = await activated.install();
  try {
    await activated.events.started();
    await invokePrompt(activated, { text: "Preserve this lesson." });
    await pushEvent(activated, "session.skill.activated", {
      sessionID: SESSION_ID,
      id: "learn",
      name: "learn",
      text: "skill content",
    });
    await finishSuccessfulTurn(activated);

    assert.equal(activated.calls.prompt.length, 0);
  } finally {
    await cleanup();
  }
});

test("keeps learning analysis after explicit advise use", async () => {
  const harness = createHarness();
  const cleanup = await harness.install();
  try {
    await harness.events.started();
    await invokePrompt(harness, {
      text: "Review the existing plan.",
      skills: [{ id: "advise" }],
    });
    await finishSuccessfulTurn(harness);

    assert.equal(harness.calls.generate.length, 0);
    assert.equal(harness.calls.prompt.length, 1);
  } finally {
    await cleanup();
  }
});

test("analyzes each later successful user turn once", async () => {
  const harness = createHarness();
  const cleanup = await harness.install();
  try {
    await harness.events.started();
    await invokePrompt(harness, { text: "First task." });
    await finishSuccessfulTurn(harness);
    assert.equal(harness.calls.prompt.length, 1);

    const firstLearning = harness.calls.prompt[0].input;
    await invokePrompt(harness, {
      text: firstLearning.text,
      skills: firstLearning.skills,
      metadata: firstLearning.metadata,
    });
    await finishSuccessfulTurn(harness);
    assert.equal(harness.calls.prompt.length, 1);

    await invokePrompt(harness, { text: "Second task." });
    await finishSuccessfulTurn(harness);
    assert.equal(harness.calls.prompt.length, 2);
  } finally {
    await cleanup();
  }
});

test("keeps automatic learning admission failures non-fatal", async () => {
  const harness = createHarness({
    prompt: async () => {
      throw new Error("learn skill unavailable");
    },
  });
  const cleanup = await harness.install();
  try {
    await harness.events.started();
    await invokePrompt(harness);
    await finishSuccessfulTurn(harness);

    assert.equal(harness.calls.prompt.length, 1);
    assert.ok(harness.warnings.some((message) => /automatic learning/i.test(message)));

    await invokePrompt(harness, { text: "Another task." });
    await finishSuccessfulTurn(harness);
    assert.equal(harness.calls.prompt.length, 2);
  } finally {
    await cleanup();
  }
});

test("clears pending analysis when a session is deleted", async () => {
  const harness = createHarness();
  const cleanup = await harness.install();
  try {
    await harness.events.started();
    await invokePrompt(harness);
    await pushEvent(harness, "session.deleted", { sessionID: SESSION_ID });
    await finishSuccessfulTurn(harness);

    assert.equal(harness.calls.prompt.length, 0);
  } finally {
    await cleanup();
  }
});

test("ignores unrelated skill activations", async () => {
  const harness = createHarness();
  const cleanup = await harness.install();
  try {
    await harness.events.started();
    await invokePrompt(harness);
    await pushEvent(harness, "session.skill.activated", {
      sessionID: SESSION_ID,
      id: "advise",
      name: "advise",
      text: "skill content",
    });
    await finishSuccessfulTurn(harness);

    assert.equal(harness.calls.prompt.length, 1);
  } finally {
    await cleanup();
  }
});

test("registers hooks independently when one hook is unavailable", async () => {
  for (const failedHook of ["prompt", "experimental.idle"]) {
    const harness = createHarness({ failHooks: [failedHook] });
    const cleanup = await harness.install();
    try {
      await harness.events.started();
      assert.equal(typeof cleanup, "function", failedHook);
      assert.ok(
        harness.warnings.some((message) => message.includes(failedHook)),
        failedHook,
      );
      if (failedHook === "prompt") {
        assert.equal(
          typeof harness.hooks.get("experimental.idle"),
          "function",
          failedHook,
        );
      } else {
        const event = await invokePrompt(harness);
        assert.equal(
          typeof harness.hooks.get("prompt"),
          "function",
          failedHook,
        );
        assert.equal(event.prompt.skills, undefined, failedHook);
      }
    } finally {
      await cleanup();
    }
  }
});

test("fails open when session inspection fails", async () => {
  const harness = createHarness({
    get: async () => {
      throw new Error("session unavailable");
    },
    generate: async () => {
      throw new Error("The classifier must not run.");
    },
  });
  const cleanup = await harness.install();
  try {
    await harness.events.started();
    const event = await invokePrompt(harness);

    assert.equal(event.prompt.skills, undefined);
    assert.equal(harness.calls.generate.length, 0);
    assert.ok(harness.warnings.length > 0);
  } finally {
    await cleanup();
  }
});

test("disposes hooks and aborts event subscription on cleanup", async () => {
  const harness = createHarness();
  const cleanup = await harness.install();
  await harness.events.started();

  assert.deepEqual([...harness.calls.hook].sort(), [
    "experimental.idle",
    "prompt",
  ]);
  assert.equal(harness.calls.subscribe.length, 1);
  const signal = harness.calls.subscribe[0].signal;
  assert.ok(signal instanceof AbortSignal);
  assert.equal(signal.aborted, false);

  await cleanup();
  assert.equal(signal.aborted, true);
  assert.deepEqual([...harness.calls.dispose].sort(), [
    "experimental.idle",
    "prompt",
  ]);
  assert.equal(harness.hooks.size, 0);

  await cleanup();
  assert.equal(harness.calls.dispose.length, 2);
});

test("warns and returns a no-op cleanup without the session hook API", async () => {
  const warnings = [];
  const cleanup = await installAutomation(
    {},
    { warn: (message) => warnings.push(message) },
  );
  assert.equal(typeof cleanup, "function");
  assert.ok(warnings.length > 0);
  await cleanup();
});
