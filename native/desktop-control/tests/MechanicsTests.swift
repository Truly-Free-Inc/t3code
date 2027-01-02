import AppKit
import SwiftUI

@main
struct MechanicsTests {
  static func main() throws {
    try inkEngineTests()
    try readerTests()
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

  @MainActor static func readerTests() throws {
    let widget = ReaderHTML(["op": "reader", "html": "<b>47</b>", "width": 900, "height": 1])!
    precondition(widget.document == "<b>47</b>" && widget.width == 640 && widget.height == 120)
    precondition(ReaderHTML(["html": "x", "width": 10, "height": 900])?.width == 360)
    precondition(ReaderHTML(["html": "x", "height": 900])?.height == 560)
    precondition(ReaderHTML(["html": "x"])?.width == 520 && ReaderHTML(["html": "x"])?.height == 320)
    precondition(ReaderHTML(["text": "plain"]) == nil)
    precondition(ReaderHTML.action("More", cardId: "a") == ["event": "reader-action", "cardId": "a", "action": "More"])
    for value in ["file:///tmp", "javascript:alert(1)", "https:/", "data:text/html,hi"] {
      precondition(ReaderHTML.external(value) == nil)
    }
    precondition(ReaderHTML.external("https://example.org") != nil)
    let source = #"""
      [{"kind":"Card","props":{"title":"Build"},"children":[
        {"kind":"Text","props":{"text":"Ready"}},
        {"kind":"List","props":{"items":["first","second"],"ordered":true}},
        {"kind":"Table","props":{"columns":["Name","Time"],"rows":[["App","42"]]}},
        {"kind":"Facts","props":{},"children":[{"kind":"Fact","props":{"label":"Pass","value":"99%"}}]},
        {"kind":"Steps","props":{},"children":[{"kind":"Step","props":{"title":"Test","status":"done"}}]},
        {"kind":"Callout","props":{"tone":"warning","text":"Review"}},
        {"kind":"Chart","props":{"kind":"line","labels":["Mon","Tue"]},"children":[
          {"kind":"Series","props":{"name":"Jobs","values":[1,3]}}]},
        {"kind":"Chart","props":{"kind":"bar","labels":["Mon","Tue"]},"children":[
          {"kind":"Series","props":{"name":"Delta","values":[-1,0]}}]},
        {"kind":"Tabs","props":{},"children":[{"kind":"Tab","props":{"label":"Logs"},"children":[
          {"kind":"Code","props":{"text":"ok"}}]}]},
        {"kind":"Form","props":{"name":"Choose"},"children":[
          {"kind":"Field","props":{"kind":"select","options":["NY","LA"],"label":"City"}}]},
        {"kind":"Button","props":{"label":"Retry","say":"Try again"}},
        {"kind":"Button","props":{"label":"Docs","url":"https://example.com:8443/"}}
      ]}]
      """#
    let raw = try JSONSerialization.jsonObject(with: Data(source.utf8))
    let blocks = ReaderBlock.decode(raw)!
    func flatten(_ b: ReaderBlock) -> [ReaderBlock] { [b] + b.items.flatMap(flatten) }
    let all = blocks.flatMap(flatten)
    precondition(Set(all.map(\.kind)) == Set(ReaderBlock.Kind.allCases))
    precondition(all.last?.props.destination?.host == "example.com")
    precondition(ReaderBlock.decode(nil) == nil && ReaderBlock.decode([]) == nil)
    precondition(ReaderBlock.decode([["kind":"Unknown","props":[:]]]) == nil)
    for url in ["file:///tmp/example", "javascript:alert(1)"] {
      let bad = ReaderBlock.decode([["kind":"Button","props":["url":url]]])!
      precondition(bad[0].props.destination == nil)
    }
    precondition(ReaderTable.isMetric(["46°F", "41°F", "46°F / 38°F", "", "—", "n/a"]))
    precondition(ReaderTable.isMetric(["$32", "7%", "12 ms", "4s", "2M", "3K", "−5°C"]))
    precondition(!ReaderTable.isMetric(["🌧️ Light rain likely", "Sat, Jan 2", "41°F"]))
    precondition(!ReaderTable.isMetric(["", " "]))
    func hidesTitle(_ heading: String, _ roots: [ReaderBlock]) -> Bool {
      ReaderDocument(heading: heading, leadIn: "", blocks: roots, width: 428).hidesRootTitle
    }
    precondition(hidesTitle("Build report", blocks))
    precondition(!hidesTitle("", blocks) && !hidesTitle("Report", blocks + blocks))
    // Render fields separately too, since a form starts collapsed.
    for group in [blocks, all.filter { $0.kind == .Field }] {
      let view = ReaderDocument(heading: "Build report", leadIn: "Report", blocks: group, width: 376)
      let image = ImageRenderer(content: view).nsImage!
      precondition(image.size.width == 376 && image.size.height > 30)
    }
    print("ok - reader decodes and renders all 17 kinds and rejects unsafe link destinations")
  }
}
