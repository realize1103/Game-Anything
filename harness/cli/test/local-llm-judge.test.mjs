import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { askImages } from '../lib/review-host.mjs';
import { describeLocalLlm, runLocalLlm } from '../lib/local-llm-judge.mjs';

const adapterScript = fileURLToPath(new URL('../lib/local-llm-judge.mjs', import.meta.url));

function withEnv(t, entries) {
  const before = Object.fromEntries(Object.keys(entries).map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(entries)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  t.after(() => {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

async function startMockServer(t, handler) {
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
    await handler(req, res, body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address();
  return `http://127.0.0.1:${port}/v1`;
}

test('requires GA_LOCAL_LLM_MODEL or GA_REVIEW_MODEL', async () => {
  await assert.rejects(
    () => runLocalLlm({ prompt: 'hello', env: {} }),
    /GA_LOCAL_LLM_MODEL/,
  );
  const info = describeLocalLlm({});
  assert.equal(info.configured, false);
  assert.equal(info.baseUrl, 'http://127.0.0.1:11434/v1');
});

test('sends base64 images, schema guidance, and validates response against schema.json', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ga-local-llm-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, 'images'));
  await writeFile(path.join(dir, 'images/01-screen.png'), Buffer.from('fake-png-bytes'));
  const schema = {
    type: 'object',
    required: ['about', 'count'],
    properties: { about: { type: 'string' }, count: { type: 'integer' } },
  };
  await writeFile(path.join(dir, 'schema.json'), JSON.stringify(schema));

  let captured;
  const baseUrl = await startMockServer(t, (req, res, body) => {
    captured = { url: req.url, auth: req.headers.authorization, body };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ about: 'room management', count: 1 }) } }],
    }));
  });

  const answer = await runLocalLlm({
    prompt: 'Describe the game screen.',
    env: {
      GA_LOCAL_LLM_BASE_URL: baseUrl,
      GA_REVIEW_MODEL: 'vision-test-model',
      GA_REVIEW_DIR: dir,
      GA_REVIEW_SCHEMA: path.join(dir, 'schema.json'),
    },
  });

  assert.deepEqual(answer, { about: 'room management', count: 1 });
  assert.equal(captured.url, '/v1/chat/completions');
  assert.equal(captured.auth, 'Bearer ollama');
  assert.equal(captured.body.model, 'vision-test-model');
  assert.deepEqual(captured.body.response_format, { type: 'json_object' });
  const userMessage = captured.body.messages.find((m) => m.role === 'user');
  assert.ok(Array.isArray(userMessage.content));
  const imagePart = userMessage.content.find((p) => p.type === 'image_url');
  assert.equal(
    imagePart.image_url.url,
    `data:image/png;base64,${Buffer.from('fake-png-bytes').toString('base64')}`,
  );
});

test('retries without response_format when endpoint rejects it', async (t) => {
  let calls = 0;
  const baseUrl = await startMockServer(t, (req, res, body) => {
    calls += 1;
    if (calls === 1 && body.response_format) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'response_format is not supported' } }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      choices: [{ message: { content: '```json\n{"ok":true}\n```' } }],
    }));
  });

  const answer = await runLocalLlm({
    prompt: 'Return {"ok":true}.',
    env: { GA_LOCAL_LLM_BASE_URL: baseUrl, GA_LOCAL_LLM_MODEL: 'local-test' },
  });
  assert.equal(calls, 2);
  assert.deepEqual(answer, { ok: true });
});

test('fails loudly when response violates schema required keys or types', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ga-local-llm-bad-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'schema.json'), JSON.stringify({
    type: 'object',
    required: ['about', 'goal'],
    properties: { about: { type: 'string' }, goal: { type: 'string' } },
  }));

  const baseUrl = await startMockServer(t, (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ about: 'only one field' }) } }],
    }));
  });

  await assert.rejects(
    () => runLocalLlm({
      prompt: 'Inspect.',
      env: {
        GA_LOCAL_LLM_BASE_URL: baseUrl,
        GA_LOCAL_LLM_MODEL: 'local-test',
        GA_REVIEW_SCHEMA: path.join(dir, 'schema.json'),
      },
    }),
    /missing "goal"/,
  );
});

test('works end-to-end through askImages command:<argv> host contract', async (t) => {
  const baseUrl = await startMockServer(t, (req, res, body) => {
    assert.equal(body.model, 'local-vision-e2e');
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ about: 'triage', goal: 'help patients' }) } }],
    }));
  });

  withEnv(t, {
    GA_LOCAL_LLM_BASE_URL: baseUrl,
    GA_LOCAL_LLM_MODEL: 'local-vision-e2e',
  });

  const host = `command:${JSON.stringify([process.execPath, adapterScript])}`;
  const { answer } = await askImages({
    host,
    images: [{ name: 'screen.png', bytes: Buffer.from('png') }],
    prompt: 'What is this game?',
    schema: {
      type: 'object',
      required: ['about', 'goal'],
      properties: { about: { type: 'string' }, goal: { type: 'string' } },
    },
    timeout: 15000,
  });

  assert.deepEqual(answer, { about: 'triage', goal: 'help patients' });
});
