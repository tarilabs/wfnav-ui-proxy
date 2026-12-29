import { execFile } from 'node:child_process';
import { createServer, request } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { errorDetail } from '../widget/errors.mjs';
import OpenAI from 'openai';

const exec = promisify(execFile);
const origin = 'http://127.0.0.1:3000';
const responsesPath = '/__assistant/responses';
export const model = process.env.WFNAV_DEV_MODEL?.trim() || 'openai/rits/zai-org/glm-5-3';
const lightspeed = {
  baseURL: 'http://127.0.0.1:8080/v1',
  maxRetries: 0,
  timeout: 300_000,
  fetch: (url, options) => fetch(url, { ...options, redirect: 'error' }),
};

function error(response, status, message) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify({ error: { message } }));
}

async function cliToken(signal) {
  return (await exec('oc', ['whoami', '-t'], { timeout: 10_000, signal })).stdout.trim();
}

async function respond(req, res, { getToken = cliToken, backend = lightspeed }) {
  if (req.method !== 'POST' || req.headers.origin !== origin || req.headers.host !== '127.0.0.1:3000') {
    error(res, 403, 'Open the local preview at http://127.0.0.1:3000.');
    return;
  }

  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 64 * 1024) {
      error(res, 413, 'The request is too large.');
      req.resume();
      return;
    }
    chunks.push(chunk);
  }

  let input;
  let previousResponseId;
  try {
    ({ input, previous_response_id: previousResponseId } = JSON.parse(Buffer.concat(chunks)));
    if (typeof input !== 'string' || !input.trim() ||
        (previousResponseId !== undefined && typeof previousResponseId !== 'string')) {
      throw new Error('Invalid input');
    }
  } catch {
    error(res, 400, 'Enter a message to send.');
    return;
  }

  const abort = new AbortController();
  res.once('close', () => abort.abort());
  let token;
  try {
    token = await getToken(abort.signal);
    if (!token) throw new Error('Empty token');
  } catch {
    if (!abort.signal.aborted) error(res, 401, 'Run oc login in your terminal, then try again.');
    return;
  }

  try {
    const client = new OpenAI({
      ...backend,
      apiKey: token,
      adminAPIKey: null,
      organization: null,
      project: null,
    });
    const upstream = await client.responses.create({
      model,
      input,
      stream: true,
      store: true,
      previous_response_id: previousResponseId,
    }, {
      signal: abort.signal,
      headers: {
        'X-LCS-Merge-Server-Tools': 'true',
        'MCP-HEADERS': JSON.stringify({ 'rhoai-mcp': { Authorization: `Bearer ${token}` } }),
      },
    }).asResponse();

    if (!upstream.body || !upstream.headers.get('content-type')?.startsWith('text/event-stream')) {
      await upstream.body?.cancel();
      error(res, 502, 'Lightspeed returned an unexpected response.');
      return;
    }

    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    res.flushHeaders();
    await pipeline(Readable.fromWeb(upstream.body), res);
  } catch (failure) {
    if (abort.signal.aborted) return;
    if (res.headersSent) {
      res.destroy();
      return;
    }
    const status = failure instanceof OpenAI.APIError ? failure.status : undefined;
    if (status === 401) {
      error(res, 401, 'Lightspeed rejected the local login. Run oc login in your terminal, then retry.');
    } else if (status === 403) {
      error(res, 403, 'Access denied. Check your permissions for Lightspeed.');
    } else {
      // The SDK keeps plain-text error bodies only in the status-prefixed message.
      const detail = status && errorDetail(failure.error ?? failure.message?.replace(/^\d{3} /, ''));
      const fallback = status ? 'Check the local backend.' : 'Cannot reach the local Lightspeed server.';
      error(res, status >= 400 && status <= 599 ? status : 502,
        detail || fallback);
    }
  }
}

export function createPreviewServer(port, options = {}) {
  return createServer((req, res) => {
    if (req.url === responsesPath) {
      respond(req, res, options).catch(() => {
        if (!res.headersSent && !res.destroyed) error(res, 500, 'The preview could not process the request.');
      });
      return;
    }

    const preview = request({
      hostname: '127.0.0.1',
      port,
      path: req.url,
      method: req.method,
      headers: { ...req.headers, host: `127.0.0.1:${port}` },
    }, (upstream) => {
      res.writeHead(upstream.statusCode, upstream.headers);
      upstream.pipe(res);
    });
    preview.on('error', () => error(res, 502, 'The preview server is unavailable.'));
    res.on('close', () => preview.destroy());
    req.pipe(preview);
  });
}

export function servePreview(port) {
  return createPreviewServer(port).listen(3000, '127.0.0.1');
}
