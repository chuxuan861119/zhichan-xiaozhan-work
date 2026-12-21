// @vitest-environment node
import { Buffer } from "node:buffer";
import { expect, test } from "vitest";
import { AutomationFrameReader } from "./frame-reader.js";
import { MAX_AUTOMATION_FRAME } from "./protocol.js";

function header(size: number) {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(size);
  return bytes;
}

test("reads a single frame when both the prefix and body arrive one byte at a time", () => {
  const reader = new AutomationFrameReader();
  const body = Buffer.from("包含中文的回复");
  const frame = Buffer.concat([header(body.length), body]);
  for (let i = 0; i < frame.length - 1; i++)
    expect(reader.push(frame.subarray(i, i + 1))).toBeUndefined();
  expect(reader.push(frame.subarray(-1))).toEqual(body);
  expect(reader.push(frame)).toBeUndefined();
});

test.each([0, MAX_AUTOMATION_FRAME + 1])("rejects an invalid length (%d) at the prefix", (size) => {
  const reader = new AutomationFrameReader();
  expect(reader.push(header(size))).toBe("invalid");
});

test("collects an exactly maximum-sized frame across uneven block boundaries", () => {
  const reader = new AutomationFrameReader();
  const chunk = Buffer.alloc(65533, 0x33);
  const expected = Buffer.alloc(MAX_AUTOMATION_FRAME, 0x33);
  expect(reader.push(header(expected.length))).toBeUndefined();
  let sent = 0;
  while (expected.length - sent > chunk.length) {
    expect(reader.push(chunk)).toBeUndefined();
    sent += chunk.length;
  }
  const frame = reader.push(chunk.subarray(0, expected.length - sent));
  expect(Buffer.isBuffer(frame) && frame.equals(expected)).toBe(true);
});
