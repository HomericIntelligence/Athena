# athena-opencode

[Athena](https://github.com/HomericIntelligence/Athena) packages its workflow skills as an
[opencode](https://opencode.ai) plugin. The plugin contains the full canonical skill corpus. It puts
the corpus in the opencode configuration directory. Opencode finds and loads the corpus there.

Athena uses the
[ASD-STE100 technical-English policy](../../skills/TECHNICAL_ENGLISH.md)
for its English technical prose.

## Install

Add the package to the `plugins` array in the opencode configuration. Use one of these configuration
files:

- `~/.config/opencode/opencode.json`; or
- a project `opencode.json`.

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["@homericintelligence/athena-opencode"]
}
```

Quit opencode. Then, restart opencode. During startup, the plugin copies the bundled `skills/` corpus
to this location:

```text
XDG_CONFIG_HOME/opencode/skills/athena/
```

If `XDG_CONFIG_HOME` does not have a value, the target is
`~/.config/opencode/skills/athena/`. The plugin writes only in the `athena/` namespace. It does not
change other skills in your configuration. At each restart, the plugin makes the namespace agree
with the installed plugin version. Thus, a package update also updates the skills.

## Update

OpenCode installs this package into its cache one time. At each start, it loads that cached copy.
OpenCode checks unpinned npm plugins for updates, but it does not replace the installed package.
A restart alone is not an upgrade.

The minimum loadable version is `0.6.0`. The published `0.4.4`, `0.5.0`, `0.5.1`, `0.5.2`, and
`0.5.3` artifacts cannot load on OpenCode 2.

To upgrade a cached install:

1. Remove `"@homericintelligence/athena-opencode"` from the `plugins` array in your opencode
   configuration, or delete the cached install:

   ```bash
   rm -rf ~/.cache/opencode/npm/@homericintelligence/athena-opencode@latest
   ```

2. Add `"@homericintelligence/athena-opencode"` to the `plugins` array again.
3. Restart opencode. It installs the missing package in the background.
4. Check the result:

   - `opencode plugin list` shows the installed version;
   - `opencode plugin check @homericintelligence/athena-opencode` shows update availability;
   - `opencode plugin update @homericintelligence/athena-opencode` upgrades a configured plugin;
   - or run the on-demand version check from the corpus:

     ```bash
     python3 ~/.config/opencode/skills/athena/_cli.py check-update
     ```

   Quit and restart opencode after an upgrade so the server loads the new package.

If you install through the CLI, `opencode plugin add @homericintelligence/athena-opencode` writes
the unpinned entry to `opencode.json` and installs the current version at the next start. It
records no pinned version, so the entry stays unpinned and is treated like the hand-edited form.

## Troubleshooting

### The server log shows a plugin load failure

Server log entries like this one mean the cached package is too old:

```text
failed to load plugin @homericintelligence/athena-opencode
cause="Cause([Fail(PluginModule.LoadError: Plugin must export a default definition
with an id and an effect or setup function. ...)])"
```

The `0.4.x` and `0.5.x` artifacts carry a load failure on OpenCode 2. Remove the cached install
and add the plugin again (see [Update](#update)), then verify that the installed version is
`0.6.0` or newer.

## Use

Use the native opencode skill mechanism. For example, ask opencode to use the `repo-review`,
`pr-review`, or `plan-issue` skill. See the root
[`README.md`](https://github.com/HomericIntelligence/Athena#readme) for this information:

- the full skill catalog;
- dependency requirements for Git and Python 3.12.3 or newer;
- the authenticated GitHub CLI (`gh`) requirement for forge routes; and
- capability fallbacks.

## Automatic advise and learn

At startup, the plugin registers automatic prompt and completion hooks in opencode. The automatic
hooks use the opencode session generation, hook, and event APIs. The plugin registers each hook
independently. If the host does not provide an applicable API, the plugin writes a warning and
keeps the installed skills, explicit skill invocation, and remaining hooks available.

### Automatic advice

Before opencode admits a user prompt in a root session, the plugin classifies the prompt with the
session model through the opencode session generation API. The classifier sees the session context
and the incoming prompt. It returns `ADVISE` or `SKIP`. For `ADVISE`, the plugin attaches the
canonical `advise` skill to the prompt. For `SKIP`, the prompt stays unchanged. The model call can
use tokens and incur cost.

The classifier has a timeout. If the model call fails, times out, or returns an output other than
`ADVISE` or `SKIP`, the plugin writes a warning and lets the prompt continue without a change. The
plugin does not run the classifier for child sessions, internal learning prompts, or prompts that
already attach the `advise` skill.

### Automatic learning analysis

After a root-session execution succeeds with no background work and after all idle hooks decline
continuation, the plugin submits one internal prompt with the `learn` skill. The internal prompt
has message metadata that prevents automatic advice and further learning analysis. The prompt
tells the model to use the explicitly read-only path of `learn` and to report the candidate rule,
its likely disposition, any corpus or remote limits, or `no learnable change`.

The read-only limit is an instruction-level boundary, not a sandbox. It tells the model not to edit
files, create worktrees, commit, push, or open or update pull requests, but opencode does not
enforce that limit. The automatic prompt asks the model to report an undelivered candidate only.

Automatic learning does not run after a failed or interrupted execution, while background work is
active, for child sessions, or when the user or model activates `learn` before the learning
analysis for that turn. A later successful root-session user turn gets its own learning analysis.
A direct `learn` invocation keeps the normal durable workflow from the
[learn skill](../../skills/learn/SKILL.md). If the plugin cannot admit the internal learning
prompt, it writes a warning and does not change the completed work.

## Uninstall

1. Remove `"@homericintelligence/athena-opencode"` from the `plugins` array.
2. Restart opencode.
3. To remove the files immediately, delete `opencode/skills/athena/` from your configuration
   directory.

## License

BSD-3-Clause. See `LICENSE` and `NOTICE`.
