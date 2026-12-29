import { describe, expect, it } from "vite-plus/test";
import {
  createPacketReader,
  isTimelineAnchor,
} from "../../../src/services/note-recording/packet-protocol";

function packet(
  samples: number[],
  header: Partial<{
    version: number;
    source: number;
    format: number;
    channels: number;
    sampleRate: number;
    sampleStartIndex: number;
  }> = {},
): Buffer {
  const payload = Buffer.from(new Float32Array(samples).buffer);
  const buffer = Buffer.alloc(32);
  buffer.writeUInt8(header.version ?? 1, 0);
  buffer.writeUInt8(header.source ?? 1, 1);
  buffer.writeUInt8(header.format ?? 1, 2);
  buffer.writeUInt8(header.channels ?? 1, 3);
  buffer.writeUInt32LE(header.sampleRate ?? 48000, 4);
  buffer.writeUInt32LE(payload.length, 24);
  buffer.writeUInt32LE(header.sampleStartIndex ?? 480, 28);
  return Buffer.concat([buffer, payload]);
}

describe("audio packet reader", () => {
  it("decodes a packet", () => {
    const [frame, ...rest] = createPacketReader().push(
      packet([0.5, -0.25], { source: 3, sampleStartIndex: 4_000_000_000 }),
    );
    expect(rest).toEqual([]);
    expect(frame).toEqual({
      source: "mic_processed",
      samples: new Float32Array([0.5, -0.25]),
      sampleStartIndex: 4_000_000_000,
    });
  });

  it("decodes packets that are cut anywhere", () => {
    const bytes = Buffer.concat([
      packet([1, 2, 3], { source: 1 }),
      packet([], { source: 2 }),
      packet([4], { source: 2 }),
    ]);
    for (const size of [1, 5, 31, 33, bytes.length]) {
      const reader = createPacketReader();
      const frames = [];
      for (let offset = 0; offset < bytes.length; offset += size) {
        frames.push(...reader.push(bytes.subarray(offset, offset + size)));
      }
      expect(frames.map(({ source, samples }) => [source, ...samples])).toEqual(
        [["mic_raw", 1, 2, 3], ["system"], ["system", 4]],
      );
    }
  });

  it.each([
    ["version", { version: 2 }],
    ["format", { format: 2 }],
    ["channels", { channels: 2 }],
    ["sample rate", { sampleRate: 44100 }],
    ["source", { source: 9 }],
  ])("throws on another %s", (_name, header) => {
    expect(() => createPacketReader().push(packet([1], header))).toThrow();
  });
});

describe("helper log lines", () => {
  it("finds the timeline anchor", () => {
    expect(
      isTimelineAnchor(
        '{"level":"info","message":"Capture timeline anchored","schemaVersion":1}',
      ),
    ).toBe(true);
    expect(isTimelineAnchor("Capture timeline anchored")).toBe(false);
    expect(
      isTimelineAnchor('{"message":"not: Capture timeline anchored"}'),
    ).toBe(false);
  });
});
