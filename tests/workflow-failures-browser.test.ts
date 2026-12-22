import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { OpenDesignMediaError } from '../server/providers/opendesign.ts';
import { VALID_PNG_BUFFER } from './fixtures/media.ts';
import { createServer } from '../server/index.ts';
import { browserTestConfig } from './helpers/browser.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';

for (const locale of ['zh-CN', 'en-US'] as const) test('workflow failures ' + locale, async t => {
  const { executablePath, screenshots } = browserTestConfig;
  if (!executablePath || !existsSync('web/dist/index.html')) return t.skip('Requires build and Chrome');
  const home = await mkdtemp(path.join(os.tmpdir(), 'workflow-guide-'));
  const fixture = manageOpenDesignFixture(t, home);
  fixture.setEnvironment({ HOME: home, PATH: browserTestConfig.path, OPENTV_TELEMETRY: '0' });
  const studio = await createServer({
    projectsDir: path.join(home, 'projects'), configPath: path.join(home, 'config.json'),
    templatesPath: path.join(home, 'templates.json'), enableWatcher: false, tracking: { spmA: null },
  });
  fixture.trackStudio(studio);
  await studio.providers.updateUserSettings({ locale });
  const { store } = studio;
  const { project, canvas } = await store.createProject({ name: 'Night train' });
  const ids = [project.id, canvas.id] as const;
  for (const [i, label] of ['Platform', 'Departure', 'Window'].entries()) {
    await store.addNode(...ids, { id: 'image-' + i, type: 'image', position: { x: 50 + i * 430, y: 250 },
      data: { label, prompt: label, batchCount: 2, mode: 'text-to-image' } });
  }
  await store.updateCanvas(...ids, { edges: [{ id: 'next', source: 'image-0', target: 'image-2' }] });
  await store.addNode(...ids, { id: 'clip', type: 'video', position: { x: 50, y: 690 },
    data: { label: 'Final shot', prompt: 'Train departs', mode: 'text-to-video' } });
  await store.addProjectCost(project.id, 0, {
    id: 'order', taskId: 'task', accountHash: 'fixture', canvasId: canvas.id, nodeId: 'clip',
    status: 'pending', waitTimedOut: 'needs_reconciliation',
    take: { id: 'take', createdAt: new Date().toISOString(), prompt: 'Train departs' },
  });
  let calls = 0, checks = 0;
  const unexpected = async () => { calls++; throw new Error('Unexpected generation'); };
  studio.executor['providers'] = {
    generateVideo: unexpected, generateAudio: unexpected, generateText: unexpected,
    generateImage: async () => {
      if (++calls === 1) return { outputs: [{ buffer: VALID_PNG_BUFFER, mimeType: 'image/png' }], model: 'mock' };
      if (calls === 2) throw new Error('Network timeout');
      throw new OpenDesignMediaError('image', 403, 'input_image_rejected');
    },
    recoverVideo: async () => { checks++; return undefined; },
  };
  const { job } = await studio.executor.runWorkflow(...ids, { all: true, concurrency: 1, stopOnError: false });
  assert.equal(job.status, 'error');
  assert.deepEqual(job.nodeFailures?.map(f => f.reason), ['network', 'policy', 'order', 'skipped']);
  assert.equal(calls, 3);
  const { url } = await studio.listen(0, '127.0.0.1');
  const browser = await fixture.launchBrowser({ executablePath, args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto(url + '/projects/' + project.id + '/canvas/' + canvas.id);
  await page.waitForSelector('.react-flow__node[data-id="image-0"] .otv-node-error-strip');
  await page.evaluate(() => document.fonts.ready);
  await page.waitForSelector('.otv-failure-list');
  assert.equal(await page.$$eval('.otv-failure-list button', buttons => buttons.length), 5);
  assert.equal(await page.$$eval('.otv-node-error-strip .otv-batch-warning', nodes => nodes.length), 1);
  const warning = await page.$eval('.otv-batch-warning', el => el.textContent);
  assert.match(warning!, /2/);
  assert.equal(await page.$eval('.otv-failure-list .otv-batch-warning', el => el.textContent), warning);
  if (screenshots) await page.screenshot({ path: path.join(screenshots, 'after-' + locale + '.png') });
  await page.click('.otv-failure-list button');
  await page.waitForSelector('.react-flow__node.selected[data-id="image-0"]');
  const response = page.waitForResponse(res => res.url().endsWith('/video-orders/order/recover'));
  await page.click('.otv-failure-list button:last-child');
  assert.ok((await response).ok());
  assert.equal(checks, 2);
  assert.equal(calls, 3);
  await page.setViewport({ width: 640, height: 800 });
  assert.ok(await page.$eval('.otv-failure-list', el => el.scrollWidth <= el.clientWidth));
});
