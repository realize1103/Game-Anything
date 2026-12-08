// Ask an independent model about screenshots through whichever agent CLI the person has.
// Every host gets the same folder (prompt.md, schema.json, images/) and must return one JSON object.
import { execFile, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MODEL_HOSTS } from './hosts.mjs';

/** Hosts that can look at images without tools. `command` runs the person's own CLI from GA_REVIEW_COMMAND. */
export const IMAGE_HOSTS = Object.freeze([...MODEL_HOSTS, 'command']);

const MODEL_OUTPUT_LIMIT = 4 * 1024 * 1024;
const BASE_ENV = /^(?:PATH|HOME|USER|LOGNAME|SHELL|LANG|LANGUAGE|LC_[A-Z_]+|TERM|TMPDIR|TMP|TEMP|SYSTEMROOT|PATHEXT)$/i;
const LOCAL_LLM_ENV = /^GA_LOCAL_LLM_(?:BASE_URL|MODEL|API_KEY|TIMEOUT_MS)$/;
const AUTH = {
  codex: ['OPENAI_API_KEY', 'CODEX_API_KEY', 'CODEX_HOME'],
  claude: ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CONFIG_DIR'],
  command: [],
};

// The operator configures this argv vector outside the game package.
export function hostAdapter(file = process.env.GA_HOST_ADAPTER) {
  if (!file) return null;
  const location = path.resolve(file);
  const config = JSON.parse(readFileSync(location, 'utf8'));
  if (config?.version !== 1 || !Array.isArray(config.command) || !config.command.length
    || typeof config.command[0] !== 'string' || !config.command[0].trim()
    || config.command.some((arg) => typeof arg !== 'string' || arg.includes('\0'))
    || (config.inherit !== undefined && (!Array.isArray(config.inherit)
      || config.inherit.some((key) => typeof key !== 'string' || !/^[A-Z_][A-Z0-9_]*$/i.test(key))))) {
    throw new Error('GA_HOST_ADAPTER requires version 1, a command argv array and optional inherit variable names');
  }
  const [command, ...args] = config.command;
  const bin = command.includes('/') || command.includes('\\') ? path.resolve(path.dirname(location), command) : command;
  return { file: location, bin, args, inherit: config.inherit ?? [] };
}

export const isCommandHost = (host) => typeof host === 'string' && host.startsWith('command:');
export const isModelHost = (host) => IMAGE_HOSTS.includes(host) || isCommandHost(host);

export function modelHostAdapter(host, cwd = process.cwd()) {
  if (host === 'command') return hostAdapter();
  if (!isCommandHost(host)) return null;
  const input = host.slice('command:'.length).trim();
  let argv;
  try {
    if (input.startsWith('[')) argv = JSON.parse(input);
    else {
      // Split quoted arguments without invoking a shell or expanding variables.
      const token = /\s*((?:[^\s"'\\]|\\.|"[^"]*"|'[^']*')+)/gy;
      const parts = [];
      while (token.lastIndex < input.length) {
        const match = token.exec(input);
        if (!match) throw new Error();
        parts.push(match[1]);
      }
      argv = parts.map((part) => part.replace(/"([^"]*)"|'([^']*)'|\\(.)/g, (_, double, single, escaped) =>
        double ?? single ?? escaped));
    }
    if (!Array.isArray(argv) || !argv.length || !argv[0]?.trim() ||
        argv.some((arg) => typeof arg !== 'string' || arg.includes('\0'))) throw new Error();
  } catch {
    throw new Error('command: requires an executable and argv (use a JSON argv array for quoting)');
  }
  const [executable, ...args] = argv;
  const bin = /[/\\]/.test(executable) ? path.resolve(cwd, executable) : executable;
  return { bin, args, inherit: [] };
}

export function adapterEnvironment(adapter, operation, extra = {}) {
  const allowed = new Set(adapter.inherit);
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => BASE_ENV.test(key) || LOCAL_LLM_ENV.test(key) || allowed.has(key))),
    GA_HOST_OPERATION: operation, ...extra,
  };
}

function environment(host, extra = {}) {
  const pass = (key) => BASE_ENV.test(key) || AUTH[host].includes(key) || (host === 'command' && /^GA_REVIEW_/.test(key));
  return { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => pass(key))), ...extra };
}

function run(bin, args, { cwd, env, timeout, input, shell = false }) {
  return new Promise((resolve) => {
    const child = execFile(bin, args, { cwd, env, timeout, shell, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => resolve({ error, stdout, stderr }));
    child.stdin?.on('error', () => {});
    child.stdin?.end(input ?? '');
  });
}

export function modelAttempt(host, args, prompt, { cwd, timeout, env }) {
  return new Promise((resolve) => {
    // Give the host its own process group so a wrapper cannot leave its model child running.
    const detached = process.platform !== 'win32';
    const child = spawn(host, args, { cwd, env, detached, stdio: ['pipe', 'pipe', 'pipe'] });
    const output = [];
    let bytesOut = 0, stderrBytes = 0;
    let stopped, spawnError, stdinError;
    function stop(outcome) {
      if (stopped) return;
      stopped = outcome;
      if (child.pid !== undefined) {
        if (detached) {
          try { process.kill(-child.pid, 'SIGKILL'); }
          catch (error) { if (error.code !== 'ESRCH') child.kill('SIGKILL'); }
        } else child.kill('SIGKILL');
      }
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
    }
    const timer = setTimeout(() => stop('timeout'), timeout);
    child.on('error', (error) => { spawnError = error.code; });
    child.stdin.on('error', (error) => { stdinError = error.code; });
    child.stdout.on('data', (chunk) => {
      bytesOut += chunk.length;
      if (bytesOut > MODEL_OUTPUT_LIMIT) stop('output_limit');
      else output.push(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderrBytes += chunk.length;
      if (stderrBytes > MODEL_OUTPUT_LIMIT) stop('output_limit');
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      const outcome = stopped || (spawnError ? 'spawn_error' : code !== 0 ? 'exit_error'
        : stdinError ? 'stdin_error' : 'ok');
      resolve({ outcome, bytesOut, stderrBytes, code: spawnError || stdinError || code, signal,
        stdout: outcome === 'ok' ? Buffer.concat(output).toString('utf8') : '' });
    });
    child.stdin.end(prompt);
  });
}

export function requiredKeys(object, schema, host) {
  if (!object || typeof object !== 'object' || Array.isArray(object)) throw new Error(`${host} reviewer returned no JSON object`);
  for (const key of schema.required ?? []) {
    if (!Object.hasOwn(object, key)) throw new Error(`${host} reviewer answer is missing "${key}"`);
    const type = schema.properties?.[key]?.type;
    const value = object[key];
    const actual = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value;
    if (typeof type === 'string' && type !== actual && !(type === 'integer' && Number.isInteger(value))) {
      throw new Error(`${host} reviewer answer has an invalid "${key}"`);
    }
  }
  return object;
}

/** Returns a short description of the configured host, or why it cannot run. */
export function describeImageHost(host) {
  if (!isModelHost(host)) return { ok: false, why: `unknown review host "${host}" (use a model adapter ID or command:<argv>)` };
  if (isCommandHost(host) || (host === 'command' && process.env.GA_HOST_ADAPTER)) {
    try { modelHostAdapter(host); }
    catch (error) { return { ok: false, why: error.message }; }
  }
  if (host === 'command' && !process.env.GA_HOST_ADAPTER && !process.env.GA_REVIEW_COMMAND?.trim()) {
    return { ok: false, why: 'set GA_HOST_ADAPTER or GA_REVIEW_COMMAND' };
  }
  return { ok: true };
}

/**
 * Asks one host about the given images and returns its JSON answer.
 * @param {object} options
 * @param {string} options.host One of IMAGE_HOSTS.
 * @param {string} [options.model] Model id passed to the host when it takes one.
 * @param {{name: string, bytes: Buffer, mediaType?: string}[]} options.images Images in the order the prompt names them.
 * @param {string} options.prompt Plain-language question.
 * @param {object} options.schema JSON schema of the answer object.
 * @param {number} [options.timeout] Milliseconds before the host is stopped.
 * @returns {Promise<{answer: object, model?: string}>} The answer and, when the host reports it, the model that gave it.
 */
export async function askImages({ host, model, images, prompt, schema, timeout = 120000 }) {
  const ready = describeImageHost(host);
  if (!ready.ok) throw new Error(ready.why);
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ga-review-'));
  try {
    mkdirSync(path.join(dir, 'images'));
    const files = images.map((image, index) => {
      const file = path.join('images', `${String(index + 1).padStart(2, '0')}-${image.name.replace(/[^a-z0-9._-]+/gi, '-')}`);
      writeFileSync(path.join(dir, file), image.bytes);
      return file;
    });
    const attachmentList = files.length ? `Images, in order: ${files.join(', ')}.\n` : '';
    const fullPrompt = `${prompt}\n\n${attachmentList}Answer with one JSON object that matches schema.json.`;
    writeFileSync(path.join(dir, 'prompt.md'), fullPrompt);
    writeFileSync(path.join(dir, 'schema.json'), JSON.stringify(schema));
    if (host === 'codex') return { answer: await codex(dir, files, fullPrompt, model, timeout, schema), model };
    if (host === 'claude') return await claude(dir, images, fullPrompt, model, timeout, schema);
    return { answer: await command(host, dir, fullPrompt, model, timeout, schema), model };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function codex(dir, files, prompt, model, timeout, schema) {
  const args = ['exec', '-C', dir, '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '--ignore-rules',
    '--sandbox', 'read-only', '--disable', 'shell_tool', '--disable', 'hooks', '--disable', 'memories',
    '-c', 'web_search="disabled"', ...files.flatMap((file) => ['--image', file]),
    '--output-schema', 'schema.json', '-o', 'response.json'];
  if (model) args.push('--model', model);
  if (process.env.GA_REVIEW_CODEX_ARGS) args.push(...process.env.GA_REVIEW_CODEX_ARGS.trim().split(/\s+/));
  args.push('--', prompt);
  const { error } = await run('codex', args, { cwd: dir, env: environment('codex'), timeout });
  if (error) throw new Error(error.killed ? `The model reviewer timed out after ${timeout} ms` : 'The model reviewer failed. Try `codex login status`');
  return requiredKeys(JSON.parse(readFileSync(path.join(dir, 'response.json'), 'utf8')), schema, 'codex');
}

async function claude(dir, images, prompt, model, timeout, schema) {
  const content = [{ type: 'text', text: prompt }];
  images.forEach((image, index) => content.push({ type: 'text', text: `Image ${index + 1}: ${image.name}` },
    { type: 'image', source: { type: 'base64', media_type: image.mediaType ?? 'image/png', data: image.bytes.toString('base64') } }));
  const input = JSON.stringify({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null }) + '\n';
  const args = ['-p', '--bare', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--tools', '',
    '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--setting-sources', '', '--no-session-persistence',
    '--permission-mode', 'dontAsk', '--json-schema', JSON.stringify(schema)];
  if (model) args.push('--model', model);
  const { error, stdout } = await run('claude', args, { cwd: dir, env: environment('claude'), timeout, input });
  if (error) throw new Error(error.killed ? `The model reviewer timed out after ${timeout} ms` : 'The model reviewer failed. Try `claude auth status`');
  let events;
  try { events = stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line)); }
  catch { throw new Error('Reviewer returned invalid structured output'); }
  const result = events.findLast((event) => event.type === 'result');
  if (!(result?.subtype === 'success' && !result.is_error && result.structured_output)) throw new Error('Reviewer returned no structured answer');
  const models = Object.keys(result.modelUsage ?? {});
  return { answer: requiredKeys(result.structured_output, schema, 'review host'), model: models.length === 1 ? models[0] : model };
}

async function command(host, dir, prompt, model, timeout, schema) {
  const context = { GA_REVIEW_DIR: dir, GA_REVIEW_PROMPT: path.join(dir, 'prompt.md'),
    GA_REVIEW_SCHEMA: path.join(dir, 'schema.json'), GA_REVIEW_OUT: path.join(dir, 'response.json'), ...(model ? { GA_REVIEW_MODEL: model } : {}) };
  const adapter = modelHostAdapter(host);
  if (adapter) {
    const env = adapterEnvironment(adapter, 'review', context);
    const { outcome, stdout } = await modelAttempt(adapter.bin, adapter.args, prompt, { cwd: dir, env, timeout });
    if (outcome !== 'ok') throw new Error(`Host adapter review failed: ${outcome}`);
    const reply = isCommandHost(host) ? stdout : stdout.trim() || readFileSync(context.GA_REVIEW_OUT, 'utf8');
    return requiredKeys(JSON.parse(reply), schema, 'command');
  }
  const env = environment('command', context);
  const { error } = await new Promise((resolve) => {
    const child = spawn(process.env.GA_REVIEW_COMMAND, { cwd: dir, env, shell: true, stdio: ['pipe', 'ignore', 'ignore'], timeout });
    child.stdin.on('error', () => {});
    child.stdin.end(prompt);
    child.on('error', (err) => resolve({ error: err }));
    child.on('close', (code) => resolve({ error: code === 0 ? null : new Error(`exit ${code}`) }));
  });
  if (error) throw new Error(`GA_REVIEW_COMMAND failed (${error.message})`);
  return requiredKeys(JSON.parse(readFileSync(path.join(dir, 'response.json'), 'utf8')), schema, 'command');
}
