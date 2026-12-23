import Foundation
import Testing
@testable import NexdoCore

private func pick(_ id: String, kind: String = "article", restricted: Bool = false,
                  category: String = "ai", day: String = "2026-12-23") -> ListenStory {
  ListenStory(id: id, title: id, publisher: "Daily", url: "https://example.org/" + id,
              kind: kind, language: "English", category: category, publishedAt: day,
              aiRestricted: restricted)
}

@Test func stationShelfPreservesLibrarySelectionAndFindsAvailableContent() {
  let data = ListenStationData(owner: "test", groups: ["agents": [pick("One")]], saved: ["weekly"])
  #expect(data.shelfSelection(nil).id == "agents")
  #expect(data.shelfSelection("removed").id == "agents")
  #expect(data.shelfSelection("weekly").name == "Weekly AI Roundup")
  #expect(data.playableArticles(in: "weekly").isEmpty)
  #expect(ListenStationData(owner: "test", groups: [:], saved: []).shelfSelection(nil).id == "morning")
  #expect(ListenStationData.names.count == 10)
}

@Test func stationShelfPlayAllKeepsOrderAndSkipsRestrictedAndExternalStories() {
  let rows = [pick("B"), pick("C", kind: "audio"), pick("D", restricted: true),
              pick("E", category: "india"), pick("F", kind: "video"), pick("A")]
  let data = ListenStationData(owner: "test", groups: ["morning": rows], saved: [])
  #expect(data.playableArticles(in: "morning").map(\.id) == ["B", "A"])
  #expect(data.groups["morning"]?.count == 6)
}

@Test func stationShelfDisplaysPublisherDayWithoutTimezoneShift() throws {
  var calendar = Calendar(identifier: .gregorian)
  calendar.timeZone = try #require(TimeZone(identifier: "America/Los_Angeles"))
  let now = try #require(calendar.date(from: DateComponents(year: 2026, month: 12, day: 23, hour: 23)))
  #expect(pick("A").stationDate(now: now, calendar: calendar) == "Today")
  #expect(pick("B", day: "2026-12-22").stationDate(now: now, calendar: calendar) == "Yesterday")
  #expect(pick("C", day: "Unknown").stationDate(now: now, calendar: calendar) == "Unknown")
  #expect(pick("Global shares rise").lineupTile == 10)
  #expect(pick("New AI agents").lineupTile == 13)
}
