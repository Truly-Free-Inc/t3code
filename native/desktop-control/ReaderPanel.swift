// ReaderPanel.swift: a floating, draggable Liquid Glass card for Tandem answers
// (the `reader` op behind `tandem_show_answer`). Only the card itself takes the mouse; it opens scrolled to
// the top, beside what it is about when the op says, else near the top right of the display in use.

import AppKit
import SwiftUI
import WebKit

struct ReaderHTML {
  let document: String
  let width: CGFloat
  let height: CGFloat

  init?(_ request: [String: Any]) {
    guard let html = request["html"] as? String, !html.isEmpty else { return nil }
    document = html
    width = CGFloat(min(640, max(360, request["width"] as? Int ?? 520)))
    height = CGFloat(min(560, max(120, request["height"] as? Int ?? 320)))
  }

  static func external(_ value: String) -> URL? {
    guard let url = URL(string: value), ["http", "https"].contains(url.scheme?.lowercased()),
      url.host?.isEmpty == false else { return nil }
    return url
  }

  static func action(_ message: String, cardId: String) -> [String: String] {
    ["event": "reader-action", "cardId": cardId, "action": message]
  }
}

private final class ReaderWebView: WKWebView {
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

private final class ReaderBridge: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
  var receive: ([String: Any]) -> Void = { _ in }
  private var initial = true

  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    guard message.frameInfo.isMainFrame, let data = message.body as? [String: Any] else { return }
    receive(data)
  }

  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    let url = action.request.url?.absoluteString ?? ""
    if initial && action.targetFrame?.isMainFrame == true && url == "about:blank" {
      initial = false
      return decisionHandler(.allow)
    }
    if action.navigationType == .linkActivated {
      receive(["type": "openUrl", "url": url])
    }
    decisionHandler(.cancel)
  }
}

/// Takes the keyboard without activating the helper. The helper has no menu bar menu to carry
/// Escape, ⌘C or ⌘A, so the window handles them.
private final class ReaderWindow: NSPanel {
  var gestureUntil: TimeInterval = 0
  var onEscape: () -> Void = {}
  override var canBecomeKey: Bool { true }

  override func sendEvent(_ event: NSEvent) {
    if event.type == .keyDown, event.keyCode == UInt16(escapeKeyCode) { return onEscape() }
    if (event.type == .leftMouseUp && event.locationInWindow.y < frame.height - 38) || event.type == .keyDown,
      event.cgEvent?.getIntegerValueField(.eventSourceUserData) != eventTag {
      gestureUntil = ProcessInfo.processInfo.systemUptime + 1
    }
    super.sendEvent(event)
  }

  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    guard event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command,
      let text = firstResponder as? NSTextView
    else { return super.performKeyEquivalent(with: event) }
    switch event.charactersIgnoringModifiers {
    case "c": text.copy(nil)
    case "a": text.selectAll(nil)
    default: return super.performKeyEquivalent(with: event)
    }
    return true
  }
}

private final class ReaderHeader: NSView {
  var onDrag: () -> Void = {}
  override var isFlipped: Bool { true }
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func mouseDown(with event: NSEvent) {
    if event.cgEvent?.getIntegerValueField(.eventSourceUserData) == eventTag { return }
    onDrag()
    window?.performDrag(with: event)
  }
}

private final class ReaderContent: NSView {
  override var isFlipped: Bool { true }
}

final class ReaderPanel: TandemSurface {
  private static let width: CGFloat = 400
  private static let maxHeight: CGFloat = 320
  private static let minHeight: CGFloat = 80
  private static let headerHeight: CGFloat = 38
  private static let pad: CGFloat = 16
  private static let margin: CGFloat = 20
  private static let font = NSFont.systemFont(ofSize: 13)

  private let window = ReaderWindow(
    contentRect: NSRect(x: 0, y: 0, width: width, height: maxHeight),
    styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
  private let glass = NSGlassEffectView()
  private let content = ReaderContent()
  private let header = ReaderHeader()
  private let separator = NSBox()
  private let title = NSTextField(labelWithString: "")
  private let copyButton = PillButton(symbol: "doc.on.doc")
  private let closeButton = PillButton(symbol: "xmark")
  private let scroll = NSTextView.scrollableTextView()
  private var web: WKWebView?
  private var rich: NSScrollView?
  private(set) var size = CGSize(width: width, height: maxHeight)
  private var cardId = "reader"
  /// Its place is the user's until it closes.
  private var dragged = false
  let takesMouse = true
  private var body: NSTextView { scroll.documentView as! NSTextView }

  init() {
    window.isOpaque = false
    window.backgroundColor = .clear
    window.hasShadow = true
    window.hidesOnDeactivate = false
    window.animationBehavior = .none
    window.isExcludedFromWindowsMenu = true
    window.becomesKeyOnlyIfNeeded = true
    window.level = NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.popUpMenuWindow)) + 2)
    window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
    window.onEscape = { [weak self] in self?.dismissByUser() }

    header.onDrag = { [weak self] in
      guard let self else { return }
      self.dragged = true
      tandemCards.release(self)
    }

    separator.boxType = .separator
    header.addSubview(separator)
    title.font = .systemFont(ofSize: 14, weight: .semibold)
    title.lineBreakMode = .byTruncatingTail
    copyButton.toolTip = "Copy"
    copyButton.action = { [weak self] in self?.copyText() }
    closeButton.toolTip = "Close (Escape)"
    closeButton.action = { [weak self] in self?.dismissByUser() }
    for view in [title, copyButton, closeButton] as [NSView] { header.addSubview(view) }

    scroll.drawsBackground = false
    scroll.autohidesScrollers = true
    scroll.scrollerStyle = .overlay
    body.isEditable = false
    body.isSelectable = true
    body.isRichText = false
    body.drawsBackground = false
    body.font = Self.font
    body.textColor = .labelColor
    body.textContainerInset = .zero
    body.textContainer?.lineFragmentPadding = 0

    content.addSubview(header)
    content.addSubview(scroll)
    glass.style = .regular
    glass.cornerRadius = 18
    glass.contentView = content
    window.contentView = glass
  }

  var interactiveWindowNumbers: [Int] { window.isVisible ? [window.windowNumber] : [] }

  func setPointerPassthrough(_ on: Bool) { window.ignoresMouseEvents = on }

  /// Opens or replaces the card; empty text takes it away.
  func show(title heading: String, text: String, anchor: CardAnchor? = nil, id: String = "reader",
    leadIn: String = "", blocks: [ReaderBlock]? = nil, html: ReaderHTML? = nil
  ) {
    guard !text.isEmpty else { return dismiss() }
    cardId = id
    title.stringValue = heading
    body.string = text

    let width = html?.width ?? (blocks == nil ? Self.width : 460)
    removeWeb()
    let textWidth = width - Self.pad * 2
    rich?.removeFromSuperview()
    rich = nil
    scroll.isHidden = blocks != nil || html != nil
    let measuredHeight: CGFloat
    if let html {
      let config = WKWebViewConfiguration()
      config.websiteDataStore = .nonPersistent()
      config.preferences.javaScriptCanOpenWindowsAutomatically = false
      let bridge = ReaderBridge()
      config.userContentController.add(bridge, name: "tandem")
      let view = ReaderWebView(frame: .zero, configuration: config)
      view.setValue(false, forKey: "drawsBackground")
      view.navigationDelegate = bridge
      bridge.receive = { [weak self, weak view] data in
        guard let self, let view, self.web === view else { return }
        self.receive(data)
      }
      web = view
      content.addSubview(view)
      view.loadHTMLString(html.document, baseURL: nil)
      measuredHeight = html.height - Self.headerHeight - Self.pad - 10
    } else if let blocks {
      let view = NSHostingView(rootView: ReaderDocument(heading: heading, leadIn: leadIn, blocks: blocks, width: textWidth))
      measuredHeight = view.fittingSize.height
      let pane = NSScrollView()
      pane.drawsBackground = false
      pane.hasVerticalScroller = true
      pane.autohidesScrollers = true
      pane.scrollerStyle = .overlay
      pane.documentView = view
      // Follow the document's intrinsic height when a tab or disclosure changes.
      view.translatesAutoresizingMaskIntoConstraints = false
      NSLayoutConstraint.activate([
        view.leadingAnchor.constraint(equalTo: pane.contentView.leadingAnchor),
        view.topAnchor.constraint(equalTo: pane.contentView.topAnchor),
        view.widthAnchor.constraint(equalToConstant: textWidth),
      ])
      rich = pane
      content.addSubview(pane)
    } else {
      measuredHeight = (text as NSString).boundingRect(
        with: NSSize(width: textWidth, height: 10_000), options: [.usesLineFragmentOrigin, .usesFontLeading],
        attributes: [.font: Self.font]).height
    }
    let display = activeDisplay()
    let screen = NSScreen.screens.first {
      $0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? CGDirectDisplayID == display.id
    }
    let room = (screen ?? NSScreen.screens[0]).visibleFrame.insetBy(dx: Self.margin, dy: Self.margin)
    let height = min(
      html != nil ? 560 : (blocks == nil ? Self.maxHeight : 440), room.height,
      max(Self.minHeight, ceil(measuredHeight) + Self.headerHeight + Self.pad + 10))
    size = CGSize(width: width, height: height)
    if let anchor, !dragged {
      layout(width: width, height: height)
      tandemCards.place(self, id: "reader", anchor: anchor)
      return body.scroll(.zero)
    }
    tandemCards.forget(self)
    // An open card on this display stays where the user left it, growing downward.
    let stays = window.isVisible && room.intersects(window.frame) && window.screen == screen
    let left = stays ? min(window.frame.minX, room.maxX - width) : room.maxX - width
    let top = stays ? window.frame.maxY : room.maxY
    window.setFrame(
      NSRect(x: left, y: max(room.minY, top - height), width: width, height: height), display: true)
    layout(width: width, height: height)
    window.orderFrontRegardless()
    body.scroll(.zero)
  }

  private func removeWeb() {
    window.gestureUntil = 0
    web?.configuration.userContentController.removeScriptMessageHandler(forName: "tandem")
    web?.stopLoading()
    web?.removeFromSuperview()
    web = nil
  }

  private func receive(_ data: [String: Any]) {
    switch data["type"] as? String {
    case "resize":
      guard let pixels = data["height"] as? Double, pixels.isFinite,
        let room = window.screen?.visibleFrame else { return }
      let height = min(room.height, 560, max(120, ceil(pixels) + Self.headerHeight + Self.pad + 10))
      guard height != size.height else { return }
      size.height = height
      let frame = NSRect(x: min(max(window.frame.minX, room.minX), room.maxX - size.width),
        y: max(room.minY, min(room.maxY, window.frame.maxY) - height), width: size.width, height: height)
      layout(width: size.width, height: height)
      window.setFrame(frame, display: true, animate: window.isVisible)
    case "dismiss": dismissByUser()
    case "send", "openUrl":
      guard window.gestureUntil >= ProcessInfo.processInfo.systemUptime else { return }
      window.gestureUntil = 0
      if data["type"] as? String == "send", let action = data["message"] as? String, !action.isEmpty {
        reply(ReaderHTML.action(action, cardId: cardId))
      } else if data["type"] as? String == "openUrl", let value = data["url"] as? String,
        let url = ReaderHTML.external(value) {
        NSWorkspace.shared.open(url)
      }
    default: break
    }
  }

  private func dismissByUser() {
    dismiss()
    reply(["event": "reader-dismissed", "cardId": cardId])
  }

  func dismiss() {
    window.orderOut(nil)
    removeWeb()
    rich?.removeFromSuperview()
    rich = nil
    body.string = ""
    dragged = false
    tandemCards.forget(self)
  }

  var windowNumber: Int { window.isVisible ? window.windowNumber : 0 }
  var frame: CGRect {
    globalRect(fromCocoa: window.frame, primaryHeight: CGDisplayBounds(CGMainDisplayID()).height)
  }

  func move(to rect: CGRect) {
    window.setFrame(NSRect(origin: cocoaPoint(CGPoint(x: rect.minX, y: rect.maxY)), size: rect.size), display: true)
  }

  func show() { if !window.isVisible { window.orderFrontRegardless() } }
  func hide() { window.orderOut(nil) }

  private func layout(width: CGFloat, height: CGFloat) {
    glass.frame = NSRect(x: 0, y: 0, width: width, height: height)
    content.frame = glass.bounds
    header.frame = NSRect(x: 0, y: 0, width: width, height: Self.headerHeight)
    separator.frame = NSRect(x: Self.pad, y: Self.headerHeight - 1, width: width - Self.pad * 2, height: 1)
    closeButton.frame = NSRect(x: width - 32, y: 7, width: 24, height: 24)
    copyButton.frame = NSRect(x: width - 62, y: 7, width: 24, height: 24)
    title.frame = NSRect(x: Self.pad, y: 10, width: width - Self.pad - 70, height: 18)
    let frame = NSRect(
      x: Self.pad, y: Self.headerHeight + 10, width: width - Self.pad * 2,
      height: height - Self.headerHeight - Self.pad - 10)
    scroll.frame = frame
    rich?.frame = frame
    web?.frame = frame
  }

  private func copyText() {
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(body.string, forType: .string)
    copyButton.symbol = "checkmark"
    DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { [weak self] in
      self?.copyButton.symbol = "doc.on.doc"
    }
  }
}

let readerPanel = ReaderPanel()
