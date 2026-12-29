import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import test from 'node:test';
import { createPreviewServer } from '../scripts/dev-server.mjs';

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return server.address().port;
}

async function setup(t, handler, getToken = async () => 'fake-login') {
  const port = await listen(t, createServer(handler));
  const backend = { baseURL: `http://127.0.0.1:${port}/v1`, maxRetries: 0, timeout: 3000 };
  const preview = await listen(t, createPreviewServer(0, { getToken, backend }));
  return async (body = { input: 'hello' }, origin = 'http://127.0.0.1:3000') => {
    const req = request({
      method: 'POST', hostname: '127.0.0.1', port: preview, path: '/__assistant/responses',
      headers: { origin, host: '127.0.0.1:3000', 'Content-Type': 'application/json' },
    });
    req.end(JSON.stringify(body));
    return (await once(req, 'response'))[0];
  };
}

async function read(response) {
  let text = '';
  for await (const chunk of response) text += chunk;
  return text;
}

test('preview rejects invalid requests before CLI lookup and handles missing login', async t => {
  let attempts = 0;
  const post = await setup(t, () => assert.fail('unexpected upstream request'), async () => {
    attempts++;
    throw Error('private CLI output');
  });
  for (const [body, origin, expected] of [
    [{ input: 'ok' }, 'https://example.test', 403],
    [{ input: ' ' }, undefined, 400],
    [{ input: 'x'.repeat(65536) }, undefined, 413],
    [{ input: 'ok', previous_response_id: 42 }, undefined, 400],
  ]) {
    const response = await post(body, origin);
    assert.equal(response.statusCode, expected);
    await read(response);
  }
  assert.equal(attempts, 0);
  const response = await post();
  assert.equal(response.statusCode, 401);
  const body = await read(response);
  assert.match(body, /oc login/);
  assert.doesNotMatch(body, /private/);
});

test('preview passes useful upstream errors and suppresses sensitive fields', async t => {
  const cases = [
    [401, { message: 'private' }, /oc login/],
    [403, { message: 'private' }, /Access denied/],
    [404, { detail: { response: { message: 'Unknown model' }, cause: 'Missing configuration' } }, /Unknown model · Missing configuration/],
    [400, 'Invalid request', /Invalid request/],
    [422, { detail: [{ msg: 'Missing input', input: 'private' }, { msg: 'Bad model' }] }, /Missing input · Bad model/],
    [500, { error: { message: 'Bearer private' } }, /Check the local backend/],
    [503, { detail: { cause: 'MCP unavailable' } }, /MCP unavailable/],
    [200, { message: 'private' }, /unexpected response/],
  ];
  let next = 0;
  const post = await setup(t, (_, res) => {
    const [status, body] = cases[next++];
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
  for (const [status, , pattern] of cases) {
    const response = await post();
    assert.equal(response.statusCode, status === 200 ? 502 : status);
    const body = await read(response);
    assert.match(body, pattern);
    assert.doesNotMatch(body, /private/);
  }
});

test('preview streams immediately and cancels upstream on disconnect', { timeout: 6000 }, async t => {
  const closed = Promise.withResolvers();
  const post = await setup(t, async (req, res) => {
    assert.equal(req.url, '/v1/responses');
    assert.equal(req.headers['x-lcs-merge-server-tools'], 'true');
    const payload = JSON.parse(await read(req));
    assert.equal(payload.input, 'hello');
    assert.equal(payload.previous_response_id, 'previous');
    assert.equal(payload.stream, true);
    res.once('close', closed.resolve);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: {"type":"response.created"}\n\n');
  });
  const response = await post({ input: 'hello', previous_response_id: 'previous' });
  assert.equal(response.statusCode, 200);
  assert.match(String((await once(response, 'data'))[0]), /response.created/);
  response.destroy();
  await closed.promise;
});
