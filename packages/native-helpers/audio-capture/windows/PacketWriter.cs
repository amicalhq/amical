using System.Buffers.Binary;
using System.Runtime.InteropServices;

namespace AudioCapture;

/// <summary>
/// Writes the packets for the app: a 32-byte little-endian header, then the
/// samples. The format is described in the packet-protocol.ts of the app.
/// </summary>
internal sealed class PacketWriter
{
    private const int HeaderSize = 32;
    private const byte Version = 1;
    private const byte Float32 = 1;

    private readonly Stream output = Console.OpenStandardOutput();
    private readonly uint[] sequenceNumbers = new uint[4];

    public void Write(CaptureSource source, float[] samples, long sampleStartIndex)
    {
        var payload = MemoryMarshal.AsBytes(samples.AsSpan());
        var packet = new byte[HeaderSize + payload.Length];
        packet[0] = Version;
        packet[1] = (byte)source;
        packet[2] = Float32;
        packet[3] = 1;
        WriteUInt32(4, Aec3Processor.SampleRate);
        WriteUInt32(8, sequenceNumbers[(int)source]++);
        WriteUInt32(12, samples.Length * 1000L / Aec3Processor.SampleRate);
        BinaryPrimitives.WriteInt64LittleEndian(
            packet.AsSpan(16),
            sampleStartIndex * 1000 / Aec3Processor.SampleRate
        );
        WriteUInt32(24, payload.Length);
        WriteUInt32(28, sampleStartIndex);
        payload.CopyTo(packet.AsSpan(HeaderSize));
        output.Write(packet);

        void WriteUInt32(int offset, long value) =>
            BinaryPrimitives.WriteUInt32LittleEndian(packet.AsSpan(offset), (uint)value);
    }
}
