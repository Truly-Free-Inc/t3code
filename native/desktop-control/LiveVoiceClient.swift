import Foundation

/// Short-lived voice session descriptor minted by TruSphere (via The Hub server).
/// Never carries a permanent provider API key.
struct LiveVoiceSessionConfig {
  let sessionId: String
  let provider: String
  let model: String
  let authMode: String // "ephemeral_token" | "relay"
  let endpoint: String
  let token: String
  /// nil when TruSphere sets no call-length limit.
  let maxDurationSeconds: Int?
  let setup: [String: Any]
  let privacyNotice: String
}

/// Usage metadata reported back to TruSphere when a live voice session ends (no audio/transcripts).
struct LiveVoiceUsageSnapshot {
  let sessionId: String
  let durationSeconds: Int
  let audioInputTokens: Int
  let audioCachedInputTokens: Int
  let textInputTokens: Int
  let textCachedInputTokens: Int
  let audioOutputTokens: Int
  let textOutputTokens: Int
  let closeReason: String

  func toEventDict() -> [String: Any] {
    [
      "event": "live-usage",
      "sessionId": sessionId,
      "durationSeconds": durationSeconds,
      "audioInputTokens": audioInputTokens,
      "audioCachedInputTokens": audioCachedInputTokens,
      "textInputTokens": textInputTokens,
      "textCachedInputTokens": textCachedInputTokens,
      "audioOutputTokens": audioOutputTokens,
      "textOutputTokens": textOutputTokens,
      "closeReason": closeReason,
    ]
  }
}

/// Callbacks emitted by a swappable live voice transport.
protocol LiveVoiceTransportDelegate: AnyObject {
  func liveVoiceDidConnect(sessionId: String, provider: String)
  func liveVoiceDidReceiveAudioPcm24k(_ pcm: Data)
  func liveVoiceDidInterruptPlayback()
  func liveVoiceDidReceiveUserTranscript(_ text: String, final: Bool)
  func liveVoiceDidRequestHandoff(callId: String, request: String, userVerbatim: String)
  /// Emitted when Gemini sends `goAway` or the session nears its TTL so the Hub can mint a fresh
  /// credential and seamlessly resume without dropping audio or conversation context.
  func liveVoiceDidRequestReconnect(provider: String, resumptionHandle: String?)
  func liveVoiceDidClose(usage: LiveVoiceUsageSnapshot, error: String?)
}

/// Provider-swappable live voice WebSocket transport.
protocol LiveVoiceTransport: AnyObject {
  var delegate: LiveVoiceTransportDelegate? { get set }
  func connect(config: LiveVoiceSessionConfig)
  func sendAudioPcm16k(_ pcm: Data)
  func sendHandoffResult(callId: String, summary: String)
  func speakText(_ text: String)
  func close(reason: String)
}

/// WebSocket client for Google Gemini Live (`BidiGenerateContentConstrained` with ephemeral token,
/// or TruSphere relay mode when `authMode == "relay"`).
final class GeminiLiveTransport: LiveVoiceTransport {
  weak var delegate: LiveVoiceTransportDelegate?

  private let queue = DispatchQueue(label: "tandem.livevoice.ws")
  private var urlSession: URLSession?
  private var task: URLSessionWebSocketTask?
  private var config: LiveVoiceSessionConfig?
  private var startedAt: Date?
  private var isSetupComplete = false
  private var isClosed = false
  private var idleTimer: DispatchSourceTimer?
  private var maxDurationTimer: DispatchSourceTimer?
  private var lastActivityAt = Date()

  /// Close idle live voice connections automatically to avoid runaway audio billing.
  private let idleTimeoutSeconds: TimeInterval = 45

  // Cumulative usage metadata from Gemini `usageMetadata` frames.
  private var audioInputTokens = 0
  private var audioCachedInputTokens = 0
  private var textInputTokens = 0
  private var textCachedInputTokens = 0
  private var audioOutputTokens = 0
  private var textOutputTokens = 0
  private var currentUserTranscript = ""
  private var latestResumptionHandle: String?
  private var reconnectRequested = false
  private var pendingHandoffs: Set<String> = []

  func connect(config: LiveVoiceSessionConfig) {
    queue.async { [weak self] in
      guard let self else { return }
      self.teardownLocked()
      self.config = config
      self.isClosed = false
      self.isSetupComplete = false
      self.startedAt = Date()
      self.lastActivityAt = Date()
      self.resetCountersLocked()

      guard let url = URL(string: config.endpoint) else {
        self.finishLocked(reason: "error", error: "Invalid voice session endpoint")
        return
      }

      var req = URLRequest(url: url)
      req.timeoutInterval = 15
      if config.authMode == "relay" {
        req.setValue("Bearer \(config.token)", forHTTPHeaderField: "Authorization")
      } else {
        req.setValue("Token \(config.token)", forHTTPHeaderField: "Authorization")
      }

      let session = URLSession(configuration: .ephemeral)
      let task = session.webSocketTask(with: req)
      self.urlSession = session
      self.task = task
      task.resume()

      self.startTimersLocked(maxDuration: config.maxDurationSeconds.map { TimeInterval(max(60, $0)) })
      // In relay mode, TruSphere injects the locked setup frame itself so client setup is skipped.
      if config.authMode != "relay" {
        self.sendJsonLocked(["setup": config.setup])
      }
      self.receiveLoopLocked()
    }
  }

  func sendAudioPcm16k(_ pcm: Data) {
    guard !pcm.isEmpty else { return }
    queue.async { [weak self] in
      guard let self, !self.isClosed, self.isSetupComplete else { return }
      let frame: [String: Any] = [
        "realtimeInput": [
          "audio": [
            "mimeType": "audio/pcm;rate=16000",
            "data": pcm.base64EncodedString(),
          ],
        ],
      ]
      self.sendJsonLocked(frame)
    }
  }

  func sendHandoffResult(callId: String, summary: String) {
    queue.async { [weak self] in
      guard let self, !self.isClosed else { return }
      self.lastActivityAt = Date()
      self.pendingHandoffs.remove(callId)
      let frame: [String: Any] = [
        "toolResponse": [
          "functionResponses": [
            [
              "id": callId,
              "name": "handoff_to_agent",
              "response": ["summary": summary],
            ],
          ],
        ],
      ]
      self.sendJsonLocked(frame)
    }
  }

  /// Route `tandem_speak_reply` aloud through the active Gemini Live voice instead of AVSpeechSynthesizer.
  func speakText(_ text: String) {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return }
    queue.async { [weak self] in
      guard let self, !self.isClosed, self.isSetupComplete else { return }
      self.lastActivityAt = Date()
      let frame: [String: Any] = [
        "clientContent": [
          "turns": [
            [
              "role": "user",
              "parts": [
                [
                  "text": "Speak this brief update aloud to the user verbatim or in one natural sentence without adding extra commentary: \(trimmed)",
                ],
              ],
            ],
          ],
          "turnComplete": true,
        ],
      ]
      self.sendJsonLocked(frame)
    }
  }

  func close(reason: String) {
    queue.async { [weak self] in
      self?.finishLocked(reason: reason, error: nil)
    }
  }

  private func receiveLoopLocked() {
    guard !isClosed, let task else { return }
    task.receive { [weak self] result in
      guard let self else { return }
      self.queue.async {
        guard !self.isClosed else { return }
        switch result {
        case .failure(let err):
          self.finishLocked(reason: "error", error: err.localizedDescription)
        case .success(let message):
          switch message {
          case .string(let text):
            self.handleIncomingTextLocked(text)
          case .data(let data):
            if let text = String(data: data, encoding: .utf8) {
              self.handleIncomingTextLocked(text)
            }
          @unknown default:
            break
          }
          self.receiveLoopLocked()
        }
      }
    }
  }

  private func handleIncomingTextLocked(_ text: String) {
    guard let data = text.data(using: .utf8),
          let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
      return
    }

    if json["setupComplete"] != nil, !isSetupComplete {
      isSetupComplete = true
      lastActivityAt = Date()
      if let cfg = config {
        delegate?.liveVoiceDidConnect(sessionId: cfg.sessionId, provider: cfg.provider)
      }
    }

    if let resumption = json["sessionResumptionUpdate"] as? [String: Any],
       let newHandle = resumption["newHandle"] as? String, !newHandle.isEmpty {
      latestResumptionHandle = newHandle
    }

    if json["goAway"] != nil, !reconnectRequested, let cfg = config {
      reconnectRequested = true
      delegate?.liveVoiceDidRequestReconnect(provider: cfg.provider, resumptionHandle: latestResumptionHandle)
    }

    if let usage = json["usageMetadata"] as? [String: Any] {
      recordUsageLocked(usage)
    }

    if let serverContent = json["serverContent"] as? [String: Any] {
      if serverContent["interrupted"] as? Bool == true {
        lastActivityAt = Date()
        delegate?.liveVoiceDidInterruptPlayback()
      }

      if let inputTx = serverContent["inputTranscription"] as? [String: Any],
         let chunk = inputTx["text"] as? String, !chunk.isEmpty {
        lastActivityAt = Date()
        currentUserTranscript += chunk
        delegate?.liveVoiceDidReceiveUserTranscript(currentUserTranscript, final: false)
      }

      if let modelTurn = serverContent["modelTurn"] as? [String: Any],
         let parts = modelTurn["parts"] as? [[String: Any]] {
        for part in parts {
          if let inline = part["inlineData"] as? [String: Any],
             let b64 = inline["data"] as? String,
             let pcm = Data(base64Encoded: b64) {
            lastActivityAt = Date()
            delegate?.liveVoiceDidReceiveAudioPcm24k(pcm)
          }
        }
      }

      if serverContent["turnComplete"] as? Bool == true {
        let finished = currentUserTranscript.trimmingCharacters(in: .whitespacesAndNewlines)
        currentUserTranscript = ""
        if !finished.isEmpty {
          delegate?.liveVoiceDidReceiveUserTranscript(finished, final: true)
        }
      }
    }

    if let toolCall = json["toolCall"] as? [String: Any],
       let calls = toolCall["functionCalls"] as? [[String: Any]] {
      lastActivityAt = Date()
      for call in calls {
        guard (call["name"] as? String) == "handoff_to_agent" else { continue }
        let callId = (call["id"] as? String) ?? UUID().uuidString
        let args = call["args"] as? [String: Any] ?? [:]
        let request = (args["request"] as? String) ?? ""
        let verbatim = (args["user_verbatim"] as? String)
          ?? currentUserTranscript.trimmingCharacters(in: .whitespacesAndNewlines)
        currentUserTranscript = ""
        if !request.isEmpty || !verbatim.isEmpty {
          pendingHandoffs.insert(callId)
          delegate?.liveVoiceDidRequestHandoff(
            callId: callId,
            request: request.isEmpty ? verbatim : request,
            userVerbatim: verbatim.isEmpty ? request : verbatim
          )
        }
      }
    }
  }

  private func recordUsageLocked(_ usage: [String: Any]) {
    // Gemini's promptTokenCount / promptTokensDetails include cached tokens; separate uncached vs
    // cached so TruSphere's pricing table bills cached tokens at the 95% discounted rate without double-counting.
    var totalAudioIn = 0
    var totalTextIn = 0
    if let promptDetails = usage["promptTokensDetails"] as? [[String: Any]] {
      for item in promptDetails {
        let count = item["tokenCount"] as? Int ?? 0
        let mod = (item["modality"] as? String ?? "").uppercased()
        if mod == "AUDIO" { totalAudioIn += count } else { totalTextIn += count }
      }
    } else if let promptTotal = usage["promptTokenCount"] as? Int {
      totalAudioIn = promptTotal
    }

    var cachedAudio = 0
    var cachedText = 0
    if let cacheDetails = usage["cacheTokensDetails"] as? [[String: Any]] {
      for item in cacheDetails {
        let count = item["tokenCount"] as? Int ?? 0
        let mod = (item["modality"] as? String ?? "").uppercased()
        if mod == "AUDIO" { cachedAudio += count } else { cachedText += count }
      }
    } else if let cachedTotal = usage["cachedContentTokenCount"] as? Int {
      cachedAudio = cachedTotal
    }

    // Each report covers one generation, so add them up. TruSphere meters relayed sessions the same way.
    audioCachedInputTokens += cachedAudio
    textCachedInputTokens += cachedText
    audioInputTokens += max(0, totalAudioIn - cachedAudio)
    textInputTokens += max(0, totalTextIn - cachedText) + (usage["toolUsePromptTokenCount"] as? Int ?? 0)
    textOutputTokens += usage["thoughtsTokenCount"] as? Int ?? 0

    if let respDetails = usage["responseTokensDetails"] as? [[String: Any]] {
      var audioOut = 0
      var textOut = 0
      for item in respDetails {
        let count = item["tokenCount"] as? Int ?? 0
        let mod = (item["modality"] as? String ?? "").uppercased()
        if mod == "AUDIO" { audioOut += count } else { textOut += count }
      }
      audioOutputTokens += audioOut
      textOutputTokens += textOut
    } else if let respTotal = usage["responseTokenCount"] as? Int {
      audioOutputTokens += respTotal
    }
  }

  private func sendJsonLocked(_ payload: [String: Any]) {
    guard let task,
          let data = try? JSONSerialization.data(withJSONObject: payload),
          let text = String(data: data, encoding: .utf8) else { return }
    task.send(.string(text)) { _ in }
  }

  private func startTimersLocked(maxDuration: TimeInterval?) {
    let idle = DispatchSource.makeTimerSource(queue: queue)
    idle.schedule(deadline: .now() + 10, repeating: 10)
    idle.setEventHandler { [weak self] in
      // Waiting on the agent is not idle: hanging up would lose its answer.
      guard let self, !self.isClosed, self.pendingHandoffs.isEmpty else { return }
      if Date().timeIntervalSince(self.lastActivityAt) >= self.idleTimeoutSeconds {
        self.finishLocked(reason: "idle_timeout", error: nil)
      }
    }
    idle.resume()
    idleTimer = idle

    // With a call-length limit, reconnect 30 s before it. Otherwise Google's goAway asks for the reconnect.
    guard let maxDuration else { return }
    let renewAt = max(30, maxDuration - 30)
    let cap = DispatchSource.makeTimerSource(queue: queue)
    cap.schedule(deadline: .now() + renewAt)
    cap.setEventHandler { [weak self] in
      guard let self, !self.isClosed else { return }
      if !self.reconnectRequested, let cfg = self.config {
        self.reconnectRequested = true
        self.delegate?.liveVoiceDidRequestReconnect(provider: cfg.provider, resumptionHandle: self.latestResumptionHandle)
      }
    }
    cap.resume()
    maxDurationTimer = cap
  }

  private func finishLocked(reason: String, error: String?) {
    guard !isClosed else { return }
    isClosed = true
    let duration = startedAt.map { max(0, Int(round(Date().timeIntervalSince($0)))) } ?? 0
    let sessionId = config?.sessionId ?? ""
    let snapshot = LiveVoiceUsageSnapshot(
      sessionId: sessionId,
      durationSeconds: duration,
      audioInputTokens: audioInputTokens,
      audioCachedInputTokens: audioCachedInputTokens,
      textInputTokens: textInputTokens,
      textCachedInputTokens: textCachedInputTokens,
      audioOutputTokens: audioOutputTokens,
      textOutputTokens: textOutputTokens,
      closeReason: reason
    )
    teardownLocked()
    delegate?.liveVoiceDidClose(usage: snapshot, error: error)
  }

  private func teardownLocked() {
    idleTimer?.cancel()
    idleTimer = nil
    maxDurationTimer?.cancel()
    maxDurationTimer = nil
    task?.cancel(with: .normalClosure, reason: nil)
    task = nil
    urlSession?.invalidateAndCancel()
    urlSession = nil
    isSetupComplete = false
  }

  private func resetCountersLocked() {
    audioInputTokens = 0
    audioCachedInputTokens = 0
    textInputTokens = 0
    textCachedInputTokens = 0
    audioOutputTokens = 0
    textOutputTokens = 0
    currentUserTranscript = ""
    reconnectRequested = false
    pendingHandoffs = []
  }
}

/// Factory so additional voice providers can be swapped without changing Launcher.swift.
func makeLiveVoiceTransport(for provider: String) -> LiveVoiceTransport {
  // Currently Gemini Live (both direct ephemeral_token and TruSphere relay modes) uses
  // GeminiLiveTransport; future providers plug in here behind LiveVoiceTransport.
  switch provider {
  case "gemini_live":
    return GeminiLiveTransport()
  default:
    return GeminiLiveTransport()
  }
}

/// High-level coordinator combining `LiveVoiceAudioIO` and a swappable `LiveVoiceTransport`
/// so `Launcher.swift` only needs minimal start/stop/handoff/speak hooks.
final class LiveVoiceController: LiveVoiceTransportDelegate {
  private let audio = LiveVoiceAudioIO()
  private var transport: LiveVoiceTransport?
  private(set) var isActive = false
  private(set) var activeProvider: String?

  var onLevel: ((Float) -> Void)?
  var onConnected: ((String) -> Void)?
  var onUserTranscript: ((String, Bool) -> Void)?
  var onHandoff: ((String, String, String) -> Void)?
  var onReconnectRequested: ((String, String?) -> Void)?
  var onClosed: ((LiveVoiceUsageSnapshot, String?) -> Void)?

  /// Seamless swap to a newly minted credential (for goAway / >5-10 min sessions) without stopping mic/speaker audio.
  func swapTransport(config: LiveVoiceSessionConfig) {
    let previous = transport
    let next = makeLiveVoiceTransport(for: config.provider)
    next.delegate = self
    self.transport = next
    self.activeProvider = config.provider
    audio.onAudioChunk = { [weak next] pcm in
      next?.sendAudioPcm16k(pcm)
    }
    next.connect(config: config)
    previous?.delegate = nil
    previous?.close(reason: "session_expired")
  }

  func start(config: LiveVoiceSessionConfig) {
    stop(reason: "client_disconnect")
    let transport = makeLiveVoiceTransport(for: config.provider)
    transport.delegate = self
    self.transport = transport
    self.activeProvider = config.provider
    self.isActive = true

    audio.onLevel = { [weak self] level in
      DispatchQueue.main.async { self?.onLevel?(level) }
    }
    audio.onAudioChunk = { [weak transport] pcm in
      transport?.sendAudioPcm16k(pcm)
    }
    audio.onLocalBargeIn = {
      // Playback is already cut off inside LiveVoiceAudioIO; streaming audio continues so Gemini hears the barge-in.
    }

    do {
      try audio.start()
      transport.connect(config: config)
    } catch {
      isActive = false
      activeProvider = nil
      self.transport = nil
      audio.stop()
      let empty = LiveVoiceUsageSnapshot(
        sessionId: config.sessionId,
        durationSeconds: 0,
        audioInputTokens: 0,
        audioCachedInputTokens: 0,
        textInputTokens: 0,
        textCachedInputTokens: 0,
        audioOutputTokens: 0,
        textOutputTokens: 0,
        closeReason: "error"
      )
      DispatchQueue.main.async { self.onClosed?(empty, error.localizedDescription) }
    }
  }

  func stop(reason: String) {
    audio.stop()
    let active = transport
    transport = nil
    isActive = false
    activeProvider = nil
    active?.close(reason: reason)
  }

  func deliverHandoffResult(callId: String, summary: String) {
    transport?.sendHandoffResult(callId: callId, summary: summary)
  }

  func speak(_ text: String) {
    transport?.speakText(text)
  }

  // MARK: LiveVoiceTransportDelegate

  func liveVoiceDidConnect(sessionId: String, provider: String) {
    DispatchQueue.main.async { self.onConnected?(provider) }
  }

  func liveVoiceDidReceiveAudioPcm24k(_ pcm: Data) {
    audio.enqueuePlaybackPcm24k(pcm)
  }

  func liveVoiceDidInterruptPlayback() {
    audio.interruptPlayback()
  }

  func liveVoiceDidReceiveUserTranscript(_ text: String, final: Bool) {
    DispatchQueue.main.async { self.onUserTranscript?(text, final) }
  }

  func liveVoiceDidRequestHandoff(callId: String, request: String, userVerbatim: String) {
    DispatchQueue.main.async { self.onHandoff?(callId, request, userVerbatim) }
  }

  func liveVoiceDidRequestReconnect(provider: String, resumptionHandle: String?) {
    DispatchQueue.main.async { self.onReconnectRequested?(provider, resumptionHandle) }
  }

  func liveVoiceDidClose(usage: LiveVoiceUsageSnapshot, error: String?) {
    audio.stop()
    DispatchQueue.main.async {
      self.isActive = false
      self.activeProvider = nil
      self.transport = nil
      self.onClosed?(usage, error)
    }
  }
}
