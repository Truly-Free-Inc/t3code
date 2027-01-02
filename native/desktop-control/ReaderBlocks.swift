import SwiftUI

/// Plain data from the server. There is no language runtime or action dispatcher in the helper.
struct ReaderBlock: Decodable {
  enum Kind: String, Decodable, CaseIterable {
    case Card, Text, List, Table, Facts, Fact, Steps, Step, Callout, Chart, Series, Code, Button,
      Tabs, Tab, Form, Field
  }
  struct Props: Decodable {
    let title, text, label, name, value, tone, status, detail, kind, language, say, url, submitLabel, omitted: String?
    let labels, items, columns, options: [String]?
    let rows: [[String]]?
    let values: [Double]?
    let ordered, required: Bool?

    var destination: URL? {
      guard let url, let link = URL(string: url), let scheme = link.scheme?.lowercased(),
        ["http", "https"].contains(scheme), link.host != nil else { return nil }
      return link
    }

    var tint: Color {
      switch tone ?? status {
      case "done", "success": .green
      case "failed", "danger": .red
      case "warning": .orange
      case "info", "active": .blue
      case "todo", "muted": .secondary
      default: .primary
      }
    }
  }

  let kind: Kind
  let props: Props
  let children: [ReaderBlock]?
  var items: [ReaderBlock] { children ?? [] }

  static func decode(_ raw: Any?) -> [ReaderBlock]? {
    guard let raw, JSONSerialization.isValidJSONObject(raw),
      let data = try? JSONSerialization.data(withJSONObject: raw),
      let blocks = try? JSONDecoder().decode([ReaderBlock].self, from: data), !blocks.isEmpty else { return nil }
    return blocks
  }
}

private extension EnvironmentValues {
  @Entry var readerWidth: CGFloat = 0
}

struct ReaderDocument: View {
  let heading: String
  let leadIn: String
  let blocks: [ReaderBlock]
  let width: CGFloat

  var hidesRootTitle: Bool {
    !heading.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && blocks.count == 1 && blocks.first?.kind == .Card
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      if !leadIn.isEmpty { Text(verbatim: leadIn) }
      ReaderStack(blocks: blocks, hideTitle: hidesRootTitle)
    }
    .environment(\.readerWidth, width)
    .font(.system(size: 13))
    .frame(width: width, alignment: .leading)
    .fixedSize(horizontal: false, vertical: true)
    .textSelection(.enabled)
  }
}

private struct ReaderStack: View {
  let blocks: [ReaderBlock]
  var hideTitle = false
  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      ForEach(blocks.indices, id: \.self) { index in
        ReaderItem(block: blocks[index], hideTitle: hideTitle)
      }
    }.frame(maxWidth: .infinity, alignment: .leading)
  }
}

private struct ReaderItem: View {
  let block: ReaderBlock
  var hideTitle = false
  private var p: ReaderBlock.Props { block.props }
  private var items: [ReaderBlock] { block.items }
  @State private var tab = 0
  @Environment(\.colorScheme) private var scheme

  var body: some View {
    VStack(alignment: .leading, spacing: 7) {
      content
      if let note = p.omitted { Text(verbatim: note).font(.caption).foregroundStyle(.secondary) }
    }
  }

  @ViewBuilder private var content: some View {
    switch block.kind {
    case .Card, .Tab:
      if !hideTitle, let title = p.title { Text(verbatim: title).fontWeight(.semibold) }
      ReaderStack(blocks: items)
    case .Text:
      Text(verbatim: p.text ?? "").font(.system(size: p.tone == "muted" ? 11 : 13)).foregroundStyle(p.tint).fontWeight(p.tone == "strong" ? .semibold : .regular)
    case .List:
      let entries = p.items ?? []
      ForEach(entries.indices, id: \.self) { i in
        HStack(alignment: .firstTextBaseline, spacing: 6) {
          Text(verbatim: p.ordered == true ? "\(i + 1)." : "•").foregroundStyle(.secondary)
          Text(verbatim: entries[i])
        }
      }
    case .Table:
      ReaderTable(columns: p.columns ?? [], rows: p.rows ?? [])
    case .Facts:
      LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 6, alignment: .topLeading),
        count: max(1, min(3, items.count))), spacing: 6) {
        ForEach(items.indices, id: \.self) { i in ReaderItem(block: items[i]) }
      }
    case .Fact:
      VStack(alignment: .leading, spacing: 2) {
        Text(verbatim: (p.label ?? "").uppercased()).font(.system(size: 11, weight: .medium)).foregroundStyle(.secondary)
        Text(verbatim: p.value ?? "").font(.system(size: 18, weight: .semibold, design: .rounded)).monospacedDigit()
          .foregroundStyle(p.tone == "success" && scheme == .light ? Color(red: 0, green: 0.35, blue: 0.2) : p.tint)
      }.frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 11).padding(.vertical, 8)
        .readerSurface(p.tint)
    case .Steps:
      if items.count > 1 {
        let done = items.filter { $0.props.status == "done" }.count
        GeometryReader { geometry in
          Capsule().fill(.secondary.opacity(0.2)).overlay(alignment: .leading) {
            Capsule().fill(.blue).frame(width: geometry.size.width * CGFloat(done) / CGFloat(items.count))
          }
        }.frame(height: 4).accessibilityElement().accessibilityLabel(Text("\(done) of \(items.count) done"))
      }
      ForEach(items.indices, id: \.self) { i in ReaderItem(block: items[i]) }
    case .Step:
      HStack(alignment: .firstTextBaseline, spacing: 6) {
        let symbol = ["done": "checkmark.circle.fill", "failed": "xmark.circle.fill", "active": "circle.inset.filled"]
        Image(systemName: symbol[p.status ?? ""] ?? "circle").foregroundStyle(p.status == nil ? .secondary : p.tint)
          .accessibilityLabel(Text(verbatim: p.status ?? "todo"))
        Text(verbatim: p.title ?? "").fontWeight(.medium)
        if let detail = p.detail { Text(verbatim: detail).foregroundStyle(.secondary) }
      }
    case .Callout:
      VStack(alignment: .leading, spacing: 3) {
        if let title = p.title { Text(verbatim: title).fontWeight(.semibold).foregroundStyle(p.tint) }
        Text(verbatim: p.text ?? "")
      }.frame(maxWidth: .infinity, alignment: .leading).padding(10).readerSurface(p.tint)
    case .Chart:
      ReaderChart(block: block)
    case .Series:
      Text(verbatim: p.name ?? "").font(.caption)
    case .Code:
      if let language = p.language { Text(verbatim: language).font(.caption).foregroundStyle(.secondary) }
      Text(verbatim: p.text ?? "").font(.system(size: 12, design: .monospaced))
        .frame(maxWidth: .infinity, alignment: .leading).padding(10).readerSurface()
    case .Button:
      if let link = p.destination, let host = link.host(percentEncoded: true) {
        Button {
          NSWorkspace.shared.open(link)
        } label: {
          HStack(spacing: 4) {
            Text(verbatim: p.label ?? "")
            Text(verbatim: host + (link.port.map { ":\($0)" } ?? "")).fontWeight(.semibold)
            Image(systemName: "arrow.up.right")
          }.padding(.horizontal, 9).padding(.vertical, 5).readerSurface(.blue)
        }.buttonStyle(.plain).foregroundStyle(.blue)
      } else {
        Text(verbatim: "Say: " + (p.say ?? p.label ?? "")).fontWeight(.medium)
          .padding(.horizontal, 9).padding(.vertical, 5).readerSurface()
      }
    case .Tabs:
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 4) {
          ForEach(items.indices, id: \.self) { i in
            Button { tab = i } label: {
              Text(verbatim: items[i].props.label ?? "").fontWeight(.medium)
                .padding(.horizontal, 9).padding(.vertical, 4)
                .readerSurface(tab == i ? .blue : .clear)
            }.buttonStyle(.plain).accessibilityAddTraits(tab == i ? [.isSelected] : [])
          }
        }
      }
      if items.indices.contains(tab) { ReaderItem(block: items[tab]).id(tab) }
    case .Form:
      Divider()
      DisclosureGroup {
        ReaderStack(blocks: items)
        if let submit = p.submitLabel { Text(verbatim: "Say: " + submit).foregroundStyle(.secondary) }
      } label: {
        Text(verbatim: p.name ?? "").fontWeight(.semibold)
      }
    case .Field:
      HStack(alignment: .firstTextBaseline) {
        Text(verbatim: (p.label ?? "") + (p.required == true ? " *" : ""))
        Spacer()
        Text(verbatim: p.options?.joined(separator: " · ") ?? (p.kind == "checkbox" ? "Yes / No" : "…"))
          .foregroundStyle(.secondary)
      }
    }
  }
}

private extension View {
  func readerSurface(_ tint: Color = .primary) -> some View {
    let shape = RoundedRectangle(cornerRadius: 10)
    return background(tint.opacity(0.065), in: shape)
      .overlay(shape.strokeBorder(.primary.opacity(0.08), lineWidth: 1))
  }
}

struct ReaderTable: View {
  let columns: [String]
  let rows: [[String]]
  @Environment(\.readerWidth) private var width

  static func isMetric(_ cells: [String]) -> Bool {
    let values = cells.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
    let metric = #/^[+−-]?[$€£¥]?\d[\d,.]*(?:\s*(?:%|°[FC]?|ms|s|[KMB]))?(?:\s*\/\s*[+−-]?\d[\d,.]*(?:°[FC]?|%)?)?$/#
    return !values.isEmpty && values.filter { $0.wholeMatch(of: metric) != nil }.count * 5 >= values.count * 3
  }

  var body: some View {
    let cells = columns.indices.map { i in rows.map { $0.indices.contains(i) ? $0[i] : "" } }
    let numeric = cells.map(Self.isMetric)
    // Bound each column's weight so one long description leaves room for compact values.
    let weights = columns.indices.map { i in
      CGFloat(min(20, max(7, columns[i].count, cells[i].map(\.count).max() ?? 0)))
    }
    let total = max(1, weights.reduce(0, +))
    let tableWidth = columns.count > 4 ? max(width, CGFloat(columns.count) * 105) : width
    let table = VStack(spacing: 0) {
      ForEach(-1..<rows.count, id: \.self) { r in
        HStack(spacing: 0) {
          ForEach(columns.indices, id: \.self) { i in
            let bold = numeric[i] && i == columns.count - 1
            Text(verbatim: r < 0 ? columns[i].uppercased() : cells[i][r])
              .font(.system(size: r < 0 ? 11 : 12, weight: r < 0 ? .medium : bold ? .semibold : .regular))
              .monospacedDigit().foregroundStyle(r < 0 ? Color.secondary : Color.primary)
              .multilineTextAlignment(numeric[i] ? .trailing : .leading)
              .lineLimit(2).padding(.horizontal, 6)
              .frame(width: tableWidth * weights[i] / total, alignment: numeric[i] ? .trailing : .leading)
          }
        }.padding(.vertical, 6).background(.primary.opacity(r % 2 == 1 ? 0.035 : 0))
        if r < 0 { Divider() }
      }
    }
    if columns.count > 4 {
      ScrollView(.horizontal) { table }.fixedSize(horizontal: false, vertical: true)
    } else { table }
  }
}

private struct ReaderChart: View {
  let block: ReaderBlock
  private let colors: [Color] = [.blue, .teal, .orange, .purple, .pink, .indigo, .green, .red]

  var body: some View {
    let labels = block.props.labels ?? []
    let series = block.items
    let values = series.flatMap { $0.props.values ?? [] }
    let count = max(1, labels.count, series.map { $0.props.values?.count ?? 0 }.max() ?? 0)
    let lower = min(0, values.min() ?? 0)
    let upper = max(0, values.max() ?? 0)
    let scale = max(abs(lower), abs(upper), Double.leastNormalMagnitude)
    let span = max(upper / scale - lower / scale, 1)
    VStack(alignment: .leading, spacing: 3) {
      if let title = block.props.title { Text(verbatim: title).fontWeight(.semibold) }
      ForEach(series.indices, id: \.self) { i in
        HStack(spacing: 5) {
          Circle().fill(colors[i % colors.count]).frame(width: 7, height: 7)
          ReaderItem(block: series[i])
          Spacer()
          if let values = series[i].props.values, let last = values.last, let peak = values.max() {
            Text("Peak \(peak.formatted()) · Latest").foregroundStyle(.secondary).font(.system(size: 11)).monospacedDigit()
            Text(last, format: .number).monospacedDigit().fontWeight(.semibold)
          }
        }
      }
      Canvas { context, size in
        let step = size.width / Double(count)
        let width = step * 0.75 / Double(max(1, series.count))
        func y(_ value: Double) -> CGFloat { 2 + (upper / scale - value / scale) / span * (size.height - 4) }
        for fraction in [0.0, 0.5, 1.0] {
          let rect = CGRect(x: 0, y: 2 + fraction * (size.height - 4), width: size.width, height: 1)
          context.fill(Path(rect), with: .color(.secondary.opacity(0.18)))
        }
        for (i, item) in series.enumerated() {
          let tint = colors[i % colors.count]
          let color = GraphicsContext.Shading.color(tint)
          var path = Path()
          for (j, value) in (item.props.values ?? []).enumerated() {
            let x = step * (Double(j) + 0.5)
            if block.props.kind == "line" {
              let point = CGPoint(x: x, y: y(value))
              if j == 0 { path.move(to: point) } else { path.addLine(to: point) }
              if count < 30 {
                context.fill(Path(ellipseIn: CGRect(x: x - 2, y: y(value) - 2, width: 4, height: 4)), with: color)
              }
            } else {
              let rect = CGRect(x: x - step * 0.375 + Double(i) * width, y: min(y(value), y(0)),
                width: width * 0.92, height: abs(y(value) - y(0)))
              let radius = min(4, width / 3, rect.height / 2)
              let bar = UnevenRoundedRectangle(topLeadingRadius: value >= 0 ? radius : 0,
                bottomLeadingRadius: value < 0 ? radius : 0, bottomTrailingRadius: value < 0 ? radius : 0,
                topTrailingRadius: value >= 0 ? radius : 0)
              context.fill(bar.path(in: rect), with: color)
            }
          }
          if let end = path.currentPoint {
            var area = path
            area.addLine(to: CGPoint(x: end.x, y: y(0)))
            area.addLine(to: CGPoint(x: step / 2, y: y(0)))
            area.closeSubpath()
            context.fill(area, with: .linearGradient(Gradient(colors: [tint.opacity(0.28), tint.opacity(0.03)]),
              startPoint: .zero, endPoint: CGPoint(x: 0, y: size.height)))
            context.stroke(path, with: color, style: StrokeStyle(lineWidth: 2, lineJoin: .round))
          }
        }
      }.frame(height: 76).padding(.vertical, 1)
        .accessibilityLabel(Text(verbatim: series.map { s in
          (s.props.name ?? "") + " " + zip(labels, s.props.values ?? []).map { "\($0) \($1)" }.joined(separator: ", ")
        }.joined(separator: ". ")))
      HStack(spacing: 0) {
        ForEach(labels.indices, id: \.self) { index in
          if labels.count <= 8 || index == 0 || index == labels.count - 1 {
            Text(verbatim: labels[index]).frame(maxWidth: .infinity)
          }
        }
      }.font(.system(size: 11)).foregroundStyle(.secondary)
    }
  }
}
