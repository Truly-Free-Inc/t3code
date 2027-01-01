import AVFoundation

/// Opening the microphone and playing a reply share an audio engine in the live session, so both
/// happen here, one at a time.
let voiceAudioQueue = DispatchQueue(label: "tandem.voice.audio")

/// Plays Tandem's replies from audio: Kokoro's pieces (`play` op: 16-bit mono PCM), queued back to
/// back as the server synthesizes them, and Apple's voice while the microphone cancels echo. Its own
/// engine pauses once the last piece has played, so an idle helper holds no audio hardware.
final class ReplyPlayer {
  private let own: AVAudioEngine
  /// The microphone's engine: only what plays through it is told apart from other sound.
  private var microphone: AVAudioEngine?
  private var node = AVAudioPlayerNode()
  private var format: AVAudioFormat?
  private var queued: [AVAudioPCMBuffer] = []
  /// Frames of finished pieces since the node last started from zero.
  private var finishedFrames: AVAudioFramePosition = 0
  // Completion callbacks from before the last stop must not end a newer reply.
  private var generation = 0
  // After a stop (the mic opening), the rest of that reply is dropped until the next one starts.
  private var accepting = false
  /// Changed on `voiceAudioQueue` only.
  let turn = SpokenTurn()

  var report: ([String: Any]) -> Void = { _ in }
  private var receivesPreparation = false
  private var began = 0
  private var started: Int?
  private var detected: Int?
  private var ducked: Int?
  private var sustained = false
  private var acknowledgment = false
  private var attempt = 0
  private var now: Int { Int(Date().timeIntervalSince1970 * 1000) }

  private let played: AVAudioPlayerNodeCompletionCallbackType
  private var engine: AVAudioEngine { microphone ?? own }

  /// `.dataPlayedBack` never comes from an engine that renders to memory.
  init(
    engine: AVAudioEngine = AVAudioEngine(),
    played: AVAudioPlayerNodeCompletionCallbackType = .dataPlayedBack
  ) {
    own = engine
    self.played = played
    own.attach(node)
    turn.isQuiet = { [weak self] in self?.queued.isEmpty ?? true }
    turn.finished = { [weak self] id, cut in
      guard let self else { return }
      self.record(id, cut == nil ? "completed" : "cut",
        cut == nil ? "completed" : cut == .stop ? "stop" : "barge-in")
      self.resetPause()
      self.started = nil
    }
    // Its output went away, and nothing says that what is queued won't play.
    NotificationCenter.default.addObserver(
      forName: .AVAudioEngineConfigurationChange, object: own, queue: nil
    ) { [weak self] _ in
      voiceAudioQueue.async {
        guard let self, self.microphone == nil, !self.own.isRunning, !self.queued.isEmpty else { return }
        self.halt()
        self.turn.check()
      }
    }
  }

  /// The reply that comes next has this turn. `speech` is Apple's voice, which says itself when it is done.
  func begin(_ id: Int, speech: AVSpeechUtterance? = nil) {
    voiceAudioQueue.async {
      // A late first chunk must never reopen a prepared turn that was already cut.
      guard !self.receivesPreparation || self.turn.id == id else { return }
      if self.turn.id != id { self.began = self.now }
      self.turn.begin(id, speech: speech)
    }
  }

  /// Nothing more of that reply comes; `cut` also silences it.
  func end(_ id: Int, cut: Bool, silence: @escaping () -> Void) {
    voiceAudioQueue.async {
      if cut, self.turn.id == id { return DispatchQueue.main.async(execute: silence) }
      self.turn.end(id)
    }
  }

  func play(_ data: Data, rate: Double, first: Bool, turn id: Int? = nil) {
    let count = data.count / 2
    guard count > 0, rate > 0,
      let format = AVAudioFormat(
        commonFormat: .pcmFormatFloat32, sampleRate: rate, channels: 1, interleaved: false),
      let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(count)),
      let out = buffer.floatChannelData?[0]
    else { return first ? stop(by: .next) : () }
    buffer.frameLength = AVAudioFrameCount(count)
    data.withUnsafeBytes { raw in
      for i in 0..<count {
        let sample = raw.loadUnaligned(fromByteOffset: i * 2, as: Int16.self)
        out[i] = Float(Int16(littleEndian: sample)) / 32768
      }
    }
    play(buffer, first: first, turn: id)
  }

  func play(_ buffer: AVAudioPCMBuffer, first: Bool, turn id: Int? = nil) {
    voiceAudioQueue.async {
      if let id, self.turn.id != id { return }
      if first {
        self.halt()
        self.accepting = true
      }
      if self.accepting { self.schedule(buffer) }
    }
  }

  /// Cuts off the reply being played and drops what is queued.
  func stop(by cause: SpokenTurn.Cut = .user) {
    voiceAudioQueue.async {
      self.finishCut(cause)
    }
  }

  func talkedOver() { stop(by: .user) }

  /// On the audio queue. Recognition supplies intent only after the server filters echo.
  func signal(_ id: Int, _ intent: String) {
    if intent == "prepare" {
      receivesPreparation = true
      began = now
      turn.begin(id, speech: nil)
      return
    }
    guard turn.id == id else { return }
    if intent == "discard" { return turn.end(id) }
    guard detected != nil else { return }
    if intent == "backchannel" { acknowledgment = true }
    else if intent == "stop" { finishCut(.stop) }
    else if intent == "user" { finishCut(.user) }
  }

  func heard(at ms: Int, continuing: Bool, echoCancelled: Bool) {
    guard let id = turn.id else { return }
    if continuing {
      if detected != nil { sustained = ducked != nil }
      return
    }
    guard detected == nil else { return }
    detected = ms
    // Without echo cancellation, wait for non-echo recognition before silencing the speaker.
    if echoCancelled || started == nil {
      node.pause()
      ducked = now
    }
    record(id, ducked != nil ? "ducked" : "candidate")
    let current = attempt
    voiceAudioQueue.asyncAfter(deadline: .now() + 0.55) { [weak self] in
      guard let self, self.attempt == current else { return }
      self.resolvePause()
    }
  }

  func resolvePause() {
    guard let id = turn.id, detected != nil else { return }
    if sustained && !acknowledgment { return finishCut(.user) }
    record(id, "resumed", acknowledgment ? "backchannel-resumed" : "noise-resumed")
    resetPause()
    startNode()
  }

  private func resetPause() {
    attempt += 1
    detected = nil
    ducked = nil
    sustained = false
    acknowledgment = false
  }

  private func finishCut(_ cause: SpokenTurn.Cut) {
    accepting = false
    halt()
    turn.cut(by: cause)
  }

  private func record(_ id: Int, _ outcome: String, _ reason: String? = nil) {
    var event: [String: Any] = ["event": "audio-state", "turn": id, "cutOrResumed": outcome, "atMs": now]
    event["playbackStartedMs"] = started
    event["firstSoundMs"] = started.map { $0 - began }
    event["speechDetectedMs"] = detected
    event["duckedMs"] = ducked
    event["cutReason"] = reason
    if outcome == "cut" { event["cutLatencyMs"] = detected.map { now - $0 } }
    report(event)
  }

  /// Plays through the microphone's running engine, or its own again; a reply goes on where it was.
  /// On `voiceAudioQueue`, and before that engine stops, which would lose the place.
  func move(to next: AVAudioEngine?) {
    guard next !== microphone else { return }
    let rest = unplayed()
    halt()
    engine.detach(node)
    format = nil
    microphone = next
    // A stopped node can still drop what is queued on it next.
    node = AVAudioPlayerNode()
    engine.attach(node)
    rest.forEach(schedule)
    turn.check()
  }

  private func schedule(_ buffer: AVAudioPCMBuffer) {
    if format != buffer.format {
      // Another rate means another voice, so nothing of this reply is waiting.
      node.stop()
      engine.disconnectNodeOutput(node)
      engine.connect(node, to: engine.mainMixerNode, format: buffer.format)
      format = buffer.format
    }
    if !engine.isRunning {
      // The microphone is being reopened on another device, and `move` plays what waits.
      if microphone != nil { return queued.append(buffer) }
      do { try own.start() } catch { return }
    }
    queued.append(buffer)
    let scheduled = generation
    node.scheduleBuffer(buffer, completionCallbackType: played) { [weak self] _ in
      voiceAudioQueue.async {
        guard let self, scheduled == self.generation else { return }
        self.finishedFrames += AVAudioFramePosition(self.queued.removeFirst().frameLength)
        if self.queued.isEmpty {
          self.halt()
          self.turn.check()
        }
      }
    }
    startNode()
  }

  private func startNode() {
    guard ducked == nil, !queued.isEmpty, !node.isPlaying, engine.isRunning else { return }
    node.play()
    if let id = turn.id, started == nil {
      started = now
      record(id, "started")
    }
  }

  private func halt() {
    generation += 1
    queued = []
    finishedFrames = 0
    node.stop()
    if microphone == nil, own.isRunning { own.pause() }
  }

  private func unplayed() -> [AVAudioPCMBuffer] {
    guard let current = queued.first else { return [] }
    let played = node.lastRenderTime.flatMap { node.playerTime(forNodeTime: $0) }?.sampleTime ?? 0
    let from = AVAudioFrameCount(
      max(0, min(played - finishedFrames, AVAudioFramePosition(current.frameLength))))
    guard from > 0 else { return queued }
    let left = current.frameLength - from
    guard left > 0, let rest = AVAudioPCMBuffer(pcmFormat: current.format, frameCapacity: left),
      let samples = current.floatChannelData?[0], let out = rest.floatChannelData?[0]
    else { return Array(queued.dropFirst()) }
    rest.frameLength = left
    out.update(from: samples + Int(from), count: Int(left))
    return [rest] + queued.dropFirst()
  }
}

/// Accumulate voiced frames across soft consonants and rearm after a quiet gap.
struct TalkOver {
  static let loud: Float = 0.08
  private var voiced = 0.0
  private var quiet = 0.0
  private(set) var continuing = false
  private(set) var elapsed = 0.0

  mutating func hears(_ level: Float, for seconds: TimeInterval) -> Bool {
    if level < Self.loud {
      if voiced == 0 { return false }
      quiet += seconds
      if quiet >= 0.16 { self = TalkOver() }
      return false
    }
    let before = voiced
    elapsed += (before > 0 ? quiet : 0) + seconds
    quiet = 0
    voiced += seconds
    continuing = voiced >= 0.26
    let threshold = continuing ? 0.26 : 0.065
    return before < threshold && voiced >= threshold
  }
}

/// The scale the older live voice measures talking over it by.
func loudness(of buffer: AVAudioPCMBuffer) -> Float {
  guard let samples = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return 0 }
  var squares: Float = 0
  for i in 0..<Int(buffer.frameLength) { squares += samples[i] * samples[i] }
  return min(1, (squares / Float(buffer.frameLength)).squareRoot() * 3.5)
}

func seconds(of buffer: AVAudioPCMBuffer) -> TimeInterval {
  Double(buffer.frameLength) / buffer.format.sampleRate
}

/// Apple's voices write 16-bit or float audio, and a mixer takes only float.
func floatMono(_ buffer: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
  guard buffer.frameLength > 0,
    let format = AVAudioFormat(
      commonFormat: .pcmFormatFloat32, sampleRate: buffer.format.sampleRate, channels: 1,
      interleaved: false),
    let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: buffer.frameLength),
    let converter = AVAudioConverter(from: buffer.format, to: format)
  else { return nil }
  do { try converter.convert(to: out, from: buffer) } catch { return nil }
  return out
}

let replyPlayer = ReplyPlayer()
