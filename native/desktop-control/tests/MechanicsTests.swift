import AppKit

@main
struct MechanicsTests {
  static func main() throws {
    try inkEngineTests()
    precondition(ParkedCursorPanel.opacity(distance: 16) == 0.15625)
    precondition(ParkedCursorPanel.opacity(distance: 64) == 1)
    precondition(ParkedCursorPanel.opacity(distance: 0) == 0)
    precondition(ParkedCursorPanel.scale(5) == 4 && ParkedCursorPanel.scale(0) == 1)
    precondition(ParkedCursorPanel.scale(2.5) == 2.5)
    let canvas = RasterInkCanvas()
    canvas.configure(size: CGSize(width: 60, height: 40), scale: 2)
    for point in [CGPoint(x: 5, y: 6), CGPoint(x: 16, y: 16)] {
      canvas.stamp(tool: "marker", to: point, color: .red, baseSize: 5, dt: 0.016, liftOff: true)
      canvas.resetTool("marker")
    }
    func alpha(_ x: Int, _ y: Int) -> CGFloat {
      let image = canvas.layer.contents as! CGImage
      return NSBitmapImageRep(cgImage: image).colorAt(x: x * 2, y: y * 2)!.alphaComponent
    }
    let triangle = [CGPoint(x: 2, y: 2), CGPoint(x: 20, y: 2), CGPoint(x: 2, y: 20)]
    let copy = canvas.capture(triangle, cut: false)!
    precondition(alpha(5, 6) > 0)
    canvas.paste(copy, at: CGPoint(x: 30, y: 10))
    precondition(alpha(33, 14) > 0 && alpha(44, 24) == 0)
    let cut = canvas.capture(triangle, cut: true)!
    precondition(alpha(5, 6) == 0 && alpha(16, 16) > 0)
    canvas.paste(cut, at: cut.rect.origin)
    precondition(alpha(5, 6) > 0)
  }

  static func inkEngineTests() throws {
    _ = NSApplication.shared
    let display = Display(id: CGMainDisplayID(), bounds: CGRect(x: 0, y: 0, width: 64, height: 64), main: true)
    let board = LocalAnnotationBoard(display: display)
    defer { board.closeAllPanels() }

    let anchors = ["circle", "arc", "rect", "highlight", "platter", "label", "text", "point", "callout", "bubble"]
    let paths = ["line", "polyline", "arrow"]
    let sample = [["x": 1.0, "y": 2.0], ["x": 3.0, "y": 4.0]]
    for shape in anchors + paths {
      let minimum = paths.contains(shape) ? 2 : 1
      precondition(Mark.hasEnoughPoints(sample.prefix(minimum).compactMap(point), for: shape))
      for count in 0..<minimum {
        let points = Array(sample.prefix(count))
        let step: [String: Any] = ["kind": "ink", "shape": shape, "points": points]
        let result = try run(step: step)
        precondition(result as? [String: String] == ["status": "failed", "detail": "bad-step"],
          "\(shape) rejects \(count) points")
        board.add(mark: Mark(id: 1, displayID: display.id, step: step, points: points.compactMap(point)))
        precondition(board.isEmpty, "board ignores \(shape) with \(count) points")
      }
    }
    for count in 0...2 {
      let result = try run(step: ["kind": "raster", "tool": "selection", "action": "lasso",
        "points": Array(sample.prefix(count))])
      precondition(result as? [String: String] == ["status": "failed", "detail": "bad-step"])
    }
    for phase in ["stroke", "continue"] {
      let result = try run(step: ["kind": "raster", "phase": phase, "points": []])
      precondition(result as? [String: String] == ["status": "failed", "detail": "bad-step"],
        "empty raster \(phase) fails")
    }
  }
}
