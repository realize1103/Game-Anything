# Host entries and independent review

## Install into a workspace

Use Node.js 20.10 or later. For a packaged install, get the release archive and run:

```sh
mkdir -p "$HOME/my-games"
cd "$HOME/my-games"
npm i --prefix . --ignore-scripts /path/to/game-anything.tgz
bash node_modules/game-anything/scripts/install.sh .
npx playwright install chromium
npx ga where
npx ga doctor
```

From a source checkout, run `bash scripts/install.sh "$HOME/my-games"` instead of the first four lines.
On Windows, run the installer from Git Bash or WSL.

One install works in every supported tool. The installer writes `AGENTS.md`, a one-line `CLAUDE.md`
and `GEMINI.md` that import it, and copies of the skills in `.agents/skills`, `.claude/skills` and
`.codebuddy/skills`. It keeps files and folders the workspace already has and refreshes its own copies
when you run it again after an upgrade. Your agent can also open
`node_modules/game-anything/harness/skills/ga-start/SKILL.md` directly.

Open the folder in your tool and describe your game in one sentence. If you set
`PLAYWRIGHT_BROWSERS_PATH`, use the same setting for installation and checks.

Every tool can build games. **Automated review** means `ga session --run` starts the independent
reviewer in that tool; the others use the manual review below. **Model host** means first-look,
visual judge, arena and evolution can call that tool as a model.

<!-- hosts:support -->
| Tool | Reads skills from | Reads instructions from | Automated review | Model host |
| --- | --- | --- | --- | --- |
| Codex | `.agents/skills` | `AGENTS.md` | ✓ | ✓ |
| Claude Code | `.claude/skills` | `CLAUDE.md` | ✓ | ✓ |
| WorkBuddy | `.codebuddy/skills` | `AGENTS.md` | ✓ | — |
| Gemini CLI | `.agents/skills` | `GEMINI.md` | — | — |
| Cursor | `.agents/skills` | `AGENTS.md` | — | — |
| OpenCode | `.agents/skills` | `AGENTS.md` | — | — |
| GitHub Copilot | `.agents/skills` | `AGENTS.md` | — | — |
| nanobot | `.agents/skills` | `AGENTS.md` | — | — |
<!-- /hosts:support -->

`ga doctor` lists every tool with its skills, instructions file, CLI and login. Code-drawn art works
locally. Open assets need a usable license. Generated media is optional and depends on the tools
available to your agent.

The automated `workbuddy` session uses the bundled WorkBuddy CLI. Standalone CodeBuddy reads the
same `.codebuddy/skills` and `AGENTS.md` and can use the manual review flow.

## Add or change a host

Each host is one entry in [hosts.json](../harness/cli/lib/hosts.json): the workspace skill folder it
reads, its instructions file, its CLI commands, and whether it supports automated review and model
calls. Every instructions file imports the shared
[instructions.md](instructions.md), which the installer writes as `AGENTS.md`. A new skill folder in
`hosts.json` is installed automatically. A new review or model host also needs an adapter in
`harness/cli/lib/session.mjs` or `harness/cli/lib/review-host.mjs`.

After an edit, run `node scripts/sync-hosts.mjs`. It regenerates the host tables on this page and in
both READMEs. `node scripts/sync-hosts.mjs --check` reports drift and runs in the tests.

## Show and review a Game-Anything build

Use the same [start skill](../harness/skills/ga-start/SKILL.md) on every host. Open `ga checkpoint` in a
long-running terminal. Share its review URL and revision. For the style review, show the actual
mock-up in chat if the client supports it and include its path. For the two-minute round, share
the review page and the two locale links it provides. Keep the server up while the owner
plays. A loopback URL works on the machine running the server. If the owner is on another
machine, use an existing workspace preview they can reach or give them a local launch
command and the still. Local evidence stays in the workspace.

| Tool | How to start | Show the owner | Tools to check before planning | Fresh session |
| --- | --- | --- | --- | --- |
| Codex | Open the folder in the app or run `codex` there. | Open the review page in the browser if connected. Show the still in chat where supported. In the CLI, give the URL and absolute PNG path. | Check for an enabled image tool, a connected browser or local Chromium, and the ability to spawn agents in this session. | Run with `--host codex --run --trusted-package`. |
| Claude Code | Run `claude` in the folder. | Share the review URL and image path in the terminal. Open the page in a local browser and show the still if the client can render it. | Use local Chromium or a configured browser tool. Check for a configured image provider and the Agent tool before assigning work. | Run with `--host claude --run --trusted-package`. |
| WorkBuddy | Open the local folder in the WorkBuddy desktop app. Check sign-in there. | Show the page in the desktop preview if it can reach the URL. Use the chat image preview if available, then give the URL and path. | Check which desktop tools the session exposes. Try the image, browser and delegation paths the build would use. The bundled CLI may expose different tools. | Run with `--host workbuddy --run --trusted-package` if the bundled CLI works. Otherwise open a new desktop chat and use manual review. |
| Gemini CLI | Run `gemini` and trust the workspace. | Print the URL, revision and absolute image path. Ask the owner to open the page in their browser. | Use local Chromium or a configured browser extension. Check for an image provider and enabled subagents before assigning work. | Start a new `gemini` process in the printed folder and use manual review. |
| Cursor | Open the folder and start an Agent session. | Open the review URL in Agent's browser if available. Share the link and show or open the still in the editor. | Check for browser, image generation and subagents in the current Cursor client. Use local Chromium when the harness needs it. | Open a new Agent chat in the printed folder and use manual review. |
| OpenCode | Run `opencode` and describe the game in chat. | Give the URL and image path in the terminal. Open the page in a local browser. | Try local Chromium or a configured browser tool. Check for a working image provider and whether the task tool can start a subagent. | Start a new `opencode` session in the printed folder and use manual review. |
| GitHub Copilot | Open the workspace as a Git repo in a Copilot client that reads project skills. | Give the review URL and PNG path. Open the page and still in the editor or browser where available. | Try local Chromium or a connected browser. Image and delegation tools depend on the Copilot client and workspace. | Open a new Copilot chat or CLI session in the printed folder and use manual review. |
| nanobot | Open the folder as the nanobot project. | Give the review URL and absolute image path. Open the page in a local browser. | Use local Chromium or a configured browser tool. Check which image and subagent tools the nanobot session exposes before assigning work. | Start a new nanobot topic with the printed folder as its project and use manual review. |

Feed the studio planner capabilities actually measured in this workspace. Only attest image,
video or mesh generation after a working provider has been confirmed. Check that the owner
wants generated assets before choosing that route. Code-drawn and licensed pack assets give
the team a local option. If the host lacks subagents, one builder can fill several production
roles. Start reviews in fresh sessions and keep the builder's chat out of their context.

## Same-host independent review

In an installed workspace, give each review its own context and use the real builder ID.
The manual command works across these hosts. Reviewers can also be separate people
following the generated prompt. If your host supports review execution, replace
`--host manual` with its flags in the table above.

For manual review, prepare one ticket for each review:

```sh
npx ga session review <game> --builder <builder-id> --host manual
npx ga session art-review <game> --builder <builder-id> --host manual
npx ga session blind <game> --host manual
```

Open a fresh session in the working folder printed by the command. Give it the printed
prompt and let it save the requested report. The blind reviewer uses the isolated game
copy. Import each finished report with
`npx ga session <review|art-review|blind> <game> --finish <session.json>`.
When a review cannot open or play the current build, keep the result pending and identify the
blocker.

### Any other agent CLI

Set `GA_AGENT_COMMAND` to the agent CLI command. The prompt is appended as the last
argument. The command runs in `GA_REVIEW_CWD` and can write its final message to
`GA_REVIEW_OUT`. The adapter passes `--model` in `GA_AGENT_MODEL` when supplied.
[Session adapter environment](../harness/cli/lib/session.mjs)

```sh
export GA_AGENT_COMMAND='my-agent run --yes'
npx ga session blind my-game --host command --run --trusted-package
```

## Model hosts

First-look (`--firstlook-provider`), visual judge (`--judge-host`), independent
review sessions (`--host`), arena policies (`--policies`) and evolution
(`--reviser`) accept the model hosts in the table above and `command:<argv>`. For example:

```sh
npx ga verify my-game --only firstlook --firstlook-provider 'command:["node","/absolute/path/judge.mjs"]'
npx ga evolve my-game --reviser 'command:node /absolute/path/reviser.mjs'
```

The command is an executable and argument vector, with no shell expansion.
Arena accepts a JSON list of policy strings when an argument contains commas.
The host reads the prompt on stdin and emits one JSON value on stdout before the
timeout. Use a JSON array for arguments with spaces or punctuation. Screenshot
reviews supply `GA_REVIEW_DIR` with `prompt.md`, `schema.json` and `images/`.
Return an object matching the schema. First-look treats invalid responses and a
judge that accepts its planted wrong answer as pending. Independent sessions still
need the linked browser preflight and real evidence. The command is selected by
the operator and receives only standard environment values and operation metadata.

`ga doctor` lists installed model hosts and the configured `GA_HOST_ADAPTER`
shortcut. Setting that variable to an operator-owned JSON file with
`{"version":1,"command":["node","./judge.mjs"]}` enables the bare `command`
host for model calls such as first-look and arena policies. Use `inherit` to
name any additional environment variables the adapter needs.
Existing screenshot integrations can also use `GA_REVIEW_COMMAND` and
`GA_REVIEW_OUT`.

## Local models

To run first-look, visual judge, arena policies, or evolution against a local
OpenAI-compatible endpoint (such as Ollama) with no cloud API required, pass the
bundled `harness/cli/lib/local-llm-judge.mjs` adapter through `command:<argv>`:

```sh
export GA_LOCAL_LLM_MODEL="gemma4:12b"
npx ga verify my-game --only firstlook \
  --firstlook-provider 'command:["node","/path/to/game-anything/harness/cli/lib/local-llm-judge.mjs"]'
```

Environment variables:

- `GA_LOCAL_LLM_BASE_URL` — OpenAI-compatible base URL (default: `http://127.0.0.1:11434/v1`).
- `GA_LOCAL_LLM_MODEL` — model name for the local endpoint. Falls back to `GA_REVIEW_MODEL` when supplied (for example via `--judge-model`); otherwise required.
- `GA_LOCAL_LLM_API_KEY` — bearer token sent in `Authorization` (default: `ollama`, ignored by Ollama).
- `GA_LOCAL_LLM_TIMEOUT_MS` — per-request timeout in milliseconds (default: `110000`, below the 120 s judge timeout).

The adapter reads the prompt on stdin, attaches any images in `GA_REVIEW_DIR/images/`
as base64 `image_url` parts, requests `response_format: {"type": "json_object"}` when
supported, validates required keys against `schema.json`, and prints one JSON value
to stdout.

**Builder and judge model split:** `ga judge` requires the judge model to differ
from the recorded builder model unless `--allowSameModel` is passed. Use a coding
model in your coding-assistant host to build the game and a distinct vision-capable
model for judging (for example, a coding model in OpenCode for building and a
separate vision model for first-look and visual judge). On memory-constrained
machines, run the builder and judge sequentially so both models do not need to be
loaded at once.

