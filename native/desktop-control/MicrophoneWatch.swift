import AVFoundation
import Accelerate
import CoreAudio
import os

/// The two devices that echo cancellation joins.
struct MicrophoneDevices: Equatable {
  let input: AudioObjectID
  let output: AudioObjectID
}

/// Where echo cancellation would not start. Trying makes macOS report a change of the microphone,
/// which opens it again, so a second try on the same devices never ends.
struct EchoCancelling {
  private var refused: MicrophoneDevices?

  func isWorthTrying(on devices: MicrophoneDevices) -> Bool { refused != devices }

  mutating func failed(on devices: MicrophoneDevices) { refused = devices }
}

/// Echo cancellation starts only if the microphone gives the same format as the speakers take, so
/// both get one channel at the microphone's rate: the cleaned-up voice. Returns it, for the tap.
func matchEchoCancellingSides(of engine: AVAudioEngine, microphone: AVAudioFormat) -> AVAudioFormat? {
  guard let one = AVAudioFormat(standardFormatWithSampleRate: microphone.sampleRate, channels: 1)
  else { return nil }
  engine.connect(engine.mainMixerNode, to: engine.outputNode, format: one)
  return one
}

/// What to do with each buffer of one engine, whose converters read only the format it opened with.
struct BufferFormats {
  enum Answer: Equatable {
    case use, drop
    /// Open the microphone again, for the format that comes now.
    case reopen(withoutEchoCancelling: Bool)
  }
  /// Echo cancellation changes formats by itself for a moment, and changes them back.
  static let lasting: TimeInterval = 0.3

  let cancelsEcho: Bool
  private var hadUsable = false
  private var other: TimeInterval = 0
  private var asked = false

  init(cancelsEcho: Bool) { self.cancelsEcho = cancelsEcho }

  mutating func takes(isExpected: Bool, for seconds: TimeInterval) -> Answer {
    if isExpected {
      hadUsable = true
      other = 0
      return .use
    }
    other += seconds
    guard other >= Self.lasting, !asked, hadUsable || cancelsEcho else { return .drop }
    asked = true
    return .reopen(withoutEchoCancelling: !hadUsable)
  }
}

/// How loud the microphone was, in decibels below full scale. No sound and no words.
struct MicrophoneLevel {
  static let every: TimeInterval = 5
  static let silence = -120

  struct Report: Equatable {
    /// The channel that is heard, on average and at its loudest.
    var average = MicrophoneLevel.silence
    var peak = MicrophoneLevel.silence
    /// The loudest channel on average: far above `average` means the wrong one is heard.
    var loudestChannel = MicrophoneLevel.silence
    var dropped = 0
  }

  private var seconds: TimeInterval = 0
  private var frames = 0
  private var squares: [Float] = []
  private var peak: Float = 0
  private var dropped = 0

  /// Returns a report every `every` seconds of audio.
  mutating func took(_ buffer: AVAudioPCMBuffer, used: Bool) -> Report? {
    seconds += Double(buffer.frameLength) / buffer.format.sampleRate
    if used, let channels = buffer.floatChannelData {
      let count = Int(buffer.format.channelCount)
      if squares.count != count { squares = Array(repeating: 0, count: count) }
      frames += Int(buffer.frameLength)
      for channel in 0..<count {
        var sum: Float = 0
        vDSP_svesq(channels[channel], buffer.stride, &sum, vDSP_Length(buffer.frameLength))
        squares[channel] += sum
      }
      var loudest: Float = 0
      vDSP_maxmgv(channels[0], buffer.stride, &loudest, vDSP_Length(buffer.frameLength))
      peak = max(peak, loudest)
    } else {
      dropped += 1
    }
    guard seconds >= Self.every else { return nil }
    let heard = Float(max(1, frames))
    let average = { (sum: Float) in Self.decibels((sum / heard).squareRoot()) }
    let report = Report(
      average: average(squares.first ?? 0), peak: Self.decibels(peak),
      loudestChannel: average(squares.max() ?? 0), dropped: dropped)
    self = MicrophoneLevel()
    return report
  }

  private static func decibels(_ amplitude: Float) -> Int {
    amplitude > 0 ? max(silence, Int((20 * log10(amplitude)).rounded())) : silence
  }
}

/// A kind and not a name, which can hold a person's.
func microphoneKind(_ transport: UInt32) -> String {
  switch transport {
  case kAudioDeviceTransportTypeBuiltIn: return "built-in"
  case kAudioDeviceTransportTypeBluetooth, kAudioDeviceTransportTypeBluetoothLE: return "bluetooth"
  case kAudioDeviceTransportTypeUSB: return "usb"
  case kAudioDeviceTransportTypeVirtual, kAudioDeviceTransportTypeAggregate: return "virtual"
  case kAudioDeviceTransportTypeContinuityCaptureWired, kAudioDeviceTransportTypeContinuityCaptureWireless:
    return "iphone"
  default: return "other"
  }
}

/// Keeps what outlives one engine, and writes the microphone's numbers to macOS's log:
/// `log show --predicate 'subsystem == "com.trulyfree.thehub" AND category == "microphone"'`.
/// On `voiceAudioQueue` only.
final class MicrophoneWatch {
  private static let log = Logger(subsystem: "com.trulyfree.thehub", category: "microphone")
  private var echo = EchoCancelling()
  private var opened = 0
  private var listener: AudioObjectPropertyListenerBlock?

  /// Tells `changed` when another microphone becomes the default one.
  func begin(on queue: DispatchQueue, changed: @escaping () -> Void) {
    end(on: queue)
    opened = 0
    var address = Self.address(kAudioHardwarePropertyDefaultInputDevice)
    let block: AudioObjectPropertyListenerBlock = { _, _ in changed() }
    if AudioObjectAddPropertyListenerBlock(
      AudioObjectID(kAudioObjectSystemObject), &address, queue, block) == noErr
    {
      listener = block
    }
  }

  func end(on queue: DispatchQueue) {
    guard let block = listener else { return }
    listener = nil
    var address = Self.address(kAudioHardwarePropertyDefaultInputDevice)
    AudioObjectRemovePropertyListenerBlock(
      AudioObjectID(kAudioObjectSystemObject), &address, queue, block)
  }

  var devices: MicrophoneDevices {
    let system = AudioObjectID(kAudioObjectSystemObject)
    return MicrophoneDevices(
      input: Self.read(kAudioHardwarePropertyDefaultInputDevice, of: system, or: 0),
      output: Self.read(kAudioHardwarePropertyDefaultOutputDevice, of: system, or: 0))
  }

  func shouldCancelEcho(on devices: MicrophoneDevices) -> Bool { echo.isWorthTrying(on: devices) }

  func echoCancellingFailed(on devices: MicrophoneDevices, _ error: Error? = nil) {
    echo.failed(on: devices)
    Self.log.notice("echo cancelling failed, code \((error as NSError?)?.code ?? 0, privacy: .public)")
  }

  func didOpen(_ format: AVAudioFormat, on input: AudioObjectID, cancelsEcho: Bool) {
    let kind = microphoneKind(
      Self.read(kAudioDevicePropertyTransportType, of: input, or: 0))
    let volume: Float32 = Self.read(
      kAudioDevicePropertyVolumeScalar, of: input, in: kAudioObjectPropertyScopeInput, or: -1)
    let muted: UInt32 = Self.read(
      kAudioDevicePropertyMute, of: input, in: kAudioObjectPropertyScopeInput, or: 0)
    Self.log.notice(
      """
      opened kind=\(kind, privacy: .public) rate=\(Int(format.sampleRate), privacy: .public) \
      channels=\(format.channelCount, privacy: .public) echoCancelling=\(cancelsEcho, privacy: .public) \
      volume=\(volume < 0 ? -1 : Int((volume * 100).rounded()), privacy: .public)% \
      muted=\(muted != 0, privacy: .public) rebuilds=\(self.opened, privacy: .public)
      """)
    opened += 1
  }

  static func write(_ report: MicrophoneLevel.Report) {
    log.notice(
      """
      level average=\(report.average, privacy: .public)dB peak=\(report.peak, privacy: .public)dB \
      loudestChannel=\(report.loudestChannel, privacy: .public)dB \
      droppedBuffers=\(report.dropped, privacy: .public)
      """)
  }

  private static func address(
    _ selector: AudioObjectPropertySelector,
    _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal
  ) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress(
      mSelector: selector, mScope: scope, mElement: kAudioObjectPropertyElementMain)
  }

  private static func read<Value: BitwiseCopyable>(
    _ selector: AudioObjectPropertySelector, of object: AudioObjectID,
    in scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal, or missing: Value
  ) -> Value {
    var address = address(selector, scope)
    var value = missing
    var size = UInt32(MemoryLayout<Value>.size)
    let status = AudioObjectGetPropertyData(object, &address, 0, nil, &size, &value)
    return status == noErr ? value : missing
  }
}
