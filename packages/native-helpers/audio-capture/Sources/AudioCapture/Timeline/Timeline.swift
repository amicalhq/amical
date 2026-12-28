import Foundation

// Shared sample-index tracking and raw-to-session timeline mapping helpers.

struct TimedAudioChunk {
    let startSampleIndex: Int64
    let rawStartSampleIndex: Int64
    let samples: [Float]
}

/// From this session position on, the raw position is this much later.
private struct TimelineOffset {
    let sessionStartSampleIndex: Int64
    let sampleCount: Int64
}

struct TimelineRegistration {
    let sessionStartSampleIndex: Int64
    let rawGapSampleCount: Int64
    let preservedGapSampleCount: Int64
}

final class CollapsedSourceTimelineMapper {
    private let lock = NSLock()
    private let minimumGapToPreserve: Int64
    private var nextCollapsedStartSampleIndex: Int64?
    private var previousRawEndSampleIndex: Int64?
    // One entry per change, not per chunk: a recording has over a million chunks.
    private var offsets: [TimelineOffset] = []

    init(minimumGapToPreserve: Int64 = 1) {
        self.minimumGapToPreserve = max(0, minimumGapToPreserve)
    }

    func registerChunk(rawStartSampleIndex: Int64, sampleCount: Int) -> TimelineRegistration {
        lock.lock()
        defer { lock.unlock() }

        let rawGapSampleCount = max(
            Int64(0),
            rawStartSampleIndex - (previousRawEndSampleIndex ?? rawStartSampleIndex)
        )
        let preservedGapSampleCount =
            rawGapSampleCount > minimumGapToPreserve ? rawGapSampleCount : 0
        let sessionStartSampleIndex = if let nextCollapsedStartSampleIndex {
            nextCollapsedStartSampleIndex + preservedGapSampleCount
        } else {
            rawStartSampleIndex
        }
        nextCollapsedStartSampleIndex = sessionStartSampleIndex + Int64(sampleCount)
        previousRawEndSampleIndex = rawStartSampleIndex + Int64(sampleCount)
        let offset = rawStartSampleIndex - sessionStartSampleIndex
        if offset != offsets.last?.sampleCount {
            offsets.append(
                TimelineOffset(
                    sessionStartSampleIndex: sessionStartSampleIndex,
                    sampleCount: offset
                )
            )
        }
        return TimelineRegistration(
            sessionStartSampleIndex: sessionStartSampleIndex,
            rawGapSampleCount: rawGapSampleCount,
            preservedGapSampleCount: preservedGapSampleCount
        )
    }

    func rawStartSampleIndex(forSessionStartSampleIndex sessionStartSampleIndex: Int64) -> Int64 {
        lock.lock()
        defer { lock.unlock() }

        // From the end: the output is always close behind the input.
        let offset = offsets.last { $0.sessionStartSampleIndex <= sessionStartSampleIndex }
        return sessionStartSampleIndex + (offset?.sampleCount ?? 0)
    }

    func reset() {
        lock.lock()
        defer { lock.unlock() }

        nextCollapsedStartSampleIndex = nil
        previousRawEndSampleIndex = nil
        offsets.removeAll()
    }
}

func timestampMs(
    forSampleIndex sampleIndex: Int64,
    sampleRate: Int = FixedFrameAecProcessor.sampleRate
) -> UInt64 {
    guard sampleIndex > 0, sampleRate > 0 else { return 0 }
    return UInt64((Double(sampleIndex) / Double(sampleRate)) * 1000.0)
}

final class SharedAudioSampleClock {
    private let sampleRate: Double
    private let lock = NSLock()
    private var timebase = mach_timebase_info_data_t()
    private var anchorHostTime: UInt64?

    init(
        sampleRate: Double = Double(FixedFrameAecProcessor.sampleRate),
        anchorHostTime: UInt64? = nil
    ) {
        self.sampleRate = sampleRate
        self.anchorHostTime = anchorHostTime
        mach_timebase_info(&timebase)
    }

    func sampleIndex(forHostTime hostTime: UInt64) -> Int64 {
        lock.lock()
        defer { lock.unlock() }

        if anchorHostTime == nil {
            anchorHostTime = hostTime
            return 0
        }

        let anchorHostTime = anchorHostTime ?? hostTime
        guard hostTime > anchorHostTime else { return 0 }
        let elapsedTicks = hostTime - anchorHostTime
        let elapsedNanoseconds =
            (Double(elapsedTicks) * Double(timebase.numer)) / Double(timebase.denom)
        return Int64((elapsedNanoseconds * sampleRate) / 1_000_000_000.0)
    }
}

final class SourceSamplePositionTracker {
    // The time of a chunk varies a little, and no two devices have exactly the same speed. Up to this
    // difference the audio is joined; after it, a gap is kept or audio is dropped. Small steps, so
    // that the echo stays removed.
    private static let maximumDifference = Int64(FixedFrameAecProcessor.sampleRate * 5 / 1000)

    private let clock: SharedAudioSampleClock
    private let lock = NSLock()
    private var nextSampleIndex: Int64 = 0

    init(clock: SharedAudioSampleClock) {
        self.clock = clock
    }

    /// Gives the samples that are new, and where they start.
    func place(_ samples: [Float], hostTime: UInt64?) -> (startSampleIndex: Int64, samples: [Float]) {
        lock.lock()
        defer { lock.unlock() }

        let difference = hostTime.map { clock.sampleIndex(forHostTime: $0) - nextSampleIndex } ?? 0
        let startSampleIndex = nextSampleIndex + (difference > Self.maximumDifference ? difference : 0)
        let droppedCount = difference < -Self.maximumDifference ? min(Int(-difference), samples.count) : 0
        nextSampleIndex = startSampleIndex + Int64(samples.count - droppedCount)
        return (startSampleIndex, droppedCount == 0 ? samples : Array(samples.dropFirst(droppedCount)))
    }
}
