#!/usr/bin/env node
// Local OpenAI-compatible model adapter for the Game-Anything `command:` host contract.
// Reads the prompt on stdin, attaches any screenshots in GA_REVIEW_DIR/images/ as base64 image_url
// parts, requests JSON output conforming to schema.json, validates required keys, and prints one
// JSON value to stdout.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { requiredKeys } from './review-host.mjs';

export const DEFAULT_BASE_URL = 'http://127.0.0.1:11434/v1';
export const DEFAULT_API_KEY = 'ollama';
export const DEFAULT_TIMEOUT_MS = 110000;

const MEDIA_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

export function describeLocalLlm(env = process.env) {
  const baseUrl = (env.GA_LOCAL_LLM_BASE_URL || DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
  const model = (env.GA_LOCAL_LLM_MODEL || env.GA_REVIEW_MODEL || '').trim() || null;
  const apiKey = (env.GA_LOCAL_LLM_API_KEY || DEFAULT_API_KEY).trim();
  const rawTimeout = Number(env.GA_LOCAL_LLM_TIMEOUT_MS);
  const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : DEFAULT_TIMEOUT_MS;
  return {
    configured: Boolean(model),
    baseUrl,
    model,
    apiKey,
    timeoutMs,
    script: fileURLToPath(import.meta.url),
  };
}

function readSchema(env) {
  const schemaPath = env.GA_REVIEW_SCHEMA || (env.GA_REVIEW_DIR ? path.join(env.GA_REVIEW_DIR, 'schema.json') : null);
  if (!schemaPath || !existsSync(schemaPath)) return null;
  return JSON.parse(readFileSync(schemaPath, 'utf8'));
}

function readImages(env) {
  if (!env.GA_REVIEW_DIR) return [];
  const imagesDir = path.join(env.GA_REVIEW_DIR, 'images');
  if (!existsSync(imagesDir)) return [];
  return readdirSync(imagesDir)
    .sort()
    .map((name) => path.join(imagesDir, name))
    .filter((file) => statSync(file).isFile())
    .map((file) => {
      const ext = path.extname(file).toLowerCase();
      const mediaType = MEDIA_TYPES[ext] ?? 'image/png';
      const data = readFileSync(file).toString('base64');
      return { name: path.basename(file), url: `data:${mediaType};base64,${data}` };
    });
}

function parseJsonReply(content) {
  if (typeof content !== 'string' || !content.trim()) {
    throw new Error('local-llm returned empty content');
  }
  const trimmed = content.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    return JSON.parse(candidate);
  } catch (error) {
    throw new Error(`local-llm returned invalid JSON: ${error.message}`);
  }
}

async function postChatCompletion({ baseUrl, apiKey, payload, timeoutMs, fetchImpl }) {
  const response = await fetchImpl(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  return { ok: response.ok, status: response.status, text };
}

export async function runLocalLlm({ prompt, env = process.env, fetchImpl = fetch } = {}) {
  const config = describeLocalLlm(env);
  if (!config.model) {
    throw new Error('Set GA_LOCAL_LLM_MODEL (or pass a judge model via GA_REVIEW_MODEL) to use local-llm-judge');
  }
  const textPrompt = (prompt ?? '').trim() || (
    env.GA_REVIEW_PROMPT && existsSync(env.GA_REVIEW_PROMPT)
      ? readFileSync(env.GA_REVIEW_PROMPT, 'utf8').trim()
      : ''
  );
  if (!textPrompt) throw new Error('local-llm-judge received an empty prompt');

  const schema = readSchema(env);
  const images = readImages(env);
  const messages = [];
  if (schema) {
    messages.push({
      role: 'system',
      content: `Reply with a single valid JSON object matching this JSON Schema and nothing else:\n${JSON.stringify(schema)}`,
    });
  } else {
    messages.push({
      role: 'system',
      content: 'Reply with a single valid JSON value and nothing else.',
    });
  }
  if (images.length) {
    messages.push({
      role: 'user',
      content: [
        { type: 'text', text: textPrompt },
        ...images.map((image) => ({ type: 'image_url', image_url: { url: image.url } })),
      ],
    });
  } else {
    messages.push({ role: 'user', content: textPrompt });
  }

  const basePayload = { model: config.model, temperature: 0, messages };
  let res = await postChatCompletion({
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    payload: { ...basePayload, response_format: { type: 'json_object' } },
    timeoutMs: config.timeoutMs,
    fetchImpl,
  });

  if (!res.ok && res.status === 400 && /response_format/i.test(res.text)) {
    res = await postChatCompletion({
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
      payload: basePayload,
      timeoutMs: config.timeoutMs,
      fetchImpl,
    });
  }

  if (!res.ok) {
    throw new Error(`local-llm endpoint returned HTTP ${res.status}: ${res.text.slice(0, 200)}`);
  }

  let data;
  try { data = JSON.parse(res.text); }
  catch (error) { throw new Error(`local-llm endpoint returned non-JSON body: ${error.message}`); }

  const content = data?.choices?.[0]?.message?.content;
  const parsed = parseJsonReply(content);
  return schema ? requiredKeys(parsed, schema, 'local-llm') : parsed;
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  try {
    const prompt = readFileSync(0, 'utf8');
    const answer = await runLocalLlm({ prompt });
    process.stdout.write(JSON.stringify(answer) + '\n');
  } catch (error) {
    process.stderr.write(`${error?.message || error}\n`);
    process.exit(1);
  }
}
