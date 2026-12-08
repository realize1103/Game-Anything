import { spawnSync } from 'node:child_process';
import { accessSync, constants, readdirSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { artLines } from './assets.mjs';
import { engineInventory, reportEngines } from './doctor-engines.mjs';
import { describeLocalLlm } from './local-llm-judge.mjs';
import { describeImageHost, isModelHost } from './review-host.mjs';
import { loadPackage, UsageError } from './runtime.mjs';
import { HOSTS, hostCommands } from './hosts.mjs';
import { hostLogin } from './session.mjs';

const REPO = fileURLToPath(new URL('../../../', import.meta.url));

function readableFile(file) {
  try {
    accessSync(file, constants.R_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

// Hosts that need copied skills drop a skill whose real path leaves its skill folder, so links do not count.
function insideRoot(root, file) {
  try {
    const inside = path.relative(realpathSync(root), realpathSync(file));
    return !inside.startsWith('..') && !path.isAbsolute(inside);
  } catch {
    return false;
  }
}

function checkSkills(names, root, { contained = false } = {}) {
  const usable = (name) => {
    const file = path.join(root, name, 'SKILL.md');
    return readableFile(file) && (!contained || insideRoot(root, file));
  };
  const missing = names.filter((name) => !usable(name));
  return { ok: names.length > 0 && !missing.length, found: names.length - missing.length, missing, root, contained,
    hasStart: usable('ga-start') };
}

function probe(bin, args, cwd, env) {
  return spawnSync(bin, args, {
    cwd,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 10000,
  });
}

function checkHost(bin, cwd, env) {
  const result = probe(bin, ['--version'], cwd, env);
  const output = [result.stdout, result.stderr].filter(Boolean).join('\n');
  const version = output.match(/(?:^|[^\d.])(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)\b/)?.[1] ?? null;
  return { installed: result.error?.code !== 'ENOENT', version: result.status === 0 ? version : null, login: 'unknown' };
}

async function checkBrowser(manifest) {
  const { launchBrowser } = await import('./runtime.mjs');
  const { browser, ...launch } = await launchBrowser(undefined, { manifest });
  if (!browser) return { ok: false, ...launch, error: launch.message };
  try {
    return { ok: true, ...launch, version: browser.version() };
  } finally {
    await browser.close();
  }
}

/** Inspect, for each host, the skills it can load and its instructions file in a workspace. */
export function skillInventory(cwd) {
  const source = path.join(REPO, 'harness/skills');
  const names = readdirSync(source).filter((name) => readableFile(path.join(source, name, 'SKILL.md'))).sort();
  const skills = {};
  for (const entry of HOSTS) {
    const root = path.join(cwd, entry.skills);
    const skill = skills[entry.id] = checkSkills(names, root, { contained: Boolean(entry.ignoresLinks) });
    skill.instructions = { file: entry.instructions, ok: readableFile(path.join(cwd, entry.instructions)) };
    skill.workingEntry = skill.hasStart && skill.instructions.ok;
  }
  return { source: { path: source, count: names.length }, skills };
}

export async function doctor({ cwd = process.cwd(), pkg, host, requireBrowser = false, log = console.log } = {}) {
  const version = process.versions.node;
  const [major, minor] = version.split('.').map(Number);
  const node = { ok: major > 20 || (major === 20 && minor >= 10), version };
  const { source, skills } = skillInventory(cwd);
  if (host && !Object.hasOwn(skills, host)) throw new UsageError(`Unknown --host ${host}`);
  const manifest = pkg ? loadPackage(pkg).manifest : null;
  const setupChecks = Promise.all([checkBrowser(manifest), artLines()]);
  const hosts = {};
  for (const entry of HOSTS) {
    for (const bin of hostCommands(entry)) {
      hosts[entry.id] = checkHost(bin, cwd, entry.cliEnv);
      if (hosts[entry.id].installed) break;
    }
    if (entry.login && hosts[entry.id].version) hosts[entry.id].login = hostLogin(entry.id, cwd);
  }
  const [browser, art] = await setupChecks;

  log(`Node.js: ${version}${node.ok ? '' : ' (upgrade to Node.js 20.10 or newer)'}`);
  const { channel } = browser;
  const browserName = { chromium: 'Chromium', firefox: 'Firefox', webkit: 'WebKit' }[browser.engine] ?? browser.engine;
  log(`Headless runtime: ${node.ok ? 'PASS' : 'FAIL'}`);
  if (manifest) log(`Package browser probe: ${manifest.id} (${manifest.engine ?? 'plain'})`);
  log(`Playwright ${browserName}${channel ? ` (${channel})` : ''}: ${browser.ok ? browser.version : browser.error}`);
  log(`Repository skills: ${source.count} (${source.path})`);
  const modelHosts = Object.fromEntries(Object.entries(hosts).filter(([host]) => isModelHost(host))
    .map(([host, status]) => [host, { configured: status.installed, available: status.installed && status.login !== 'logged-out' }]));
  const command = describeImageHost('command');
  modelHosts.command = { configured: command.ok, available: null, ...(command.why && { why: command.why }) };
  log('Model hosts: ' + Object.entries(modelHosts).map(([host, status]) =>
    `${host} (${status.configured ? 'configured' : 'not configured'})`).join(', '));
  log('Model host override: command:<argv> reads the prompt on stdin and emits JSON on stdout.');
  const { configured: localConfigured, baseUrl: localBaseUrl, model: localModel } = describeLocalLlm();
  const localLlm = { configured: localConfigured, baseUrl: localBaseUrl, model: localModel };
  log(`Local LLM adapter: ${localLlm.configured ? `configured (${localLlm.model} @ ${localLlm.baseUrl})` : `not configured (set GA_LOCAL_LLM_MODEL; default ${localLlm.baseUrl})`}`);
  for (const entry of HOSTS) {
    const host = entry.id;
    const status = hosts[host];
    const login = entry.loginNote && status.installed ? 'unknown (no read-only CLI login status)' : status.login;
    log(`${host}: ${status.version ?? (status.installed ? 'version check failed' : 'not installed')}; login ${login}`);
    const [first, ...others] = entry.cli.filter((bin) => !/[$/]/.test(bin));
    const commands = others.length ? `${first} (or ${others.join(' or ')})` : first;
    if (!status.installed) log(`  Fix: install ${entry.installHint ?? `the ${commands} CLI on PATH`} if you use this host.`);
    if (status.login === 'logged-out') log(`  Fix: run ${entry.login} if you use this host.`);
    if (entry.loginNote && status.version) log(`  ${entry.loginNote}`);
    const discovery = skills[host];
    log(`  Installed skills: ${discovery.found}/${source.count} (${discovery.root})`);
    if (!discovery.ok) {
      log(`  Missing: ${discovery.missing.join(', ') || 'source skills'}`);
      if (discovery.contained) log(`  ${entry.name} ignores linked skills; it needs copies inside the skill folder.`);
    }
    log(`  Instructions: ${discovery.instructions.file} ${discovery.instructions.ok ? 'present' : 'missing'}`);
    if (!discovery.ok || !discovery.instructions.ok) log('  Fix: run bash node_modules/game-anything/scripts/install.sh .');
  }

  for (const line of ['code', 'open']) {
    const status = art[line];
    log(`Art ${line}: ${status.ok ? 'available' : 'unavailable'} (${status.why})`);
  }
  log(`Art gen CLI: ${art.gen.cli.why}`);
  log(`Art gen host tools: ${art.gen.host.status} (${art.gen.host.why})`);
  if (!art.open.ok) log('  Fix for open art: check access to the configured open-asset catalogue, or use another art line.');

  const engines = engineInventory({ cwd });
  reportEngines(engines, log);
  const ok = node.ok && (!requireBrowser || browser.ok) && (!host || skills[host].workingEntry);
  return { ok, headless: { ok: node.ok }, browser, node, ...(browser.engine === 'chromium' && { chromium: browser }), source, skills, hosts, modelHosts, localLlm, art, engines };
}
