import { inputImageCode, inputImageMessage } from '../../shared/content-policy.ts';
import { imageInputSnapshot } from '../../shared/rejected-image.ts';
import type { CanvasDocument, CanvasNode, NodeStatus, ProjectMetadata, VideoOrder } from '../../shared/types.ts';
import { outstandingVideoOrder } from '../../shared/video-order-inputs.ts';
import { singleProjectInputs, type ProjectAccess } from '../projects/source-access.ts';
import { CanvasRevisionConflictError, type ProjectStore } from '../projects/store.ts';
import { ExecutionRevision } from './execution-guard.ts';
import { settledIdleStatus } from './node-status.ts';
import { captureRunInputs } from './run-review.ts';

// Pin the child that is checking this receipt before polling. A previous
// workflow may have left its own child waiting on the original task.
export async function recoveryOwner(store: ProjectStore, project: ProjectMetadata, order: VideoOrder, checkingJobId?: string) {
  if (checkingJobId) return checkingJobId;
  const original = order.jobId ?? order.id;
  if (!order.imageInputs || outstandingVideoOrder(project, order.canvasId, order.nodeId)?.id !== order.id) return original;
  const canvas = await store.getCanvas(project.id, order.canvasId);
  const node = canvas.nodes.find(n => n.id === order.nodeId && n.type === 'video');
  return node?.data.status === 'waiting' ? node.data.lastJobId ?? original : original;
}

type WriteStatus = (projectId: string, canvasId: string, nodeId: string, status: NodeStatus,
  extra: Partial<CanvasNode['data']>, owner: string, revision: ExecutionRevision) => Promise<CanvasDocument>;

export async function restoreOrderFailure(store: ProjectStore, projectId: string, order: VideoOrder,
  message: string, revision: ExecutionRevision, write: WriteStatus,
  owner: string, canAccessProject?: ProjectAccess): Promise<{
    status: VideoOrder['status']; canvas: CanvasDocument; code?: typeof inputImageCode; detached?: boolean;
  }> {
  const { canvasId, nodeId, imageInputs } = order;
  const original = order.jobId ?? order.id;
  if (message !== inputImageCode) {
    return { status: order.status, canvas: await write(projectId, canvasId, nodeId, 'error', { errorMessage: message }, original, revision) };
  }

  // A workflow owns the queued node under its child ID, not the receipt ID.
  // Pin the write to the inspected revision even for unguarded canvas runs.
  const result = { status: order.status, code: inputImageCode } as const;
  for (let attempt = 0; ; attempt++) {
    const canvas = await store.getCanvas(projectId, canvasId);
    const node = canvas.nodes.find(n => n.id === nodeId);
    if (order.supersededBy || node?.type !== 'video' || node.data.lastJobId !== owner) {
      return { ...result, canvas, detached: true };
    }
    const project = await store.getProject(projectId);
    let matches = imageInputSnapshot(canvas, node, project.entities)?.key === imageInputs?.key;
    if (matches && imageInputs?.digest) {
      const current = await captureRunInputs(store, project, canvas, node, canAccessProject ?? singleProjectInputs(projectId))
        .catch((error: unknown) => ({ error }));
      matches = 'imageDigest' in current && current.imageDigest === imageInputs.digest;
    }
    if (!matches && node.data.status !== 'queued' && node.data.status !== 'waiting') {
      return { ...result, canvas, detached: true };
    }
    try {
      const saved = await write(projectId, canvasId, nodeId, matches ? 'error' : settledIdleStatus(node),
        matches ? { errorCode: inputImageCode, rejectedImage: imageInputs, errorMessage: inputImageMessage } : { errorMessage: undefined },
        owner, revision.current === undefined ? new ExecutionRevision(canvas.revision) : revision);
      return { ...result, canvas: saved, detached: !matches };
    } catch (error) {
      // A sibling can finish during the file read. Recheck ownership and
      // inputs on the new canvas, without repeating the provider lookup.
      if (!(error instanceof CanvasRevisionConflictError) || revision.current !== undefined || attempt >= 15) throw error;
    }
  }
}
