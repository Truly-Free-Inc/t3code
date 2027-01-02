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

struct ReaderDocument: View {
  let leadIn: String
  let blocks: [ReaderBlock]
  let width: CGFloat

  var body: some View {
    VStack(alignment: .leading, spacing: 7) {
      if !leadIn.isEmpty { Text(verbatim: leadIn) }
      ReaderStack(blocks: blocks)
    }
    .font(.system(size: 13))
    .frame(width: width, alignment: .leading)
    .fixedSize(horizontal: false, vertical: true)
    .textSelection(.enabled)
  }
}

private struct ReaderStack: View {
  let blocks: [ReaderBlock]
  var body: some View {
    VStack(alignment: .leading, spacing: 7) {
      ForEach(blocks.indices, id: \.self) { index in
        ReaderItem(block: blocks[index])
      }
    }.frame(maxWidth: .infinity, alignment: .leading)
  }
}

private struct ReaderItem: View {
  let block: ReaderBlock
  private var p: ReaderBlock.Props { block.props }
  private var items: [ReaderBlock] { block.items }
  @State private var tab = 0
  @Environment(\.colorScheme) private var scheme

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      content
      if let note = p.omitted { Text(verbatim: note).font(.caption).foregroundStyle(.secondary) }
    }
  }

  @ViewBuilder private var content: some View {
    switch block.kind {
    case .Card, .Tab:
      if let title = p.title { Text(verbatim: title).fontWeight(.semibold) }
      ReaderStack(blocks: items)
    case .Text:
      Text(verbatim: p.text ?? "").foregroundStyle(p.tint).fontWeight(p.tone == "strong" ? .semibold : .regular)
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
        Text(verbatim: p.label ?? "").font(.system(size: 11, weight: .medium)).foregroundStyle(.secondary)
        Text(verbatim: p.value ?? "").font(.system(size: 16, weight: .semibold)).monospacedDigit()
          .foregroundStyle(p.tone == "success" && scheme == .light ? Color(red: 0, green: 0.35, blue: 0.2) : p.tint)
      }.frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 9).padding(.vertical, 6)
        .background(.primary.opacity(0.085), in: RoundedRectangle(cornerRadius: 9))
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
      }.frame(maxWidth: .infinity, alignment: .leading).padding(8)
        .background(p.tint.opacity(0.09), in: RoundedRectangle(cornerRadius: 8))
    case .Chart:
      ReaderChart(block: block)
    case .Series:
      Text(verbatim: p.name ?? "").font(.caption)
    case .Code:
      if let language = p.language { Text(verbatim: language).font(.caption).foregroundStyle(.secondary) }
      Text(verbatim: p.text ?? "").font(.system(size: 12, design: .monospaced))
        .frame(maxWidth: .infinity, alignment: .leading).padding(8)
        .background(.primary.opacity(0.055), in: RoundedRectangle(cornerRadius: 8))
    case .Button:
      if let link = p.destination, let host = link.host(percentEncoded: true) {
        Button {
          NSWorkspace.shared.open(link)
        } label: {
          HStack(spacing: 4) {
            Text(verbatim: p.label ?? "")
            Text(verbatim: host + (link.port.map { ":\($0)" } ?? "")).fontWeight(.semibold)
            Image(systemName: "arrow.up.right")
          }.padding(.horizontal, 9).padding(.vertical, 5).background(.blue.opacity(0.1), in: Capsule())
        }.buttonStyle(.plain).foregroundStyle(.blue)
      } else {
        Text(verbatim: "Say: " + (p.say ?? p.label ?? "")).fontWeight(.medium)
          .padding(.horizontal, 9).padding(.vertical, 5).background(.primary.opacity(0.06), in: Capsule())
      }
    case .Tabs:
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 4) {
          ForEach(items.indices, id: \.self) { i in
            Button { tab = i } label: {
              Text(verbatim: items[i].props.label ?? "").fontWeight(.medium)
                .padding(.horizontal, 9).padding(.vertical, 4)
                .background(.primary.opacity(tab == i ? 0.12 : 0), in: Capsule())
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

private struct ReaderTable: View {
  let columns: [String]
  let rows: [[String]]
  var body: some View {
    ScrollView(.horizontal) {
      Grid(horizontalSpacing: 14, verticalSpacing: 4) {
        GridRow {
          ForEach(columns.indices, id: \.self) { i in
            Text(verbatim: columns[i]).font(.system(size: 11, weight: .medium)).foregroundStyle(.secondary)
              .frame(minWidth: max(0, 386 / CGFloat(columns.count) - 14),
                alignment: i == 0 ? .leading : .trailing)
              .gridColumnAlignment(i == 0 ? .leading : .trailing)
          }
        }
        Divider().gridCellUnsizedAxes(.horizontal)
        ForEach(rows.indices, id: \.self) { r in
          GridRow {
            ForEach(columns.indices, id: \.self) { c in
              Text(verbatim: rows[r].indices.contains(c) ? rows[r][c] : "").monospacedDigit()
            }
          }
        }
      }.font(.system(size: 12)).frame(minWidth: 372, alignment: .leading)
    }.fixedSize(horizontal: false, vertical: true)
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
          if let last = series[i].props.values?.last {
            Text(last, format: .number).monospacedDigit().fontWeight(.semibold)
          }
        }
      }
      Canvas { context, size in
        let step = size.width / Double(count)
        let width = step * 0.75 / Double(max(1, series.count))
        func y(_ value: Double) -> CGFloat { 2 + (upper / scale - value / scale) / span * (size.height - 4) }
        context.fill(Path(CGRect(x: 0, y: y(0) - 0.5, width: size.width, height: 1)), with: .color(.secondary.opacity(0.3)))
        for (i, item) in series.enumerated() {
          let color = GraphicsContext.Shading.color(colors[i % colors.count])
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
              context.fill(Path(roundedRect: rect, cornerRadius: min(3, width / 3)), with: color)
            }
          }
          context.stroke(path, with: color, lineWidth: 2)
        }
      }.frame(height: 38).padding(.vertical, 1)
        .accessibilityLabel(Text(verbatim: series.map { s in
          (s.props.name ?? "") + " " + zip(labels, s.props.values ?? []).map { "\($0) \($1)" }.joined(separator: ", ")
        }.joined(separator: ". ")))
      HStack(spacing: 0) {
        ForEach(labels.indices, id: \.self) { index in
          if labels.count <= 8 || index == 0 || index == labels.count - 1 {
            Text(verbatim: labels[index]).frame(maxWidth: .infinity)
          }
        }
      }.font(.system(size: 10)).foregroundStyle(.secondary)
    }
  }
}
