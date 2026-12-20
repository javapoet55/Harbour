import SwiftUI

struct ListenMiniPlayer: View {
  @ObservedObject var player: ListenPlayer
  let expand: () -> Void
  var body: some View {
    if let t = player.current {
      HStack(spacing: 8) {
        Button(action: expand) {
          HStack {
            Image(systemName: "waveform").font(.title2)
            VStack(alignment: .leading) {
              Text(player.error ?? (player.loading ? "Preparing audio…" : player.needsArticlePermission ? "Allow OpenAI narration" : "Now playing")).font(
                .caption
              ).lineLimit(1)
              Text(t.title).font(.subheadline.bold()).lineLimit(1)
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
        .foregroundStyle(.white).background(Color.indigo)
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
            Image(systemName: "waveform").font(.system(size: 58)).foregroundStyle(.white).frame(
              maxWidth: .infinity, minHeight: 128
            ).background(
              LinearGradient(
                colors: [.indigo, .purple], startPoint: .topLeading, endPoint: .bottomTrailing),
              in: RoundedRectangle(cornerRadius: 24))
            Text(t.title).font(.title2.bold()).multilineTextAlignment(.center)
            if let notice = player.notice {
              Text(notice).font(.footnote).foregroundStyle(.secondary)
            }
            if player.needsArticlePermission {
              Text("Allow NexDo to send the text of this article and queued articles to OpenAI for narration? New audio uses voice minutes. Closing the player ends this permission.")
                .font(.subheadline)
              Button("Allow and listen") {
                player.allowArticleNarration()
              }.buttonStyle(.borderedProminent)
              Button("Not now") { player.close(); dismiss() }
            }
            if player.loading { ProgressView(t.mode == "article" ? "Preparing OpenAI narration…" : "Preparing audio…") }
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
        }.pickerStyle(.segmented)
      }
    }
  }
}
