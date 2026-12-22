import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { toAssetRef } from '../server/projects/asset-paths.ts';
import { ProjectStore } from '../server/projects/store.ts';
import { VideoPendingError } from '../server/providers/errors.ts';
import { WorkflowExecutor, type ProviderGatewayLike } from '../server/workflows/executor.ts';
import { unchangedRejectedImage } from '../shared/rejected-image.ts';
import { makeValidPng, VALID_MP4_BUFFER } from './fixtures/media.ts';

async function pendingShot(t: TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pending-frame-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ProjectStore(root);
  const { project, canvas } = await store.createProject({ name: 'Shot' });
  const ids = [project.id, canvas.id] as const;
  const frame = async (r: number) => toAssetRef(await store.saveAssetBuffer(project.id, {
    filename: 'frame.png', kind: 'image', role: 'first_frame', buffer: makeValidPng(r),
  }));
  const first = await frame(1), second = await frame(2);
  await store.addNode(...ids, { id: 'shot', type: 'video',
    data: { mode: 'image-to-video', prompt: 'Pan', inputAssets: [first] } });
  let requests = 0;
  const unexpected = async () => { throw new Error('Unexpected generation'); };
  const providers: ProviderGatewayLike = {
    generateImage: unexpected, generateAudio: unexpected, generateText: unexpected,
    async generateVideo(input) {
      if (++requests === 1) {
        await input.onReceipt!({ taskId: 'task', accountHash: 'mock', status: 'pending', modelId: 'mock' });
        throw new VideoPendingError('task', true);
      }
      return { model: 'mock', outputs: [{ buffer: VALID_MP4_BUFFER, mimeType: 'video/mp4' }] };
    },
    recoverVideo: async () => undefined,
  };
  let executor = new WorkflowExecutor(store, providers);
  const single = () => executor.runNode(...ids, 'shot');
  const workflow = () => executor.runWorkflow(...ids, { all: true });
  await assert.rejects(single, VideoPendingError);
  const order = (await store.getProject(project.id)).videoOrders![0];
  assert.ok(order.imageInputs?.digest);
  const read = async () => (await store.getCanvas(...ids)).nodes[0];
  const change = () => store.updateNode(...ids, 'shot', { data: { inputAssets: [second] } });
  const reject = (during?: () => Promise<unknown>) => {
    providers.recoverVideo = async (_order, update) => {
      await during?.();
      await update('failed', 0, undefined, 'input_image_rejected');
      return undefined;
    };
  };
  return { store, ids, first, read, change, reject, order, single, workflow, requests: () => requests,
    restart: () => { executor = new WorkflowExecutor(store, providers); },
    recover: () => executor.recoverVideoOrder(project.id, order.id) };
}

for (const route of ['single', 'workflow'] as const) {
  test(route + ' recheck stores the original rejection and only submits again after a frame change', async t => {
    const shot = await pendingShot(t);
    // A preceding workflow can leave a waiting child as the current node owner.
    if (route === 'single') await assert.rejects(shot.workflow, VideoPendingError);
    shot.reject();
    await assert.rejects(shot[route], { code: 'input_image_rejected' });
    const node = await shot.read();
    assert.deepEqual(node.data.rejectedImage, shot.order.imageInputs);
    assert.equal(node.data.errorCode, 'input_image_rejected');
    assert.ok(unchangedRejectedImage(await shot.store.getCanvas(...shot.ids), node));
    await assert.rejects(shot.single, { code: 'input_image_rejected' });
    assert.equal(shot.requests(), 1);
    await shot.change();
    assert.equal((await shot.single()).job.status, 'completed');
    assert.equal(shot.requests(), 2);
  });
}

for (const route of ['single', 'workflow', 'recover'] as const) for (const change of ['frame', 'file', 'node', 'job'] as const) {
  test(route + ' rejection cannot follow a changed ' + change + ' during lookup', async t => {
    const shot = await pendingShot(t);
    shot.reject(async () => {
      if (change === 'frame') return shot.change();
      if (change === 'file') return writeFile(await shot.store.resolveAssetAbsolutePath(shot.ids[0], shot.first.relativePath), makeValidPng(3));
      if (change === 'job') return shot.store.updateNode(...shot.ids, 'shot', { data: { lastJobId: 'new', status: 'running' } });
      const node = await shot.read();
      return shot.store.updateCanvas(...shot.ids, { nodes: [{ ...node, data: {
        label: 'Replacement', nodeType: 'video', status: 'idle', mode: 'image-to-video', inputAssets: [shot.first],
      } }] });
    });
    if (route === 'recover') await shot.recover();
    else await assert.rejects(shot[route], { code: 'input_image_rejected' });
    const node = await shot.read();
    assert.equal(node.data.rejectedImage, undefined);
    assert.equal(node.data.errorCode, undefined);
    if (change === 'job') assert.equal(node.data.status, 'running');
    assert.equal(shot.requests(), 1);
  });
}

test('manual lookup after a restart updates the waiting workflow child without submitting', async t => {
  const shot = await pendingShot(t);
  await assert.rejects(shot.workflow, VideoPendingError);
  shot.restart();
  shot.reject();
  await shot.recover();
  assert.deepEqual((await shot.read()).data.rejectedImage, shot.order.imageInputs);
  assert.equal(shot.requests(), 1);
});
