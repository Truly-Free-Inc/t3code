import AppKit

@main
struct MechanicsTests {
  static func main() {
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
}
