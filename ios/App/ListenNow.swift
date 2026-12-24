import SwiftUI

struct ListenMiniPlayer: View {
  @ObservedObject var player: ListenPlayer
  let expand: () -> Void
  @Environment(\.dynamicTypeSize) private var size
  var body: some View {
    if let t = player.current {
      HStack(spacing: 8) {
        Button(action: expand) {
          HStack {
            Image(systemName: "waveform").font(.title2)
            VStack(alignment: .leading) {
              Text(player.error ?? (player.loading ? "Preparing audio…" : player.needsArticlePermission ? "Allow OpenAI narration" : "Now playing")).font(
                .caption
              ).lineLimit(size.isAccessibilitySize ? 2 : 1)
              Text(t.title).font(.subheadline.bold()).lineLimit(size.isAccessibilitySize ? 2 : 1)
            }
            Spacer()
          }
        }
        if player.needsArticlePermission {
          Button("Review", systemImage: "info.circle", action: expand)
        } else if player.loading {
          ProgressView().tint(.white)
        } else if player.error != nil {
          Button("Retry", systemImage: "arrow.clockwise") { player.start(t) }
        } else {
          Button(
            player.playing ? "Pause" : "Play",
            systemImage: player.playing ? "pause.fill" : "play.fill"
          ) { player.playing ? player.pause() : player.resume() }.frame(width: 44, height: 44)
        }
        Button("Close player", systemImage: "xmark") { player.close() }.frame(width: 40, height: 44)
      }.labelStyle(.iconOnly).buttonStyle(.plain).padding(.horizontal).padding(.vertical, 6)
        .foregroundStyle(.white).background(Color.listenViolet)
    }
  }
}
struct ListenNow: View {
  @ObservedObject var player: ListenPlayer
  @Environment(\.dismiss) var dismiss
  func time(_ p: Double) -> String { String(format: "%d:%02d", Int(p) / 60, Int(p) % 60) }
  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(spacing: 20) {
          if let t = player.current {
            ListenBanner(player: player)
            Text(t.title).font(.title2.bold()).multilineTextAlignment(.center)
            if let notice = player.notice {
              Text(notice).font(.footnote).foregroundStyle(Color.listenDetail)
            }
            if player.needsArticlePermission {
              Text("Allow NexDo to send the text of this article and queued articles to OpenAI for narration? New audio uses voice minutes. Closing the player ends this permission.")
                .font(.subheadline)
              Button("Allow and listen") {
                player.allowArticleNarration()
              }.buttonStyle(ListenAction())
              Button("Not now") { player.close(); dismiss() }
            }
            if player.loading {
              if t.mode == "article" { NarrationProgress() }
              else { ProgressView("Preparing audio…") }
            }
            if let error = player.error {
              Text(error)
              Button("Retry") { player.start(t) }
              if t.mode != "article", let item = t.story {
                Button("Read headline aloud") {
                  var h = t
                  h.mode = "headline"
                  h.key = "headline" + item.id
                  player.start(h)
                }
              }
            }
            if player.duration > 0 {
              Slider(
                value: Binding(get: { player.position }, set: { player.seek($0) }),
                in: 0...max(player.duration, 1)
              ).accessibilityLabel("Playback position")
              Text(
                player.speech
                  ? "Section \(Int(player.position)+1) of \(Int(player.duration))"
                  : time(player.position) + " / " + time(player.duration)
              ).monospacedDigit().font(.caption)
                .accessibilityIdentifier("listen.elapsed")
            }
            if !player.needsArticlePermission { controls }
            if t.presentation != "Driving" {
              if let url = t.story?.link { Link("Read original article ↗", destination: url) }
              if !player.transcript.isEmpty {
                DisclosureGroup("Transcript") {
                  Text(player.transcript).textSelection(.enabled).padding(.vertical)
                }
              }
              if !player.upcoming.isEmpty {
                Text("Up next").font(.headline)
                ForEach(Array(player.upcoming.enumerated()), id: \.offset) { i, row in
                  HStack {
                    Text(row.title).frame(maxWidth: .infinity, alignment: .leading)
                    Button("Remove", systemImage: "minus.circle") {
                      if player.upcoming.indices.contains(i) { player.upcoming.remove(at: i) }
                    }.labelStyle(.iconOnly)
                  }
                }
              }
            }
          } else {
            Text("Playback complete")
          }
        }.padding()
      }.navigationTitle("Now playing").navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .topBarLeading) { Button("Minimize") { dismiss() } }
          ToolbarItem(placement: .topBarTrailing) {
            Button("Close player", systemImage: "xmark") {
              player.close()
              dismiss()
            }
          }
        }
    }
  }
  var controls: some View {
    VStack(spacing: 18) {
      HStack {
        Button("Previous", systemImage: "backward.end.fill") { player.previous() }
        Spacer()
        Button("Back", systemImage: player.speech ? "backward.fill" : "gobackward.15") {
          player.seek(player.position - (player.speech ? 1 : Double(ListenPlayback.skipSeconds)))
        }
        Spacer()
        Button(
          player.playing ? "Pause" : "Play",
          systemImage: player.playing ? "pause.circle.fill" : "play.circle.fill"
        ) { player.playing ? player.pause() : player.resume() }.font(
          .system(size: player.current?.presentation == "Everyday" ? 60 : 78)
        ).disabled(
          player.duration == 0)
        Spacer()
        Button("Forward", systemImage: player.speech ? "forward.fill" : "goforward.15") {
          player.seek(player.position + (player.speech ? 1 : Double(ListenPlayback.skipSeconds)))
        }
        Spacer()
        Button("Next", systemImage: "forward.end.fill") { player.next() }.disabled(
          player.upcoming.isEmpty)
      }.font(player.current?.presentation == "Everyday" ? .title2 : .title).labelStyle(.iconOnly)
      if player.current?.presentation != "Driving" {
        Picker("Speed", selection: Binding(get: { player.speed }, set: { player.changeSpeed($0) }))
        {
          ForEach([Float(0.75), 1, 1.25, 1.5, 2], id: \.self) { rate in
            Text(String(format: "%g×", rate)).tag(rate)
          }
        }.modifier(ListenPickerStyle())
      }
    }
  }
}

private struct ListenBanner: View {
  @ObservedObject var player: ListenPlayer
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.scenePhase) private var scene
  @State private var waveform = ListenWaveform()

  var body: some View {
    let active = player.playing && !player.loading && player.error == nil
      && !player.needsArticlePermission && !reduceMotion && scene == .active
    ZStack {
      LinearGradient.listenRadio
      if active {
        Canvas { context, size in
          let levels = waveform.levels
          let center = levels.count - 1
          let spacing = size.width / CGFloat(2 * center + 1)
          let width = min(5, spacing * 0.58)
          for index in -center...center {
            let distance = abs(index)
            let envelope = cos(.pi / 2 * Double(distance) / Double(center + 1))
            let height = width + 86 * levels[distance] * envelope
            let bar = CGRect(x: size.width / 2 + CGFloat(index) * spacing - width / 2,
                             y: (size.height - height) / 2, width: width, height: height)
            context.fill(Path(roundedRect: bar, cornerRadius: width / 2),
                         with: .color(.white.opacity(0.35 + 0.65 * envelope)))
          }
        }
        .padding(.horizontal, 22)
        .task(id: player.current?.key) {
          waveform = ListenWaveform()
          await player.meterBanner { waveform.append(decibels: $0) }
        }
      } else {
        Image(systemName: "waveform").font(.system(size: 58)).foregroundStyle(.white)
      }
    }
    .frame(maxWidth: .infinity).frame(height: 128)
    .clipShape(RoundedRectangle(cornerRadius: 24))
    .accessibilityHidden(true)
  }
}

private struct NarrationProgress: View {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.scenePhase) private var scene
  @Environment(\.colorScheme) private var scheme

  var body: some View {
    let blue = scheme == .dark ? Color(red: 0.40, green: 0.73, blue: 1)
      : Color(red: 0.02, green: 0.30, blue: 0.76)
    let highlight = scheme == .dark ? Color(red: 0.76, green: 0.90, blue: 1)
      : Color(red: 0.01, green: 0.44, blue: 0.87)
    let animated = !reduceMotion && scene == .active
    VStack(spacing: 8) {
      if animated { ProgressView().tint(blue).accessibilityHidden(true) }
      else { Image(systemName: "hourglass").foregroundStyle(blue).accessibilityHidden(true) }
      TimelineView(.animation(minimumInterval: 1.0 / 24, paused: !animated)) { timeline in
        let fraction = timeline.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 2.4) / 2.4
        let x = animated ? 2 * fraction - 0.5 : -0.5
        Text("Preparing the narration…")
          .font(.body.weight(.semibold))
          .multilineTextAlignment(.center)
          .foregroundStyle(LinearGradient(colors: [blue, highlight, blue],
            startPoint: UnitPoint(x: x - 0.34, y: 0.5), endPoint: UnitPoint(x: x + 0.34, y: 0.5)))
      }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("Preparing the narration")
  }
}
