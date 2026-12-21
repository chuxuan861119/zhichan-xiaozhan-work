import type { CadCheckpoint } from "./cadcraft-client";

export type CadWireCheckpoint = Omit<CadCheckpoint, "source"> & { source?: Uint8Array };

/** Each worker connection remembers one immutable DXF in each direction. The
 * public checkpoint still owns bytes, so a replacement worker can always replay it. */
export class CadCheckpointTransport {
  private sent: { id: string; source: WeakRef<Uint8Array> } | undefined;
  private received: { id: string; source: Uint8Array } | undefined;

  encode(checkpoint: CadCheckpoint): CadWireCheckpoint {
    const { source, sourceId, edits } = checkpoint;
    if (!sourceId) return checkpoint;
    if (this.sent?.id === sourceId && this.sent.source.deref() === source)
      return { sourceId, edits };
    this.sent = { id: sourceId, source: new WeakRef(source) };
    return checkpoint;
  }

  decode(checkpoint: CadWireCheckpoint): CadCheckpoint {
    const { source, sourceId } = checkpoint;
    if (source !== undefined) {
      if (sourceId) this.received = { id: sourceId, source };
      return { ...checkpoint, source };
    }
    if (!sourceId || this.received?.id !== sourceId)
      throw new Error("CAD 快照源文件未加载，请重新打开图纸后重试。");
    return { ...checkpoint, source: this.received.source };
  }

  forgetSent() {
    this.sent = undefined;
  }
}
