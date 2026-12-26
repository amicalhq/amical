import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { app } from "electron";
import { z } from "zod";
import { logger } from "../../main/logger";
import type { RecordingMode } from "../meeting-notes/recording-mode";
import { PCM_ALIGNMENT_MS, PCM_BYTES_PER_MS, type NoteTrack } from "./types";

/** The folder of all recordings, in the user data folder of the app. */
export const noteRecordingsDir = (): string =>
  path.join(app.getPath("userData"), "note-recordings");
const METADATA_FILE = "recording.json";
const ALIGNMENT_BYTES = PCM_ALIGNMENT_MS * PCM_BYTES_PER_MS;

const MetadataSchema = z.object({
  version: z.literal(1),
  /** Only this user's sign-in uploads the recording; null = never uploaded. */
  userId: z.string().nullable(),
  /** "local" or "cloud". Absent in older files, which are all "cloud". */
  processing: z.string().optional(),
  /** The account that owns the recording. Absent in older files = userId. */
  ownerAccountId: z.string().nullable().optional(),
  spec: z.object({
    recordingId: z.string(),
    noteId: z.string(),
    startedAtUnixMs: z.number(),
    tracks: z.array(z.enum(["mic", "system"])),
    /** Language codes; not set = automatic. */
    languages: z.array(z.string()).optional(),
    vocabulary: z.array(z.string()),
  }),
  /** PCM bytes per track when capture ended; null while it runs. */
  captureEndBytes: z.number().nullable(),
  /** What the server chose at the first StreamOpen. */
  negotiated: z
    .object({ packetDurationMs: z.number(), windowPackets: z.number() })
    .nullable(),
  /** All windows and the end are on the server; only the status is polled. */
  uploaded: z.boolean(),
  /**
   * The pauses of the capture: atMs = where on the recording timeline,
   * pausedMs = how long. Absent = none, also in files that are older.
   */
  pauses: z
    .array(z.object({ atMs: z.number(), pausedMs: z.number() }))
    .optional(),
});

type RecordingMetadata = z.infer<typeof MetadataSchema>;
export type NoteSpec = RecordingMetadata["spec"];
export type PauseMark = NonNullable<RecordingMetadata["pauses"]>[number];

const readAt = promisify(fs.read);

/**
 * One recording on disk: a folder with a PCM file per track and a metadata
 * file. Audio is sent only from these files, so any of it can be sent again.
 */
export class RecordingFiles {
  private readonly tracks: Map<NoteTrack, { fd: number; bytes: number }>;

  private constructor(
    readonly dir: string,
    private metadata: RecordingMetadata,
  ) {
    this.tracks = new Map(
      metadata.spec.tracks.map((track) => {
        const fd = fs.openSync(path.join(dir, `${track}.pcm`), "a+");
        return [track, { fd, bytes: fs.fstatSync(fd).size }];
      }),
    );
  }

  static create(
    root: string,
    mode: RecordingMode,
    spec: NoteSpec,
  ): RecordingFiles {
    const dir = path.join(root, spec.recordingId);
    fs.mkdirSync(dir, { recursive: true });
    const metadata: RecordingMetadata = {
      version: 1,
      userId: mode.uploadUserId,
      processing: mode.processing,
      ownerAccountId: mode.ownerAccountId,
      spec,
      captureEndBytes: null,
      negotiated: null,
      uploaded: false,
    };
    writeMetadata(dir, metadata);
    return new RecordingFiles(dir, metadata);
  }

  /** One recording whose capture has ended. Throws when it is not there. */
  static open(root: string, recordingId: string): RecordingFiles {
    const dir = path.join(root, recordingId);
    const files = new RecordingFiles(dir, readMetadata(dir));
    // Not saved, for example after a crash or on a full disk.
    if (files.captureEndBytes === null) {
      const captureEndBytes = files.padTracks();
      files.metadata = { ...files.metadata, captureEndBytes };
    }
    return files;
  }

  /** The pauses of a recording; none when its folder is not there. */
  static readPauses(root: string, recordingId: string): PauseMark[] {
    try {
      return readMetadata(path.join(root, recordingId)).pauses ?? [];
    } catch {
      return [];
    }
  }

  /** Every recording that an earlier run left; ends capture where needed. */
  static loadAll(root: string): RecordingFiles[] {
    if (!fs.existsSync(root)) return [];
    return fs.readdirSync(root).flatMap((name) => {
      const dir = path.join(root, name);
      try {
        return [RecordingFiles.open(root, name)];
      } catch (error) {
        // The folder stays: only the server's answer deletes audio.
        logger.noteRecording.error("Cannot load note recording", {
          dir,
          error,
        });
        return [];
      }
    });
  }

  static exists(root: string, recordingId: string): boolean {
    return fs.existsSync(path.join(root, recordingId));
  }

  /** Deletes the folder of a recording that is not open. */
  static remove(root: string, recordingId: string): void {
    fs.rmSync(path.join(root, recordingId), { recursive: true, force: true });
  }

  get recordingId(): string {
    return this.metadata.spec.recordingId;
  }

  get userId(): string | null {
    return this.metadata.userId;
  }

  get processing(): string {
    return this.metadata.processing ?? "cloud";
  }

  get ownerAccountId(): string | null {
    const { ownerAccountId, userId } = this.metadata;
    return ownerAccountId === undefined ? userId : ownerAccountId;
  }

  get spec(): NoteSpec {
    return this.metadata.spec;
  }

  get captureEndBytes(): number | null {
    return this.metadata.captureEndBytes;
  }

  get negotiated(): RecordingMetadata["negotiated"] {
    return this.metadata.negotiated;
  }

  get uploaded(): boolean {
    return this.metadata.uploaded;
  }

  get pauses(): PauseMark[] {
    return this.metadata.pauses ?? [];
  }

  capturedBytes(track: NoteTrack): number {
    return this.tracks.get(track)!.bytes;
  }

  append(track: NoteTrack, pcm: Uint8Array): void {
    const file = this.tracks.get(track)!;
    fs.appendFileSync(file.fd, pcm);
    file.bytes += pcm.length;
  }

  async read(track: NoteTrack, offset: number, length: number) {
    const { fd } = this.tracks.get(track)!;
    const { bytesRead, buffer } = await readAt(
      fd,
      Buffer.alloc(length),
      0,
      length,
      offset,
    );
    if (bytesRead !== length) {
      throw new Error(`Short read of ${track}.pcm at ${offset}`);
    }
    return buffer;
  }

  /**
   * Ends capture: silence up to the same length on all tracks, a whole number
   * of packets. After a crash the files can have any length.
   */
  endCapture(): void {
    this.update({ captureEndBytes: this.padTracks() });
  }

  /** Gives the length of the tracks. */
  private padTracks(): number {
    const longest = Math.max(
      ...[...this.tracks.values()].map(({ bytes }) => bytes),
    );
    const end = Math.ceil(longest / ALIGNMENT_BYTES) * ALIGNMENT_BYTES;
    for (const [track, file] of this.tracks) {
      // By path: Windows does not let a file that is open to append change its
      // length.
      if (file.bytes < end) {
        fs.truncateSync(path.join(this.dir, `${track}.pcm`), end);
      }
      file.bytes = end;
    }
    return end;
  }

  saveNegotiated(negotiated: RecordingMetadata["negotiated"]): void {
    this.update({ negotiated });
  }

  markUploaded(): void {
    this.update({ uploaded: true });
  }

  addPause(pause: PauseMark): void {
    this.update({ pauses: [...this.pauses, pause] });
  }

  close(): void {
    for (const { fd } of this.tracks.values()) fs.closeSync(fd);
  }

  async delete(): Promise<void> {
    this.close();
    await removeDir(this.dir);
  }

  private update(change: Partial<RecordingMetadata>): void {
    this.metadata = { ...this.metadata, ...change };
    writeMetadata(this.dir, this.metadata);
  }
}

const removeDir = (dir: string) =>
  fs.promises.rm(dir, { recursive: true, force: true });

function readMetadata(dir: string): RecordingMetadata {
  return MetadataSchema.parse(
    JSON.parse(fs.readFileSync(path.join(dir, METADATA_FILE), "utf8")),
  );
}

function writeMetadata(dir: string, metadata: RecordingMetadata): void {
  const file = path.join(dir, METADATA_FILE);
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(metadata, null, 2));
  fs.renameSync(`${file}.tmp`, file);
}
