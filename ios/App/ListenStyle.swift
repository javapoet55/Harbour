import SwiftUI

extension Color {
  init(listen light: Int, dark: Int? = nil) {
    self.init(uiColor: UIColor { traits in
      let rgb = traits.userInterfaceStyle == .dark ? (dark ?? light) : light
      return UIColor(red: CGFloat(rgb >> 16) / 255, green: CGFloat(rgb >> 8 & 255) / 255,
                     blue: CGFloat(rgb & 255) / 255, alpha: 1)
    })
  }

  static let listenPage = Color(listen: 0xF6F5FC, dark: 0x08090F)
  static let listenPanel = Color(listen: 0xFFFFFF, dark: 0x17181F)
  static let listenChip = Color(listen: 0xEAE8F4, dark: 0x22232C)
  static let listenDetail = Color(listen: 0x505064, dark: 0xC7C7D1)
  static let listenAccent = Color(listen: 0x522399, dark: 0xC49AFF)
  static let ink = Color(listen: 0x090910)
  static let lavender = Color(listen: 0xC49AFF)
  static let mintPlay = Color(listen: 0x70F0DA)
  static let listenViolet = Color(listen: 0x4926A6)
  static let midnightRadio = Color(listen: 0x130D35)
  static let royalRadio = Color(listen: 0x38178A)
}

extension LinearGradient {
  static var listenRadio: LinearGradient {
    LinearGradient(colors: [.midnightRadio, .royalRadio], startPoint: .topLeading, endPoint: .bottomTrailing)
  }
}

struct ListenAction: ButtonStyle {
  var outlined = false
  @Environment(\.isEnabled) private var enabled
  func makeBody(configuration: Configuration) -> some View {
    configuration.label.font(.subheadline.bold())
      .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
      .padding(.horizontal, 14).padding(.vertical, 8).frame(minHeight: 44)
      .foregroundStyle(outlined ? Color.white : Color.ink)
      .background(outlined ? Color.midnightRadio : (enabled ? Color.mintPlay : Color(listen: 0xB9BBC7)), in: Capsule())
      .overlay { if outlined { Capsule().stroke(Color.lavender, lineWidth: 1.5) } }
      .scaleEffect(configuration.isPressed ? 0.97 : 1)
  }
}

struct ListenPickerStyle: ViewModifier {
  @Environment(\.dynamicTypeSize) private var size
  func body(content: Content) -> some View {
    if size > .large { content.pickerStyle(.menu) }
    else { content.pickerStyle(.segmented) }
  }
}

// Keep bright strokes away from text. No second audio meter or playback timer.
struct ListenRibbon: View {
  @ObservedObject var player: ListenPlayer
  @Environment(\.scenePhase) private var scene
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    let active = player.playing && !player.loading && player.error == nil
      && !player.needsArticlePermission && scene == .active && !reduceMotion
    Group {
      if active {
        TimelineView(.animation(minimumInterval: 1.0 / 24)) { tick in
          ribbon(phase: tick.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 4) * .pi / 2)
        }
      } else {
        ribbon(phase: 0)
      }
    }.frame(height: 44).accessibilityHidden(true).allowsHitTesting(false)
  }

  private func ribbon(phase: Double) -> some View {
    Canvas { context, size in
      let gradient = Gradient(colors: [.purple, Color(listen: 0xDC99FF), .cyan])
      let stroke = GraphicsContext.Shading.linearGradient(gradient, startPoint: .zero,
                                                         endPoint: CGPoint(x: size.width, y: 0))
      for i in 0...18 {
        let offset = Double(i) / 18
        var curve = Path()
        for j in 0...72 {
          let x = Double(j) / 72
          let y = 0.5 + 0.44 * sin(.pi * x) * sin(7 * x + offset * 1.8 + phase)
          let point = CGPoint(x: x * size.width, y: y * size.height)
          if j == 0 { curve.move(to: point) } else { curve.addLine(to: point) }
        }
        context.opacity = 0.28 + offset * 0.62
        context.stroke(curve, with: stroke, lineWidth: i == 18 ? 2 : 0.8)
      }
    }
  }
}

// Native stories have no image field. Draw cover art at the display scale, even offline.
struct ListenArtwork: View {
  let item: ListenStory
  private var symbol: String {
    if item.kind != "article" { return item.kind == "audio" ? "headphones" : "play.rectangle.fill" }
    return ["business": "briefcase.fill", "tech": "cpu", "world": "globe",
            "sports": "trophy.fill", "markets": "chart.line.uptrend.xyaxis",
            "science": "atom", "education": "graduationcap.fill", "health": "heart.fill",
            "leadership": "person.2.fill", "startups": "lightbulb.fill"][item.category] ?? "newspaper.fill"
  }

  var body: some View {
    let angle = Double(item.id.utf8.prefix(8).reduce(0) { $0 + Int($1) } % 40)
    let abstract = item.category == "ai" && item.kind == "article"
    ZStack {
      LinearGradient.listenRadio
      ForEach([0, 1], id: \.self) { index in
        let hue: Color = index == 0 ? .cyan : .purple
        Ellipse().stroke(LinearGradient(colors: [.white, hue, .indigo, hue],
                                       startPoint: .topLeading, endPoint: .bottomTrailing), lineWidth: 5)
          .frame(width: 58, height: 23)
          .rotationEffect(.degrees((index == 0 ? -1.0 : 1.0) * (25 + angle)))
          .shadow(color: hue, radius: 4).opacity(abstract ? 1 : 0.28)
      }
      if !abstract {
        Image(systemName: symbol).font(.title2.bold()).foregroundStyle(.white)
      }
    }.frame(width: 72, height: 72).clipShape(RoundedRectangle(cornerRadius: 14))
      .accessibilityHidden(true)
  }
}

struct ListenRow<Content: View>: View {
  @Environment(\.dynamicTypeSize) private var size
  @ViewBuilder var content: Content
  var body: some View {
    let layout = size > .large ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
                               : AnyLayout(HStackLayout(spacing: 8))
    layout { content }
  }
}
