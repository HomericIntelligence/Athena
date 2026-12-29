const METADATA_NAMESPACE = "athena-opencode";
const AUTOMATIC_LEARNING_KIND = "automatic-learn";
const ADVISE_SKILL = "advise";
const LEARN_SKILL = "learn";
const DEFAULT_CLASSIFIER_TIMEOUT_MS = 10_000;

const EVENT_TYPES = [
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.deleted",
  "session.skill.activated",
];

const CLASSIFIER_PROMPT = `Classify the user prompt below for the Athena advise skill.

Reply with exactly one word: ADVISE or SKIP.

Choose ADVISE for unfamiliar planning, implementation, debugging, review, architecture, or workflow work that can benefit from prior guidance.
Choose SKIP for approvals, acknowledgements, status requests, simple questions, and straightforward continuations of the current approach.

User prompt:
<user_prompt>
`;

const CLASSIFIER_PROMPT_END = `
</user_prompt>`;

const AUTOMATIC_LEARNING_PROMPT = `Analyze this completed session for reusable lessons.
Use the attached learn skill in its explicitly read-only mode.
Report the candidate rule, its likely disposition, and any corpus or remote limits, or report \`no learnable change\`.
This request is read-only: do not edit files, create worktrees, commit, push, or open or update pull requests.
Do not start durable delivery even when a candidate is eligible.`;

function hasSkill(skills, id) {
  return Array.isArray(skills) && skills.some((skill) => skill?.id === id);
}

function isAutomaticLearningTurn(metadata) {
  const marker = metadata?.[METADATA_NAMESPACE];
  return (
    marker !== null &&
    typeof marker === "object" &&
    marker.kind === AUTOMATIC_LEARNING_KIND
  );
}

function errorMessage(error) {
  if (error instanceof Error && error.message !== "") return error.message;
  return String(error);
}

function classifierPrompt(text) {
  return `${CLASSIFIER_PROMPT}${text}${CLASSIFIER_PROMPT_END}`;
}

function parseVerdict(response) {
  const text = response?.text;
  if (typeof text !== "string") return undefined;
  const verdict = text.trim().toUpperCase();
  if (verdict === "ADVISE" || verdict === "SKIP") return verdict;
  return undefined;
}

export async function installAutomation(context, options = {}) {
  const warn =
    options.warn ?? ((message) => console.warn(`[athena-opencode] ${message}`));
  const classifierTimeoutMs =
    options.classifierTimeoutMs ?? DEFAULT_CLASSIFIER_TIMEOUT_MS;

  if (
    context === null ||
    typeof context !== "object" ||
    context.session === null ||
    typeof context.session !== "object" ||
    typeof context.session.hook !== "function"
  ) {
    warn(
      "Automatic advise and learning are unavailable: this OpenCode version does not provide session hooks.",
    );
    return async () => {};
  }

  const sessions = new Map();
  const registrations = [];
  const lifecycle = new AbortController();
  let disposed = false;

  const stateFor = (sessionID) => {
    let state = sessions.get(sessionID);
    if (state === undefined) {
      state = { idleReady: false };
      sessions.set(sessionID, state);
    }
    return state;
  };

  const clearSession = (sessionID) => {
    sessions.delete(sessionID);
  };

  if (options.skillsAvailable === false) {
    warn(
      "Automatic advise and learning are unavailable because the Athena skills are not installed. Prompts proceed unchanged.",
    );
    return async () => {};
  }

  const classify = async (sessionID, text) => {
    if (typeof context.session.generate !== "function") {
      warn(
        "Automatic advice is unavailable: session.generate is not provided.",
      );
      return undefined;
    }
    const controller = new AbortController();
    const timeoutError = new Error("The advice classifier timed out.");
    let timeout;
    const timedOut = new Promise((_resolve, reject) => {
      timeout = setTimeout(() => {
        controller.abort(timeoutError);
        reject(timeoutError);
      }, classifierTimeoutMs);
    });
    const abortFromLifecycle = () => {
      controller.abort(lifecycle.signal.reason);
    };
    if (lifecycle.signal.aborted) abortFromLifecycle();
    else {
      lifecycle.signal.addEventListener("abort", abortFromLifecycle, {
        once: true,
      });
    }
    try {
      const response = await Promise.race([
        context.session.generate(
          { sessionID, prompt: classifierPrompt(text) },
          { signal: controller.signal },
        ),
        timedOut,
      ]);
      const verdict = parseVerdict(response);
      if (verdict === undefined) {
        warn(
          "The advice classifier returned an unusable verdict. The original prompt will proceed unchanged.",
        );
      }
      return verdict;
    } catch (error) {
      warn(
        `The advice classifier failed. The original prompt will proceed unchanged: ${errorMessage(error)}`,
      );
      return undefined;
    } finally {
      clearTimeout(timeout);
      lifecycle.signal.removeEventListener("abort", abortFromLifecycle);
    }
  };

  const handlePrompt = async (event) => {
    if (disposed || event === null || typeof event !== "object") return;
    if (isAutomaticLearningTurn(event.metadata)) return;
    const sessionID = event.sessionID;
    const prompt = event.prompt;
    if (
      typeof sessionID !== "string" ||
      prompt === null ||
      typeof prompt !== "object"
    ) {
      return;
    }
    if (typeof context.session.get !== "function") {
      warn("Automatic advice is unavailable: session.get is not provided.");
      return;
    }

    let session;
    try {
      session = await context.session.get({ sessionID });
    } catch (error) {
      warn(
        `The plugin could not inspect the session, so automatic behavior is skipped: ${errorMessage(error)}`,
      );
      return;
    }
    if (disposed) return;
    if (session?.parentID !== undefined && session?.parentID !== null) return;

    const skills = Array.isArray(prompt.skills) ? prompt.skills : [];
    if (hasSkill(skills, LEARN_SKILL)) {
      clearSession(sessionID);
      return;
    }
    stateFor(sessionID).idleReady = false;

    if (hasSkill(skills, ADVISE_SKILL)) return;
    const text = typeof prompt.text === "string" ? prompt.text : "";
    const verdict = await classify(sessionID, text);
    if (disposed || verdict !== "ADVISE") return;
    if (!Array.isArray(prompt.skills)) prompt.skills = [];
    prompt.skills.push({ id: ADVISE_SKILL });
  };

  const handleIdle = async (event) => {
    if (disposed || event === null || typeof event !== "object") return;
    const state = sessions.get(event.sessionID);
    if (state === undefined) return;
    state.idleReady = Array.isArray(event.background)
      ? event.background.length === 0
      : false;
  };

  const submitAutomaticLearning = async (sessionID) => {
    if (typeof context.session.prompt !== "function") {
      warn("Automatic learning is unavailable: session.prompt is not provided.");
      return;
    }
    try {
      await context.session.prompt({
        sessionID,
        text: AUTOMATIC_LEARNING_PROMPT,
        skills: [{ id: LEARN_SKILL }],
        metadata: {
          [METADATA_NAMESPACE]: { kind: AUTOMATIC_LEARNING_KIND },
        },
      });
    } catch (error) {
      warn(
        `Automatic learning could not start; the completed session work is unchanged: ${errorMessage(error)}`,
      );
    }
  };

  const handleEvent = async (event) => {
    if (disposed || event === null || typeof event !== "object") return;
    const sessionID = event.data?.sessionID;
    if (typeof sessionID !== "string") return;
    switch (event.type) {
      case "session.execution.started": {
        const state = sessions.get(sessionID);
        if (state !== undefined) state.idleReady = false;
        return;
      }
      case "session.execution.failed":
      case "session.execution.interrupted":
      case "session.deleted":
        clearSession(sessionID);
        return;
      case "session.skill.activated":
        if (
          event.data?.id === LEARN_SKILL ||
          event.data?.name === LEARN_SKILL
        ) {
          clearSession(sessionID);
        }
        return;
      case "session.execution.succeeded": {
        const state = sessions.get(sessionID);
        if (state === undefined || !state.idleReady) return;
        clearSession(sessionID);
        await submitAutomaticLearning(sessionID);
        return;
      }
      default:
        return;
    }
  };

  const safeHook = (name, handler) => async (event) => {
    try {
      await handler(event);
    } catch (error) {
      warn(`The '${name}' hook failed open: ${errorMessage(error)}`);
    }
  };

  for (const [name, handler] of [
    ["prompt", handlePrompt],
    ["experimental.idle", handleIdle],
  ]) {
    try {
      const registration = await context.session.hook(
        name,
        safeHook(name, handler),
      );
      if (registration && typeof registration.dispose === "function") {
        registrations.push(registration);
      }
    } catch (error) {
      warn(
        `The plugin could not register the '${name}' hook: ${errorMessage(error)}`,
      );
    }
  }

  if (
    context.event === null ||
    typeof context.event !== "object" ||
    typeof context.event.subscribe !== "function"
  ) {
    warn(
      "Automatic learning is unavailable: this OpenCode version does not provide event subscriptions.",
    );
  } else {
    try {
      const stream = context.event.subscribe({
        types: EVENT_TYPES,
        signal: lifecycle.signal,
      });
      // The loop reports its own failures, so it cannot reject the plugin or
      // become an unhandled rejection during plugin unload.
      void (async () => {
        try {
          for await (const event of stream) {
            if (disposed) break;
            try {
              await handleEvent(event);
            } catch (error) {
              warn(
                `The plugin could not process '${String(event?.type)}': ${errorMessage(error)}`,
              );
            }
          }
        } catch (error) {
          if (!disposed && !lifecycle.signal.aborted) {
            warn(
              `The plugin event subscription stopped: ${errorMessage(error)}`,
            );
          }
        }
      })();
    } catch (error) {
      warn(
        `The plugin could not subscribe to session events: ${errorMessage(error)}`,
      );
    }
  }

  return async () => {
    if (disposed) return;
    disposed = true;
    lifecycle.abort();
    sessions.clear();
    for (const registration of registrations.reverse()) {
      try {
        await registration.dispose();
      } catch (error) {
        warn(
          `The plugin could not dispose one of its hooks: ${errorMessage(error)}`,
        );
      }
    }
    registrations.length = 0;
  };
}
