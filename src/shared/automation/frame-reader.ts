import { Buffer } from "node:buffer";
import { MAX_AUTOMATION_FRAME } from "./protocol.js";

const HEADER_BYTES = 4;
const BLOCK_BYTES = 64 * 1024;

/** Reads one big-endian length-prefixed frame. Undefined means more data is needed. */
export class AutomationFrameReader {
  #header = Buffer.allocUnsafe(HEADER_BYTES);
  #headerBytes = 0;
  #totalBytes = 0;
  #bodyLength = 0;
  #bodyBytes = 0;
  #blocks: Buffer[] = [];
  #blockUsed = 0;
  #done = false;

  push(chunk: Buffer): Buffer | "invalid" | undefined {
    if (this.#done) return undefined;
    this.#totalBytes += chunk.length;
    if (this.#totalBytes > MAX_AUTOMATION_FRAME + HEADER_BYTES) return this.#invalid();

    let offset = 0;
    if (this.#headerBytes < HEADER_BYTES) {
      offset = Math.min(HEADER_BYTES - this.#headerBytes, chunk.length);
      chunk.copy(this.#header, this.#headerBytes, 0, offset);
      this.#headerBytes += offset;
      if (this.#headerBytes < HEADER_BYTES) return undefined;
      this.#bodyLength = this.#header.readUInt32BE(0);
      if (this.#bodyLength === 0 || this.#bodyLength > MAX_AUTOMATION_FRAME) return this.#invalid();
    }

    const end = Math.min(chunk.length, offset + this.#bodyLength - this.#bodyBytes);
    if (this.#bodyBytes === 0 && end - offset === this.#bodyLength) {
      this.#done = true;
      return chunk.subarray(offset, end);
    }
    // Allocate as data arrives. Neither an advertised length nor a large number of
    // tiny chunks should reserve a full body or keep every little buffer alive.
    while (offset < end) {
      let block = this.#blocks.at(-1);
      if (!block || this.#blockUsed === block.length) {
        block = Buffer.allocUnsafe(Math.min(BLOCK_BYTES, this.#bodyLength - this.#bodyBytes));
        this.#blocks.push(block);
        this.#blockUsed = 0;
      }
      const count = Math.min(end - offset, block.length - this.#blockUsed);
      chunk.copy(block, this.#blockUsed, offset, offset + count);
      this.#blockUsed += count;
      this.#bodyBytes += count;
      offset += count;
    }

    if (this.#bodyBytes < this.#bodyLength) return undefined;
    this.#done = true;
    const blocks = this.#blocks;
    this.#blocks = [];
    return blocks.length === 1 ? blocks[0] : Buffer.concat(blocks, this.#bodyLength);
  }

  #invalid(): "invalid" {
    this.#done = true;
    this.#blocks = [];
    return "invalid";
  }
}
