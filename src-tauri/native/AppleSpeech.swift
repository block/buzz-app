// On-device speech to text with Apple's SpeechAnalyzer (macOS 26+), for
// `src/speech/apple.rs`. A session captures the default microphone with
// AVAudioEngine and streams it to a progressive SpeechTranscriber in this
// process, so audio never leaves the Mac. Every session reports through its C
// callback until exactly one terminal event, `ended` or `failed`; after it the
// callback is never called again, so its context can be freed then.
import AVFoundation
import Foundation
import Speech

public typealias BuzzAppleSpeechCallback =
  @convention(c) (UnsafeMutableRawPointer?, Int32, UnsafePointer<CChar>?) -> Void

/// Event kinds, as `apple.rs` reads them.
private enum Kind: Int32 {
  /// The microphone is open: speech from now on counts.
  case listening = 0
  /// Text for the segment in progress; it replaces earlier partial text.
  case partial = 1
  /// A segment's settled text.
  case final = 2
  /// Terminal: every word is in, or the session was cancelled.
  case ended = 3
  /// Terminal: the text names why (`unavailable`, `unsupported-locale`,
  /// `denied`, `service-error`).
  case failed = 4
  /// The answer to a status check: `ready` once the language's model is
  /// installed, `download-failed`, `unavailable` or `unsupported-locale`.
  case status = 5
}

private struct Sink: @unchecked Sendable {
  let context: UnsafeMutableRawPointer?
  let callback: BuzzAppleSpeechCallback
  func send(_ kind: Kind, _ text: String = "") {
    text.withCString { callback(context, kind.rawValue, $0) }
  }
}

/// Stop or cancel came before the microphone opened.
private struct StoppedBeforeListening: Error {}

private enum Failure: Error {
  case unavailable, unsupportedLocale, denied

  var reason: String {
    switch self {
    case .unavailable: "unavailable"
    case .unsupportedLocale: "unsupported-locale"
    case .denied: "denied"
    }
  }
}

@_cdecl("buzz_apple_speech_status")
public func buzzAppleSpeechStatus(
  _ context: UnsafeMutableRawPointer?, _ callback: BuzzAppleSpeechCallback
) {
  let sink = Sink(context: context, callback: callback)
  guard #available(macOS 26, *) else { return sink.send(.status, "unavailable") }
  Task.detached {
    do {
      // Install the model now, so the first listen doesn't wait on a download
      // with nothing saying so.
      try await installModel(for: makeTranscriber())
      sink.send(.status, "ready")
    } catch {
      // Anything else is the download, which may work on a later try.
      sink.send(.status, (error as? Failure)?.reason ?? "download-failed")
    }
  }
}

@available(macOS 26, *)
private func makeTranscriber() async throws -> SpeechTranscriber {
  guard SpeechTranscriber.isAvailable else { throw Failure.unavailable }
  guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: .current) else {
    throw Failure.unsupportedLocale
  }
  return SpeechTranscriber(locale: locale, preset: .progressiveTranscription)
}

/// macOS downloads a language's model once; this returns when it is installed.
@available(macOS 26, *)
private func installModel(for transcriber: SpeechTranscriber) async throws {
  if let install = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
    try await install.downloadAndInstall()
  }
}

@_cdecl("buzz_apple_speech_start")
public func buzzAppleSpeechStart(
  _ id: UInt64, _ context: UnsafeMutableRawPointer?, _ callback: BuzzAppleSpeechCallback
) {
  let sink = Sink(context: context, callback: callback)
  guard #available(macOS 26, *) else { return sink.send(.failed, "unavailable") }
  let session = Session(sink: sink)
  Sessions.shared.insert(id, session)
  Task.detached {
    await session.start()
    // A session ends once; drop it then so a later id never finds it.
    await session.done()
    Sessions.shared.remove(id)
  }
}

/// Stops the microphone and reports the last words, then `ended`.
@_cdecl("buzz_apple_speech_finish")
public func buzzAppleSpeechFinish(_ id: UInt64) {
  guard #available(macOS 26, *) else { return }
  (Sessions.shared.get(id) as? Session)?.request(.finish)
}

/// Stops the microphone and drops what was heard, then `ended`.
@_cdecl("buzz_apple_speech_cancel")
public func buzzAppleSpeechCancel(_ id: UInt64) {
  guard #available(macOS 26, *) else { return }
  (Sessions.shared.get(id) as? Session)?.request(.cancel)
}

private final class Sessions: @unchecked Sendable {
  static let shared = Sessions()
  private let lock = NSLock()
  private var sessions: [UInt64: AnyObject] = [:]
  func insert(_ id: UInt64, _ session: AnyObject) { lock.withLock { sessions[id] = session } }
  func get(_ id: UInt64) -> AnyObject? { lock.withLock { sessions[id] } }
  func remove(_ id: UInt64) { _ = lock.withLock { sessions.removeValue(forKey: id) } }
}

/// `fail` is the session's own: its results stopped with an error.
private enum Request { case finish, cancel, fail }

@available(macOS 26, *)
private final class Session: @unchecked Sendable {
  private let sink: Sink
  private let lock = NSLock()
  /// What the caller asked for, waiting for the session to act on it.
  private var requested: Request?
  private var wake: CheckedContinuation<Void, Never>?
  private var terminated = false
  private var finished: CheckedContinuation<Void, Never>?

  init(sink: Sink) { self.sink = sink }

  /// Sends a non-terminal event unless the session already ended.
  private func send(_ kind: Kind, _ text: String = "") {
    lock.withLock { if !terminated { sink.send(kind, text) } }
  }
  private func terminate(_ kind: Kind, _ text: String = "") {
    let waiter: CheckedContinuation<Void, Never>? = lock.withLock {
      guard !terminated else { return nil }
      terminated = true
      sink.send(kind, text)
      defer { finished = nil }
      return finished
    }
    waiter?.resume()
  }
  /// Waits until the terminal event was sent.
  func done() async {
    await withCheckedContinuation { continuation in
      let ended = lock.withLock { () -> Bool in
        if terminated { return true }
        finished = continuation
        return false
      }
      if ended { continuation.resume() }
    }
  }

  func request(_ request: Request) {
    let waiter: CheckedContinuation<Void, Never>? = lock.withLock {
      // A cancel overrides a finish that hasn't run yet; never the reverse.
      if requested == nil || request == .cancel { requested = request }
      defer { wake = nil }
      return wake
    }
    waiter?.resume()
  }
  private var pending: Request? { lock.withLock { requested } }
  /// Stop or cancel came, so the microphone shouldn't open.
  private var stopping: Bool { pending == .cancel || pending == .finish }
  /// Waits for `finish` or `cancel`.
  private func nextRequest() async -> Request {
    await withCheckedContinuation { continuation in
      let now = lock.withLock { () -> Bool in
        if requested != nil { return true }
        wake = continuation
        return false
      }
      if now { continuation.resume() }
    }
    return pending ?? .cancel
  }

  func start() async {
    let engine = AVAudioEngine()
    var input: AsyncStream<AnalyzerInput>.Continuation?
    var analyzer: SpeechAnalyzer?
    var results: Task<Void, Error>?
    var opened = false
    // Touches the input node only once it's being opened, so a Mac with no microphone never
    // gets asked for one, such as when access is denied.
    let stopMicrophone = {
      if opened {
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
      }
      input?.finish()
    }
    do {
      let transcriber = try await makeTranscriber()
      guard await Self.microphoneAllowed() else { throw Failure.denied }
      if stopping { return terminate(.ended) }
      // Installed before Buzz offered the provider, unless macOS removed it since.
      try await installModel(for: transcriber)
      guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber])
      else { throw Failure.unavailable }
      if stopping { return terminate(.ended) }
      let session = SpeechAnalyzer(modules: [transcriber])
      analyzer = session
      try await session.prepareToAnalyze(in: format)
      let (stream, continuation) = AsyncStream.makeStream(of: AnalyzerInput.self)
      input = continuation
      results = Task { [weak self] in
        do {
          for try await result in transcriber.results {
            self?.send(result.isFinal ? .final : .partial, String(result.text.characters))
          }
        } catch {
          // Stop listening now rather than at the caller's next request.
          self?.request(.fail)
          throw error
        }
      }
      try await session.start(inputSequence: stream)
      // Stopped while the analyzer started: never open the microphone.
      if stopping { throw StoppedBeforeListening() }

      opened = true
      try Self.openMicrophone(engine, into: continuation, as: format)
      send(.listening)

      let request = await nextRequest()
      stopMicrophone()
      switch request {
      case .cancel:
        results?.cancel()
        await session.cancelAndFinishNow()
        return terminate(.ended)
      case .fail:
        try await results?.value
        throw CancellationError()
      case .finish:
        break
      }
      // Drain rather than cancel, so the last phrase settles.
      try await session.finalizeAndFinishThroughEndOfInput()
      try await results?.value
      terminate(.ended)
    } catch {
      stopMicrophone()
      results?.cancel()
      await analyzer?.cancelAndFinishNow()
      // A stop before the microphone opened heard nothing to report.
      if pending == .cancel || error is StoppedBeforeListening { return terminate(.ended) }
      terminate(.failed, (error as? Failure)?.reason ?? "service-error")
    }
  }

  /// Taps the microphone into `continuation`, in the analyzer's `format`, and starts it.
  private static func openMicrophone(
    _ engine: AVAudioEngine, into continuation: AsyncStream<AnalyzerInput>.Continuation,
    as format: AVAudioFormat
  ) throws {
    let microphone = engine.inputNode
    // Cancel echo, as the hosted path asks the browser to, so speech Buzz plays, such as a
    // Huddle, isn't taken for the person's words. Without it, listen anyway, as a browser does.
    try? microphone.setVoiceProcessingEnabled(true)
    // Leave other audio at its volume.
    microphone.voiceProcessingOtherAudioDuckingConfiguration = .init(
      enableAdvancedDucking: false, duckingLevel: .min)
    let captured = microphone.outputFormat(forBus: 0)
    guard captured.sampleRate > 0, let converter = Converter(from: captured, to: format) else {
      throw Failure.unavailable
    }
    microphone.installTap(onBus: 0, bufferSize: 4096, format: captured) { buffer, _ in
      if let converted = converter.convert(buffer) {
        continuation.yield(AnalyzerInput(buffer: converted))
      }
    }
    engine.prepare()
    try engine.start()
  }

  private static func microphoneAllowed() async -> Bool {
    switch AVCaptureDevice.authorizationStatus(for: .audio) {
    case .authorized: true
    case .notDetermined: await AVCaptureDevice.requestAccess(for: .audio)
    default: false
    }
  }
}

/// Converts microphone buffers to the analyzer's format.
private final class Converter: @unchecked Sendable {
  private let converter: AVAudioConverter
  private let format: AVAudioFormat

  init?(from source: AVAudioFormat, to format: AVAudioFormat) {
    guard let converter = AVAudioConverter(from: source, to: format) else { return nil }
    // Voice processing reports several copies of the one channel, which the converter
    // would map to silence: take the first.
    if source.channelCount > format.channelCount {
      converter.channelMap = (0..<Int(format.channelCount)).map { NSNumber(value: $0) }
    }
    self.converter = converter
    self.format = format
  }

  func convert(_ buffer: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
    guard buffer.frameLength > 0 else { return nil }
    let ratio = format.sampleRate / buffer.format.sampleRate
    let capacity = AVAudioFrameCount((Double(buffer.frameLength) * ratio).rounded(.up))
    guard let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: max(capacity, 1)) else {
      return nil
    }
    /// Gives the converter `buffer` once, then nothing for this call.
    final class Feed: @unchecked Sendable {
      var buffer: AVAudioPCMBuffer?
      init(_ buffer: AVAudioPCMBuffer) { self.buffer = buffer }
    }
    let feed = Feed(buffer)
    var error: NSError?
    let status = converter.convert(to: output, error: &error) { _, outcome in
      guard let next = feed.buffer else {
        outcome.pointee = .noDataNow
        return nil
      }
      feed.buffer = nil
      outcome.pointee = .haveData
      return next
    }
    guard status != .error, error == nil, output.frameLength > 0 else { return nil }
    return output
  }
}
