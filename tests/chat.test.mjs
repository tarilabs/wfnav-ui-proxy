import assert from 'node:assert/strict';
import { test, before, after } from 'node:test';
import { chromium } from 'playwright';

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => browser?.close());

const delta = (delta) => ({ type: 'response.output_text.delta', delta });
const completed = (id, fields = {}) => ({ type: 'response.completed', response: { id, ...fields } });

async function dashboard(t, options = {}) {
  const page = await browser.newPage(options);
  t.after(() => page.close());
  page.setDefaultTimeout(4000);
  await page.route('**/*', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/' || path === '/projects') return route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><div id="assistant-root"></div><script type="module" src="/__assistant/assets/widget.js"></script>',
    });
    return route.fulfill({ path: 'assets/' + path.split('/').pop() });
  });
  await page.addInitScript(() => {
    window.requests = [];
    window.statusCode = 200;
    window.fetch = async (url, { body, signal }) => {
      if (url === '/api/status') {
        return Response.json({ kube: { userName: 'tester' } }, { status: statusCode });
      }
      requests.push(JSON.parse(body));
      if (window.failure) {
        const { status, code } = window.failure;
        window.failure = null;
        return Response.json({ error: { code } }, { status });
      }
      return new Response(new ReadableStream({
        start(controller) {
          window.stream = controller;
          signal.addEventListener('abort', () => controller.error(signal.reason));
        },
      }), { headers: { 'Content-Type': 'text/event-stream' } });
    };
  });
  await page.goto('https://example.test/');
  const button = (name) => page.getByRole('button', { name, exact: true });
  return { page, button };
}

test('only the launcher loads before interaction and panel assets load once', async (t) => {
  const { page, button } = await dashboard(t);
  const assets = () => page.evaluate(() => performance.getEntriesByType('resource')
    .map(entry => entry.name.split('/').pop()).filter(name => /\.(css|js)$/.test(name)).sort());
  assert.deepEqual(await assets(), ['widget.js']);
  assert.equal(await page.locator('textarea').count(), 0);
  for (let i = 0; i < 2; i++) {
    await button('Open assistant chat').click();
    await button('Close').click();
    assert.deepEqual(await assets(), ['panel.css', 'panel.js', 'widget.js']);
  }
});

for (const intent of ['hover', 'focus']) {
  test(`launcher ${intent} loads both assets once and waits for activation to mount`, async (t) => {
    const { page, button } = await dashboard(t);
    const launcher = button('Open assistant chat');
    const requests = [];
    page.on('request', request => {
      if (/panel\.(css|js)/.test(request.url())) requests.push(request.url().split('/').pop());
    });
    const loaded = ['panel.css', 'panel.js'].map(file =>
      page.waitForEvent('requestfinished', request => request.url().endsWith(file)));
    await launcher[intent]();
    await Promise.all(loaded);
    assert.equal(await page.locator('textarea').count(), 0);
    assert.equal(await launcher.getAttribute('aria-expanded'), 'false');
    await launcher.click();
    await page.locator('textarea').waitFor();
    assert.deepEqual(requests.sort(), ['panel.css', 'panel.js']);
  });
}

for (const asset of ['panel.css', 'panel.js']) {
  test(`a failed ${asset} can be retried without reloading the dashboard`, async (t) => {
    const { page, button } = await dashboard(t);
    await page.route('**/' + asset, route => route.abort(), { times: 1 });
    await button('Open assistant chat').dispatchEvent('click');
    await page.getByText(/Chat failed to load/).waitFor();
    await button('Open assistant chat').click();
    await page.locator('textarea').waitFor();
    assert.equal(await page.locator('.assistant-panel').count(), 1);
  });
}

async function chat(t, options) {
  const { page, button } = await dashboard(t, options);
  await button('Open assistant chat').click();
  const dots = page.locator('.pf-chatbot__message-loading-dots');
  const bot = page.locator('.pf-chatbot__message--bot');
  const alert = page.locator('.pf-v6-c-alert');
  async function send(prompt) {
    await page.locator('textarea').fill(prompt);
    await page.locator('textarea').press('Enter');
    await dots.waitFor();
    return page.evaluate(() => requests.at(-1));
  }
  async function emit(...events) {
    await page.evaluate((events) => {
      for (const event of events) {
        if (event === null) return stream.close();
        const bytes = new TextEncoder().encode('data: ' + JSON.stringify(event) + '\n\n');
        for (let i = 0; i < bytes.length; i += 7) stream.enqueue(bytes.slice(i, i + 7));
      }
    }, events);
  }
  async function finish(...events) {
    await emit(...events, null);
    await button('Stop').waitFor({ state: 'hidden' });
    assert.equal(await dots.count(), 0);
  }
  return { page, button, send, emit, finish, bot, alert, dots };
}

test('wait through tools, stop before and during output, retry a failure', async (t) => {
  const { page, button, send, emit, finish, bot, alert, dots } = await chat(t);
  await send('first');
  assert.ok(await button('New conversation').isDisabled());
  await emit({ type: 'response.created' }, { type: 'response.output_item.added', item: { type: 'function_call' } }, delta(' '));
  assert.ok(await dots.isVisible());
  await button('Stop').click();
  await alert.waitFor();
  assert.equal(await bot.count(), 0);
  await send('second');
  await emit(delta('Partial'));
  await bot.getByText('Partial').waitFor();
  await button('Stop').click();
  await alert.nth(1).waitFor();
  assert.match(await bot.innerText(), /Partial/);
  await send('third');
  await finish({ type: 'response.failed', response: { error: { message: 'Service unavailable' } } });
  assert.match(await alert.last().innerText(), /Service unavailable/);
  await button('Retry').click();
  await dots.waitFor();
  await finish(delta('**hel'), delta('lo**'), completed('r1', { output_text: '**hello**' }));
  assert.deepEqual(await bot.locator('strong').allTextContents(), ['hello']);
  assert.equal(await page.locator('.pf-chatbot__message--user').count(), 3);
  assert.deepEqual(await page.evaluate(() => requests.map(r => r.input.split('\n\n').at(-1))), ['first', 'second', 'third', 'third']);
});

test('final-only refusal, interrupted and unusable turns preserve context until reset', async (t) => {
  const { button, send, finish, bot, alert } = await chat(t);
  await send('start');
  await finish(completed('good', { output_text: 'Answer' }));
  await send('blocked');
  const item = { type: 'message', role: 'assistant', content: [{ type: 'refusal', refusal: 'Declined' }] };
  await finish({ type: 'response.output_item.done', item }, completed('modr_1', { output: [item] }));
  await bot.getByText('Declined').waitFor();
  for (const [reason, events] of [
    [/token limit/, [delta('partial'), { type: 'response.incomplete', response: { incomplete_details: { reason: 'max_output_tokens' } } }]],
    [/before the reply completed/, [delta('disconnected')]],
    [/Service failed/, [delta('unfinished'), { type: 'response.failed', message: 'Service failed' }]],
    [/no text/, [completed('empty')]],
    [/malformed/, [delta(null)]],
    [/tool call failed/, [delta('progress'), completed('bad', { output: [{ status: 'failed' }] })]],
  ]) {
    assert.equal((await send('next')).previous_response_id, 'good');
    await finish(...events);
    assert.match(await alert.last().innerText(), reason);
  }
  assert.equal(await bot.count(), 6);
  assert.match(await bot.nth(4).innerText(), /unfinished/);
  assert.doesNotMatch(await bot.nth(4).innerText(), /Service failed/);
  assert.equal((await send('again')).previous_response_id, 'good');
  await finish(delta('draft'), completed('new', {
    output: [{ type: 'message', role: 'assistant', content: [
      { type: 'output_text', text: 'Final' }, { type: 'output_text', text: 'Answer' },
    ] }],
  }));
  assert.deepEqual(await bot.last().locator('p').allTextContents(), ['Final', 'Answer']);
  await button('New conversation').click();
  assert.equal(await alert.count(), 0);
  assert.equal(await bot.count(), 0);
  assert.ok(!('previous_response_id' in await send('fresh')));
  await finish(completed('fresh', { output_text: 'Done' }));
});

test('each message keeps its send or first reply time across streaming and later turns', async (t) => {
  const { page, send, emit, finish, bot } = await chat(t);
  const times = () => page.locator('.assistant-transcript time').allTextContents();
  const setMinute = minute => page.clock.setFixedTime(new Date(Date.UTC(2026, 0, 1, 12, minute)));
  await setMinute(0);
  await send('first');
  const [promptTime] = await times();
  await setMinute(1);
  await emit(delta('Hello'));
  await bot.getByText('Hello').waitFor();
  const [, replyTime] = await times();
  assert.notEqual(promptTime, replyTime);
  await setMinute(2);
  await finish(delta(' there'), completed('one'));
  await send('second');
  const [, , secondTime] = await times();
  assert.notEqual(secondTime, replyTime);
  await setMinute(3);
  await finish(delta('Done'), completed('two'));
  const result = await times();
  assert.deepEqual(result.slice(0, 3), [promptTime, replyTime, secondTime]);
  assert.equal(new Set(result).size, 4);
});

test('keeps up with consecutive streaming updates between paints', async (t) => {
  const { page, send, finish, bot } = await chat(t);
  await send('stream');
  await page.evaluate(async () => {
    const encoder = new TextEncoder();
    for (let i = 0; i < 30; i++) {
      await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
      const event = { type: 'response.output_text.delta', delta: 'Streaming paragraph ' + i + '\n\n' };
      stream.enqueue(encoder.encode('data: ' + JSON.stringify(event) + '\n\n'));
    }
  });
  await bot.getByText('Streaming paragraph 29').waitFor();
  const box = page.locator('.pf-chatbot__messagebox');
  const distance = await box.evaluate(async el => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return el.scrollHeight - el.clientHeight - el.scrollTop;
  });
  assert.ok(distance <= 1, 'distance from bottom during streaming: ' + distance);
  await finish(completed('done'));
});

test('scrolling up pauses following until returning to the bottom', async (t) => {
  const { page, send, emit, finish, bot } = await chat(t);
  const box = page.locator('.pf-chatbot__messagebox');
  const distance = () => box.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
  await send('long');
  const block = 'A paragraph of text.\n\n'.repeat(40);
  for (const marker of ['one', 'two', 'three']) {
    const before = await box.evaluate(el => el.scrollTop);
    await emit(delta(block + marker + '\n\n'));
    await bot.getByText(marker, { exact: true }).waitFor();
    await page.waitForTimeout(300);
    if (marker === 'two') {
      assert.ok(before > 0);
      assert.equal(await box.evaluate(el => el.scrollTop), before);
    } else {
      assert.ok(await distance() < 5, 'distance ' + await distance());
    }
    await box.hover();
    await page.mouse.wheel(0, marker === 'one' ? -400 : 10000);
    await page.waitForTimeout(300);
  }
  await finish(completed('done'));
});

const starter = 'Which data science projects are available?';
for (const viewport of [{ width: 1440, height: 960 }, { width: 375, height: 667 }]) {
  test(`welcome and keyboard controls at ${viewport.width}px`, async (t) => {
    const { page, button, finish, dots } = await chat(t, { viewport, reducedMotion: 'reduce' });
    const input = page.locator('textarea');
    const note = page.getByRole('note', { name: 'AI disclaimer' });
    await input.waitFor();
    assert.ok(await input.evaluate(el => el.matches(':focus')));
    for (const el of [button(starter), note, page.locator('#assistant-hint'), page.locator('.assistant-header')]) {
      assert.ok(await el.isVisible());
      const bounds = await el.boundingBox();
      assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= viewport.width);
      assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= viewport.height);
    }
    assert.equal(await page.locator('.assistant-header strong').textContent(), 'Workflow Navigator');
    const titleRow = await page.locator('.assistant-header').boundingBox();
    const close = await button('Close').boundingBox();
    assert.ok(close.x + close.width <= titleRow.x + titleRow.width);
    const disclaimer = await note.boundingBox();
    assert.equal(disclaimer.x, titleRow.x);
    assert.equal(disclaimer.width, titleRow.width);
    assert.ok(disclaimer.y + disclaimer.height <= (await page.locator('.pf-chatbot__header__divider').boundingBox()).y);
    const background = () => page.locator('.assistant-panel').evaluate(el => getComputedStyle(el).backgroundColor);
    const light = await background();
    await page.evaluate(() => document.documentElement.classList.add('pf-v6-theme-dark'));
    assert.equal(await background(), 'rgb(21, 21, 21)');
    assert.notEqual(await background(), light);
    await page.evaluate(() => document.documentElement.classList.remove('pf-v6-theme-dark'));
    assert.equal(await background(), light);
    await button(starter).click();
    await dots.waitFor();
    assert.equal(await dots.evaluate(el => getComputedStyle(el).animationName), 'none');
    assert.equal(await page.evaluate(() => requests[0].input),
      `Current OpenShift AI dashboard context (for reference only): Dashboard home · No project identified\n\n${starter}`);
    await finish(completed('first', { output_text: 'Your projects' }));
    assert.ok(await note.isVisible());
    await input.fill('draft');
    await input.press('Shift+Enter');
    assert.equal(await input.inputValue(), 'draft\n');
    await page.evaluate(() => { document.body.style.overflow = 'auto'; });
    const overflow = () => page.evaluate(() => getComputedStyle(document.body).overflow);
    await button('Maximize').click();
    assert.equal(await overflow(), 'hidden');
    await page.evaluate(() => { document.body.style.overflow = 'scroll'; });
    assert.equal(await overflow(), 'hidden');
    await page.keyboard.press('Escape');
    await button('Maximize').waitFor();
    assert.equal(await overflow(), 'scroll');
    await page.keyboard.press('Escape');
    await button('Open assistant chat').waitFor();
    await page.locator('.assistant-launcher button:focus').waitFor();
    await page.evaluate(() => history.pushState({}, '', '/projects'));
    await button('Open assistant chat').click();
    assert.equal(await input.inputValue(), 'draft\n');
    assert.ok(await page.locator('.pf-chatbot__message--bot').isVisible());
    await page.reload();
    await button('Open assistant chat').click();
    assert.equal(await input.inputValue(), '');
    assert.ok(await button(starter).isVisible());
  });
}

test('session checks pause sends, preserve drafts and never replay requests', async (t) => {
  const { page, button, dots, finish, send, bot } = await chat(t);
  await send('first');
  await finish(completed('good', { output_text: 'Answer' }));
  const input = page.locator('textarea');
  await page.evaluate(() => { window.failure = { status: 401, code: 'session_expired' }; });
  await input.fill('follow-up');
  await input.press('Enter');
  await page.getByRole('link', { name: 'Sign in to dashboard' }).waitFor();
  await input.fill('unsent');
  for (const [status, title] of [[503, 'Cannot verify'], [403, 'Dashboard access denied']]) {
    await page.evaluate(code => { window.statusCode = code; }, status);
    await button('Recheck session').click();
    await page.getByText(title, { exact: false }).first().waitFor();
    await input.press('Enter');
    assert.equal(await input.inputValue(), 'unsent');
    assert.equal(await page.evaluate(() => requests.length), 2);
  }
  await page.evaluate(() => { window.statusCode = 200; });
  await button('Recheck session').click();
  await button('Retry').waitFor();
  assert.equal(await page.evaluate(() => requests.length), 2);
  assert.equal(await bot.count(), 1);
  await button('Retry').click();
  await dots.waitFor();
  assert.equal(await page.evaluate(() => requests.at(-1).previous_response_id), 'good');
  await finish(completed('two', { output_text: 'Recovered' }));
  assert.equal(await input.inputValue(), 'unsent');
  await page.evaluate(() => { window.failure = { status: 403 }; });
  await input.press('Enter');
  await page.getByText(/Access denied/).first().waitFor();
  assert.equal(await button('Recheck session').count(), 0);
});

test('initial dark theme and session recovery on focus', async (t) => {
  const { page, button } = await chat(t);
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      document.documentElement.classList.add('pf-v6-theme-dark', 'pf-v6-theme-high-contrast');
      window.statusCode = 503;
    });
  });
  await page.reload();
  await button('Open assistant chat').click();
  await button('Recheck session').waitFor();
  assert.ok(await button(starter).isDisabled());
  assert.ok(await page.locator('#assistant-root.pf-v6-theme-dark.pf-v6-theme-high-contrast').count());
  await page.evaluate(() => {
    window.statusCode = 200;
    window.dispatchEvent(new Event('focus'));
  });
  await button('Recheck session').waitFor({ state: 'hidden' });
  assert.ok(await button(starter).isEnabled());
  assert.equal(await page.evaluate(() => requests.length), 0);
});

test('maximizing widens the transcript and composer without scaling text', async (t) => {
  const viewport = { width: 1728, height: 992 };
  const { page, button, send, finish, bot } = await chat(t, { viewport });
  const composer = page.locator('textarea');
  const heading = page.locator('.assistant-welcome h2');
  const height = async locator => (await locator.boundingBox()).height;
  const original = await composer.boundingBox();
  const box = page.locator('.pf-chatbot__messagebox');
  const titleHeight = await height(heading);
  await button('Maximize').click();
  assert.equal(await height(heading), titleHeight);
  assert.equal(await height(composer), original.height);
  const bar = page.locator('.pf-chatbot__message-bar');
  const singleLine = await height(bar);
  assert.ok(singleLine <= 52);
  await composer.fill('First line\nSecond line');
  const sendButton = bar.locator('button');
  await sendButton.waitFor();
  assert.ok((await sendButton.boundingBox()).x >= (await composer.boundingBox()).x + (await composer.boundingBox()).width);
  assert.ok(await height(bar) < singleLine * 1.5);
  for (const element of [box, page.locator('.pf-chatbot__footer-container')]) {
    const bounds = await element.boundingBox();
    assert.ok(Math.abs(bounds.width - viewport.width * 0.9) < 1);
    assert.ok(Math.abs(bounds.x - viewport.width * 0.05) < 1);
  }
  await send('long reply');
  await finish(completed('long', { output_text: 'A paragraph of text.\n\n'.repeat(60) + 'Last line' }));
  await bot.getByText('Last line').waitFor();
  assert.ok(await box.evaluate(el => el.scrollHeight > el.clientHeight));
  assert.ok(await page.locator('#assistant-hint').evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
  const paragraph = bot.locator('p').last();
  const expandedHeight = await height(paragraph);
  await button('Restore').click();
  assert.equal((await composer.boundingBox()).width, original.width);
  assert.equal(await height(paragraph), expandedHeight);
});

test('model and diagnostics follow the latest request and clear on reset', async (t) => {
  const { page, button, send, emit, finish } = await chat(t);
  const info = button('Chat diagnostics');
  const dialog = page.getByRole('dialog', { name: 'Chat diagnostics' });
  await send('long model name');
  await finish(completed('long', { model: 'example/'.repeat(30), output_text: 'ok' }));
  const bounds = await page.locator('.assistant-panel').boundingBox();
  const close = await button('Close').boundingBox();
  assert.ok(close.x + close.width <= bounds.x + bounds.width - 16);
  assert.ok(await info.evaluate(el => el.scrollWidth <= el.clientWidth));
  await button('New conversation').click();
  await button('Maximize').click();
  await info.click();
  await dialog.getByText('No requests yet').waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  await button('Restore').waitFor();
  await page.locator('button[aria-label="Chat diagnostics"]:focus').waitFor();
  await send('private prompt');
  await emit({ type: 'response.created', response: { model: 'example-model' } }, delta('private reply'));
  await page.getByText('LCS model: example-model').waitFor();
  await info.click();
  await dialog.getByText('Streaming').waitFor();
  await finish(completed('private-id', { usage: { total_tokens: 123 } }));
  await dialog.getByText('Completed').waitFor();
  const details = await dialog.innerText();
  assert.match(details, /example-model/);
  assert.match(details, /200/);
  assert.match(details, /123/);
  assert.match(details, /\d+ ms/);
  assert.doesNotMatch(details, /private/);
  await dialog.getByRole('button').click();
  await page.evaluate(() => { window.failure = { status: 502 }; });
  await page.locator('textarea').fill('another request');
  await page.locator('textarea').press('Enter');
  await button('Retry').waitFor();
  await info.click();
  await dialog.getByText('502').waitFor();
  assert.doesNotMatch(await dialog.innerText(), /Total tokens|First text/);
  await page.keyboard.press('Escape');
  await button('New conversation').click();
  await info.click();
  await dialog.getByText('No requests yet').waitFor();
});

test('dashboard context follows SPA navigation and retry keeps the original project', async t => {
  const { page, send, finish, button, dots } = await chat(t);
  const navigate = url => page.evaluate(path => history.pushState({}, '', path), url);
  await navigate('/projects/alpha?section=workbenches&private=secret#hidden');
  const first = await send('What is running here?');
  assert.match(first.input, /Workbenches · Project alpha\n\nWhat is running here\?/);
  assert.doesNotMatch(first.input, /private|secret|hidden|https/);
  assert.equal(await page.locator('.assistant-context').innerText(), 'Workbenches · Project alpha');
  await finish({ type: 'response.failed', error: { detail: { cause: 'Try later' } } });
  await navigate('/develop-train/pipelines/runs/beta/private-id');
  await button('Retry').click();
  await dots.waitFor();
  assert.equal(await page.evaluate(() => requests.at(-1).input), first.input);
  await finish(completed('ok', { output_text: 'Answer' }));
  for (const [url, label] of [
    ['/develop-train/pipelines/runs/beta/private-id', 'Pipeline runs · Project beta'],
    ['/develop-train/mlflow/experiments?workspace=demo&other=private', 'MLflow experiments · Project demo'],
    ['/ai-hub/models/deployments/sample', 'Model deployments · Project sample'],
    ['/projects/invalid%20private?section=constructor', 'Project details · No project identified'],
    ['/private', 'Unknown page · No project identified'],
  ]) {
    await navigate(url);
    const next = await send('And here?');
    assert.ok(next.input.includes(label));
    assert.doesNotMatch(next.input, /private|constructor|alpha/);
    assert.equal(next.previous_response_id, 'ok');
    await finish(completed('ok', { output_text: 'Answer' }));
  }
});

test('parallel tool progress stays distinct, private and accessible in forced colors', async t => {
  const { page, send, emit, finish, button, alert } = await chat(t, { forcedColors: 'active' });
  await page.evaluate(() => document.documentElement.classList.add('pf-v6-theme-high-contrast'));
  await page.locator('#assistant-root.pf-v6-theme-high-contrast').waitFor({ state: 'attached' });
  const activity = page.locator('.assistant-activity');
  const live = page.locator('.pf-chatbot__messagebox-announcement[aria-live="polite"]');
  const item = { type: 'mcp_call', name: 'list_workbenches', id: 'a', arguments: 'private' };
  await send('show progress');
  await activity.getByText(/Agent working/).waitFor();
  await emit({ type: 'response.output_item.added', item },
    { type: 'response.mcp_call.in_progress', item_id: 'a' },
    { type: 'response.output_item.added', item: { ...item, id: 'b', name: 'list_pipelines' } });
  await activity.getByText('List pipelines · Running').waitFor();
  assert.equal(await live.textContent(), 'List pipelines · Running');
  await emit({ type: 'response.mcp_call.completed', item_id: 'a' },
    { type: 'response.output_item.done', item: { ...item, status: 'completed', output: 'private' } },
    { type: 'response.mcp_call.failed', item_id: 'b' }, delta('partial'));
  await activity.getByText('List pipelines · Failed').waitFor();
  assert.equal(await activity.getByText('List workbenches · Completed').count(), 1);
  assert.doesNotMatch(await activity.innerText(), /private|Agent working/);
  assert.equal(await page.locator('.pf-chatbot__message--bot[aria-live="polite"]').count(), 0);
  await finish({ type: 'response.failed', error: { message: 'Authorization: Bearer private' } });
  assert.doesNotMatch(await alert.innerText(), /private/);
  await send('stop');
  await emit({ type: 'response.output_item.added', item });
  await activity.last().getByText(/Running/).waitFor();
  await button('Stop').click();
  await activity.last().getByText(/Status unknown/).waitFor();
  await button('New conversation').click();
  assert.equal(await activity.count(), 0);
});

test('HTTP errors show actionable details without exposing request data', async t => {
  const { page, alert } = await chat(t);
  await page.evaluate(() => {
    const original = window.fetch;
    window.fetch = async (url, options) => url === '/api/status' ? original(url, options) :
      Response.json({ detail: { response: 'Model unavailable', input: 'private' } }, { status: 404 });
  });
  await page.locator('textarea').fill('hello');
  await page.locator('textarea').press('Enter');
  await alert.waitFor();
  assert.match(await alert.innerText(), /404.*Model unavailable.*endpoint/);
  assert.doesNotMatch(await alert.innerText(), /private/);
});

test('native MCP final items preserve completed status and omit arguments and results', async t => {
  const { page, send, finish, alert } = await chat(t);
  const item = { type: 'mcp_call', id: 'example', name: 'list_workbenches', arguments: 'private' };
  const final = { ...item, output: 'private result' };
  await send('inspect');
  await finish({ type: 'response.output_item.added', item },
    { type: 'response.mcp_call.completed', item_id: item.id },
    { type: 'response.output_item.done', item: final },
    completed('one', { output_text: 'Done', output: [final] }));
  assert.equal(await page.locator('.assistant-activity').innerText(), 'List workbenches · Completed');
  await send('again');
  await finish(completed('two', { output: [{ ...item, error: 'MCP unavailable' }] }));
  assert.match(await alert.innerText(), /MCP unavailable/);
  assert.equal(await page.locator('.assistant-activity').last().innerText(), 'List workbenches · Failed');
  assert.equal((await send('follow up')).previous_response_id, 'one');
  await finish(completed('three', { output_text: 'Done' }));
});
