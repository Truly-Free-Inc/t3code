import AppKit

/// The left spot of the live session's pill: the logo, or a moon while it sleeps. The blue ring
/// around it means Tandem hears the user, and it also shows around the Stop button.
final class SessionPillMark: NSView {
  static let side: CGFloat = 26
  private static let ringSpace: CGFloat = 3

  var mark: SessionPillState.Mark = .logo { didSet { if mark != oldValue { needsDisplay = true } } }
  var hearing = false { didSet { if hearing != oldValue { needsDisplay = true } } }
  /// Screen frames are being sent to the click finder.
  var streaming = false { didSet { if streaming != oldValue { needsDisplay = true } } }

  /// Our cluster hears and decides, not the user's own subscription.
  var onCall = false { didSet { if onCall != oldValue { needsDisplay = true } } }

  private static let logo: NSImage? = {
    let image = NSImage(data: Data(markSVG.utf8))
    image?.size = NSSize(width: 20, height: 20)
    return image
  }()

  private static let offLogo = logo.map { image in
    NSImage(size: image.size, flipped: false) { frame in
      image.draw(in: frame)
      NSColor.labelColor.withAlphaComponent(0.82).setFill()
      frame.fill(using: .sourceIn)
      return true
    }
  }

  override var isFlipped: Bool { true }

  static func frame(aroundDisc disc: NSRect) -> NSRect { disc.insetBy(dx: -ringSpace, dy: -ringSpace) }

  override func draw(_ dirtyRect: NSRect) {
    let disc = bounds.insetBy(dx: Self.ringSpace, dy: Self.ringSpace)
    if hearing {
      let ring = NSBezierPath(ovalIn: bounds.insetBy(dx: 1, dy: 1))
      ring.lineWidth = 2
      truhubBlue.setStroke()
      ring.stroke()
    }
    let face = NSBezierPath(ovalIn: disc.insetBy(dx: 0.5, dy: 0.5))
    switch mark {
    case .stop: break
    case .moon:
      srgb(0x3A3F7A).setFill()
      face.fill()
      symbolImage("moon.fill", size: 13, weight: .medium, tint: srgb(0xFFE9A8))?.drawCentered(in: disc)
    case .logo, .fadedLogo:
      let off = mark == .fadedLogo
      (off ? NSColor.labelColor.withAlphaComponent(0.10) : .white).setFill()
      face.fill()
      (off ? NSColor.labelColor.withAlphaComponent(0.16) : hairline).setStroke()
      face.stroke()
      (off ? Self.offLogo : Self.logo)?.draw(
        in: NSRect(x: disc.midX - 10, y: disc.midY - 10, width: 20, height: 20), from: .zero,
        operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
    }
    if onCall {
      srgb(0x34C759).setFill()
      NSBezierPath(ovalIn: NSRect(x: disc.maxX - 6, y: disc.minY, width: 6, height: 6)).fill()
    }
    if streaming {
      srgb(0x30B0C7).setFill()
      NSBezierPath(ovalIn: NSRect(x: disc.maxX - 6, y: disc.maxY - 6, width: 6, height: 6)).fill()
    }
  }
}
