import AVFoundation
import CoreAudio

func checkMicrophoneWatch() {
  let mac = MicrophoneDevices(input: 1, output: 2)
  let earbuds = MicrophoneDevices(input: 3, output: 4)

  // As on 2026-12-31: every failed try made macOS report a change, which opened the microphone again.
  var echo = EchoCancelling()
  var tries = 0
  for _ in 0..<10 where echo.isWorthTrying(on: earbuds, microphone: "usb") {
    tries += 1
    echo.failed(on: earbuds)
  }
  check(tries == 1, "echo cancellation that failed is not tried again on the same devices")
  let onMac = echo.isWorthTrying(on: mac, microphone: "built-in")
  echo.failed(on: mac)
  check(
    onMac && echo.isWorthTrying(on: earbuds, microphone: "usb")
      && !echo.isWorthTrying(on: mac, microphone: "built-in"),
    "other devices get their own try")

  echo = EchoCancelling()
  check(
    !echo.isWorthTrying(on: earbuds, microphone: "bluetooth"),
    "echo cancellation is not tried on a Bluetooth microphone, where macOS stops it again")
  check(
    !echo.stopped(on: mac, now: earbuds, after: 0.02)
      && !echo.stopped(on: mac, now: mac, after: 60)
      && echo.isWorthTrying(on: mac, microphone: "built-in"),
    "other devices, or a stop after it worked, don't count against echo cancellation")
  check(
    echo.stopped(on: mac, now: mac, after: 1)
      && !echo.isWorthTrying(on: mac, microphone: "built-in"),
    "echo cancellation that macOS stops at once is not tried again on the same devices")

  // As in the crash of 2026-12-31, where an engine went away while macOS told it of the AirPods.
  let queue = DispatchQueue(label: "retired-engines")
  var waits: [() -> Void] = []
  let retired = RetiredEngines(on: queue) { _, done in waits.append(done) }
  weak var old: AVAudioEngine?
  autoreleasepool {
    let engine = AVAudioEngine()
    old = engine
    queue.sync { retired.keep(engine) }
  }
  check(old != nil, "an engine that cancelled echo outlives its stop")
  NotificationCenter.default.post(name: .AVAudioEngineConfigurationChange, object: old)
  queue.sync {}
  autoreleasepool { queue.sync { waits.first?() } }
  check(old != nil && waits.count == 2, "and waits again when its devices still change")
  autoreleasepool { queue.sync { waits.last?() } }
  check(old == nil && !waits.isEmpty, "and goes once they are quiet")

  func answers(_ formats: inout BufferFormats, _ expected: Bool, _ count: Int) -> [BufferFormats.Answer] {
    (0..<count).map { _ in formats.takes(isExpected: expected, for: 0.1) }.filter { $0 != .use && $0 != .drop }
  }
  var formats = BufferFormats(cancelsEcho: true)
  _ = answers(&formats, true, 5)
  check(
    answers(&formats, false, 20) == [.reopen(withoutEchoCancelling: false)],
    "buffers that stay in another format open the microphone again, once")

  formats = BufferFormats(cancelsEcho: true)
  let brief = (0..<10).flatMap { _ in answers(&formats, false, 2) + answers(&formats, true, 1) }
  check(brief.isEmpty, "a format that changes back within a moment does not")

  formats = BufferFormats(cancelsEcho: true)
  check(
    answers(&formats, false, 20) == [.reopen(withoutEchoCancelling: true)],
    "echo cancellation that never gave a usable buffer is left out")
  formats = BufferFormats(cancelsEcho: false)
  check(
    answers(&formats, false, 20).isEmpty,
    "a plain microphone that never gave one is not opened over and over")

  func buffer(_ amplitudes: [Float]) -> AVAudioPCMBuffer {
    let format = AVAudioFormat(
      standardFormatWithSampleRate: 1000, channels: AVAudioChannelCount(amplitudes.count))!
    let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 1000)!
    buffer.frameLength = 1000
    for (channel, amplitude) in amplitudes.enumerated() {
      for i in 0..<1000 { buffer.floatChannelData![channel][i] = i % 2 == 0 ? amplitude : -amplitude }
    }
    return buffer
  }
  var level = MicrophoneLevel()
  let quiet = (0..<4).map { level.took(buffer([0.001, 0.1]), used: $0 > 0) }
  check(
    quiet.allSatisfy { $0 == nil }
      && level.took(buffer([0.001, 0.1]), used: true)
        == .init(average: -60, peak: -60, loudestChannel: -20, dropped: 1),
    "every 5 s of audio reports its level, a louder channel that is not heard and what was dropped")
  check(
    (0..<5).map { _ in level.took(buffer([0, 0]), used: true) }.last == .some(.init()),
    "each report starts afresh, and silence is a number too")

  // Renders to memory, so no device opens. The Mac's own microphone and speakers gave 9 channels here.
  let engine = AVAudioEngine()
  let speakers = AVAudioFormat(standardFormatWithSampleRate: 44_100, channels: 2)!
  try! engine.enableManualRenderingMode(.offline, format: speakers, maximumFrameCount: 1024)
  let nine = AVAudioFormat(
    commonFormat: .pcmFormatFloat32, sampleRate: 48_000, interleaved: false,
    channelLayout: AVAudioChannelLayout(layoutTag: kAudioChannelLayoutTag_DiscreteInOrder | 9)!)
  let tapped = matchEchoCancellingSides(of: engine, microphone: nine)
  let played = engine.outputNode.inputFormat(forBus: 0)
  check(
    tapped == played && played.sampleRate == 48_000 && played.channelCount == 1,
    "echo cancellation gets the same format from the microphone as for the speakers: \(played)")
}
