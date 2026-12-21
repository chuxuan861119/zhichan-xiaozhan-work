import { randomUUID } from "node:crypto";
import {
  type EditorOperationPool,
  EditorResourceAdmissionError,
  editorOperationPool,
} from "./editor-operation-pool.js";

export class EditorWorkspaceConflictError extends Error {
  constructor() {
    super("此案件的图片编辑器仍在使用，请先关闭原编辑会话。");
  }
}
type Lease = {
  sessionId: string;
  frameId: string;
  leaseId: string;
  limitBytes: number;
  liveMemory?: true;
};
const minimumStartupBytes = 512 * 1024 ** 2;
export class EditorWorkspaceLeases {
  private readonly leases = new Map<
    string,
    { value: Lease; application: boolean; release(): void }
  >();
  constructor(
    private readonly pool: EditorOperationPool = editorOperationPool,
    private readonly policy?: { workspaceBytes: number; headroomBytes: number },
  ) {
    this.policy = policy && { ...policy };
    if (
      policy &&
      (!Number.isSafeInteger(policy.workspaceBytes) ||
        policy.workspaceBytes <= 0 ||
        !Number.isSafeInteger(policy.headroomBytes) ||
        policy.headroomBytes < 0)
    )
      throw new Error("Invalid workspace resource policy");
  }
  acquire(sessionId: string, frameId: string, application = false): Lease {
    const existing = this.leases.get(sessionId);
    if (existing) {
      if (existing.value.frameId !== frameId || existing.application !== application)
        throw new EditorWorkspaceConflictError();
      return this.refresh(sessionId, frameId, existing.value.leaseId);
    }
    if (!this.policy) {
      const limitBytes = this.pool.availableBytes;
      if (limitBytes < minimumStartupBytes) throw new EditorResourceAdmissionError();
      const value = {
        sessionId,
        frameId,
        leaseId: randomUUID(),
        limitBytes,
        liveMemory: true as const,
      };
      this.leases.set(sessionId, { value, application, release() {} });
      return { ...value };
    }
    // Leave space for a case save/read even when the workspace reservation is full.
    const releaseHeadroom = this.pool.reserve(this.policy.headroomBytes);
    let release: () => void;
    let limitBytes: number;
    try {
      limitBytes = Math.min(this.policy.workspaceBytes, this.pool.availableBytes);
      if (limitBytes < Math.min(this.policy.workspaceBytes, minimumStartupBytes))
        throw new EditorResourceAdmissionError();
      release = this.pool.reserve(limitBytes);
    } finally {
      releaseHeadroom();
    }
    const value = {
      sessionId,
      frameId,
      leaseId: randomUUID(),
      limitBytes,
    };
    this.leases.set(sessionId, { value, application, release });
    return { ...value };
  }
  refresh(sessionId: string, frameId: string, leaseId: string): Lease {
    const existing = this.leases.get(sessionId);
    if (existing?.value.frameId !== frameId || existing.value.leaseId !== leaseId)
      throw new EditorWorkspaceConflictError();
    const { value } = existing;
    return { ...value, limitBytes: value.liveMemory ? this.pool.availableBytes : value.limitBytes };
  }
  release(sessionId: string, leaseId: string): boolean {
    const existing = this.leases.get(sessionId);
    if (!existing || existing.value.leaseId !== leaseId) return false;
    existing.release();
    this.leases.delete(sessionId);
    return true;
  }
  releaseSession(sessionId: string): void {
    const existing = this.leases.get(sessionId);
    if (existing && !existing.application) this.release(sessionId, existing.value.leaseId);
  }
  dispose(): void {
    for (const [session, lease] of this.leases) this.release(session, lease.value.leaseId);
  }
}
