import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { doctor, skillInventory } from '../lib/doctor.mjs';
import { HOSTS } from '../lib/hosts.mjs';

const repo = fileURLToPath(new URL('../../../', import.meta.url));

for (const host of HOSTS) {
  test(`doctor finds ${host.name}'s skills and instructions file`, (t) => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'ga-doctor-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const cwd = path.join(root, 'workspace');
    const before = skillInventory(cwd).skills[host.id];
    assert.deepEqual(before.instructions, { file: host.instructions, ok: false });
    assert.equal(before.found, 0);

    const dest = path.join(cwd, host.skills);
    mkdirSync(dest, { recursive: true });
    for (const skill of readdirSync(path.join(repo, 'harness/skills'), { withFileTypes: true })) {
      if (skill.isDirectory()) cpSync(path.join(repo, 'harness/skills', skill.name), path.join(dest, skill.name), { recursive: true });
    }
    const withoutInstructions = skillInventory(cwd);
    assert.equal(withoutInstructions.skills[host.id].ok, true);
    assert.equal(withoutInstructions.skills[host.id].workingEntry, false);

    writeFileSync(path.join(cwd, host.instructions), 'fixture\n');
    const after = skillInventory(cwd);
    assert.equal(after.skills[host.id].workingEntry, true);
    assert.equal(after.skills[host.id].found, after.source.count);
    assert.deepEqual(after.source, withoutInstructions.source);
  });
}

test('doctor counts nanobot skills only when they are copies inside the skill folder', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ga-doctor-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = path.join(root, 'workspace');
  const dest = path.join(cwd, '.agents/skills');
  mkdirSync(dest, { recursive: true });
  const names = readdirSync(path.join(repo, 'harness/skills'), { withFileTypes: true }).filter((skill) => skill.isDirectory()).map((skill) => skill.name);
  for (const name of names) symlinkSync(path.join(repo, 'harness/skills', name), path.join(dest, name), 'dir');
  const linked = skillInventory(cwd);
  assert.equal(linked.skills.codex.ok, true);
  assert.equal(linked.skills.nanobot.found, 0);
  assert.equal(linked.skills.nanobot.workingEntry, false);

  for (const name of names) {
    rmSync(path.join(dest, name));
    cpSync(path.join(repo, 'harness/skills', name), path.join(dest, name), { recursive: true });
  }
  writeFileSync(path.join(cwd, 'AGENTS.md'), 'fixture\n');
  const copied = skillInventory(cwd);
  assert.equal(copied.skills.nanobot.ok, true);
  assert.equal(copied.skills.nanobot.workingEntry, true);
});

test('doctor reports local LLM adapter state without exposing apiKey', async (t) => {
  const prevModel = process.env.GA_LOCAL_LLM_MODEL;
  const prevBase = process.env.GA_LOCAL_LLM_BASE_URL;
  const prevKey = process.env.GA_LOCAL_LLM_API_KEY;
  process.env.GA_LOCAL_LLM_MODEL = 'gemma4:12b';
  process.env.GA_LOCAL_LLM_BASE_URL = 'http://127.0.0.1:11434/v1';
  process.env.GA_LOCAL_LLM_API_KEY = 'secret-test-key';
  t.after(() => {
    if (prevModel === undefined) delete process.env.GA_LOCAL_LLM_MODEL; else process.env.GA_LOCAL_LLM_MODEL = prevModel;
    if (prevBase === undefined) delete process.env.GA_LOCAL_LLM_BASE_URL; else process.env.GA_LOCAL_LLM_BASE_URL = prevBase;
    if (prevKey === undefined) delete process.env.GA_LOCAL_LLM_API_KEY; else process.env.GA_LOCAL_LLM_API_KEY = prevKey;
  });
  const lines = [];
  const report = await doctor({ cwd: repo, log: (line) => lines.push(line) });
  assert.equal(report.localLlm.configured, true);
  assert.equal(report.localLlm.model, 'gemma4:12b');
  assert.equal(report.localLlm.baseUrl, 'http://127.0.0.1:11434/v1');
  assert.equal('apiKey' in report.localLlm, false);
  assert.ok(lines.some((line) => line.includes('Local LLM adapter: configured (gemma4:12b @ http://127.0.0.1:11434/v1)')));
});
