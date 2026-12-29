import assert from 'node:assert/strict';
import { test, before, after } from 'node:test';
import { chromium } from 'playwright';

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => browser?.close());

const delta = (delta) => ({ type: 'response.output_text.delta', delta });
const completed = (id, fields = {}) => ({ type: 'response.completed', response: { id, ...fields } });

async function chat(t) {
  const page = await browser.newPage();
  t.after(() => page.close());
  page.setDefaultTimeout(4000);
  await page.route('**/*', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><div id="assistant-root"></div><script src="/__assistant/assets/widget.js"></script>',
    });
    return route.fulfill({ path: 'assets/' + path.split('/').pop() });
  });
  await page.addInitScript(() => {
    window.requests = [];
    window.fetch = async (_, { body, signal }) => {
      requests.push(JSON.parse(body));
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
  assert.deepEqual(await page.evaluate(() => requests.map(r => r.input)), ['first', 'second', 'third', 'third']);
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
