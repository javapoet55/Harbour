import Foundation
import Testing
@testable import NexdoCore

private func story(_ id:String, _ category:String="ai", restricted:Bool=false) -> ListenStory {
    ListenStory(id:id,title:"Topic \(id)",publisher:"News",url:"https://example.com/"+id,kind:"article",language:"English",category:category,publishedAt:"2026-12-19",aiRestricted:restricted)
}

@Test func listenMixRespectsRestrictionsAndReplay() {
    let stories=(1...8).map{story(String($0))}
    let rows=[story("x",restricted:true),story("y","india")]+stories
    var catalog=ListenCatalog(owner:"a",feeds:[.init(category:"ai",items:rows,views:nil,day:nil),.init(category:"tech",items:[story("1"),story("t","tech")],views:nil,day:nil)],interests:["ai","tech"],language:"Any language",saved:[],dailyMix:nil,radioProfile:nil,votes:nil,trending:nil)
    var p=ListenProfile(topics:catalog.interests,language:"English")
    p.count=8
    let result=catalog.lineup(p)
    #expect(result.count==5)
    #expect(result.allSatisfy { $0.eligible })
    #expect(Set(result.map(\.id)).count==5)
    #expect(catalog.lineup(p,calendar:["8"]).first?.id=="8")
    catalog.dailyMix=[story("fixed")]
    #expect(catalog.lineup(p).map(\.id)==["fixed"])
    p.daily=false
    p.format="article"
    #expect(catalog.lineup(p).count==8)
    #expect(catalog.lineup(p).allSatisfy { $0.eligible })
    p.blocked="News"
    #expect(catalog.lineup(p).isEmpty)
}

@Test func listenProfileSharingExcludesPrivateFields() throws {
    var p=ListenProfile(topics:["ai"],language:"Tamil")
    p.role="Private";p.regions="Hidden"
    #expect(!p.share.contains("Private"))
    #expect(!p.share.contains("Hidden"))
    var q=ListenProfile(topics:["world"],language:"English")
    try q.apply(p.share)
    #expect(q.language=="Tamil" && q.topics==["ai"])
    #expect(throws:APIError.self){try q.apply("NEXDO1:{}")}
}
@Test func listenSafeSourcesAndMultipart() throws {
    #expect(ListenStory.link("javascript:alert(1)")==nil)
    #expect(ListenStory.link("https://user:pass@example.com")==nil)
    var u=ListenUpload()
    u.url="https://example.org/article"
    let body=String(decoding:try u.payload(boundary:"test"),as:UTF8.self)
    #expect(body.contains("name=\"url\""))
    #expect(body.hasSuffix("--test--\r\n"))
    #expect(body.contains(u.requestId.uuidString))
    u.pdf=Data("%PDF-1.4".utf8)
    let pdf=String(decoding:try u.payload(boundary:"test"),as:UTF8.self)
    #expect(!pdf.contains("name=\"url\""))
    #expect(pdf.contains("application/pdf"))
    u.pdf=Data(repeating:0,count:4194305)
    #expect(throws:APIError.self){try u.payload(boundary:"test")}
}
@Test func listenDecodesServerViewsAndTranscripts() throws {
    let json=#"{"owner":"a","interests":["ai"],"language":"English","saved":[],"feeds":[{"category":"ai","items":[],"views":{"Latest":[{"id":"1","title":"News","publisher":"Source","url":"https://example.org","kind":"article","language":"English","category":"ai","publishedAt":"2026-12-19"}]}}]}"#
    let feed=try JSONDecoder().decode(ListenCatalog.self,from:Data(json.utf8))
    #expect(feed.picks("ai","Latest").first?.id=="1")
    #expect(feed.picks("ai","Listen Only").isEmpty)
    let e=ListenEpisode(id:"e",title:"Example",language:"English",format:"Two-host podcast",sourceUrl:nil,position:0,parts:[.init(ready:false,words:"Welcome",speaker:"A",page:3)])
    #expect(!e.ready)
    #expect(e.transcript.contains("p. 3"))
}

@Test func listenListingFilterKeepsOriginalSlot() {
    func page(_ name: String, _ path: String) -> ListenStory {
        ListenStory(id: path, title: name, publisher: "Example", url: "https://example.org/" + path,
          kind: "article", language: "English", category: "ai", publishedAt: "2026-12-19")
    }
    let fixed = [page("Research articles","nature/list"),story("a"),
        page("Stories by Michael Carroll","people/m"),page("Jane","authors/jane"),story("b")]
    var feed = ListenCatalog(owner: "a", feeds: [.init(category:"ai",items:fixed,views:nil,day:nil)],
        interests: ["ai"], language: "English", saved: [], dailyMix:nil, radioProfile:nil, votes:nil, trending:nil)
    let profile = ListenProfile(topics: ["ai"], language: "English")
    #expect(feed.lineup(profile).map(\.id) == ["a","b"])
    feed.dailyMix = fixed
    let rows = feed.lineup(profile)
    #expect(rows.map(\.id) == ["a","b"])
    #expect(feed.recordingSlots(for: rows).firstIndex(of: "b") == 4)
    #expect(page("Research articles are changing","articles/new-research").isStoryPage)
}

@Test func listenHeadlineOnlyForAuthorizedFallback() {
    func result(_ status: Int, _ reason: String, _ owner: String = "me") -> ListenRecording? {
        let data = Data(#"{"owner":"me","text":"A screened headline","fallback":"\#(reason)"}"#.utf8)
        return ListenRecording.recovery(status: status, data: data, owner: owner)
    }
    #expect(result(502, "failed")?.text == "A screened headline")
    #expect(result(409, "busy") != nil)
    #expect(result(409, "exhausted") != nil)
    #expect(result(409, "failed") == nil)
    #expect(result(403, "failed") == nil)
    #expect(result(502, "failed", "other") == nil)
    #expect(result(502, "unknown") == nil)
    #expect(ListenPlayback.skipSeconds == 15)
}

private actor Attempts {
    var count = 0
    func read(_ failUntil: Int) throws -> Int {
        count += 1
        if count <= failUntil { throw URLError(.networkConnectionLost) }
        return count
    }
}
@Test func listenRetryBoundedAndCancellable() async throws {
    let counter = Attempts()
    let result = try await ListenPlayback.retry(delays: [.zero,.zero]) { try await counter.read(2) }
    #expect(result == 3)
    let offline = Attempts()
    await #expect(throws: URLError.self) {
        try await ListenPlayback.retry(delays: [.zero, .zero]) { try await offline.read(10) }
    }
    #expect(await offline.count == 3)
    #expect(!ListenPlayback.transient(APIError.server(403, "Denied")))
    #expect(!ListenPlayback.transient(APIError.response(429)))
    #expect(!ListenPlayback.transient(URLError(.cancelled)))
    #expect(!ListenPlayback.transient(APIError.signedOut))
}

@Test func listenInterestNormalizesInputs() throws {
    let item = try ListenInterest.make(name: "  Space   flight ", websites: "www.NASA.gov/news/\nyoutube.com",
      terms: " Artemis ,  Lunar   lander\nSpaceX", others: [])
    #expect(item.id == "custom:Space flight")
    #expect(item.urls == ["https://nasa.gov/news", "https://youtube.com"])
    #expect(item.keywords == ["Artemis", "Lunar lander", "SpaceX"])
    #expect(try JSONDecoder().decode(ListenInterest.self, from: JSONEncoder().encode(item)) == item)
    #expect(try ListenInterest.make(name:"Robotics",websites:"",terms:"",others:[]).hasFilters == false)
}
@Test func listenInterestRejectsDuplicatesInvalidSitesAndSixthSlot() throws {
    let existing = (1...5).map { "custom:Interest \($0)" }
    for label in ["Business","AI","interest 1","www.site.com","A"] {
        #expect(throws: APIError.self) { try ListenInterest.make(name:label,websites:"",terms:"",others:[existing[0]]) }
    }
    #expect(throws: APIError.self) { try ListenInterest.make(name:"Tools",websites:"",terms:"",others:existing) }
    for site in ["localhost","https://user:pass@site.com","127.0.0.1","http://test.com?token=a","file:///test",
                 "site.com\nhttps://www.site.com", (1...11).map { "site\($0).com" }.joined(separator: "\n")] {
        #expect(throws: APIError.self) { try ListenInterest.make(name:"Tools",websites:site,terms:"",others:[]) }
    }
    #expect(throws: APIError.self) { try ListenInterest.make(name:"Tools",websites:"",terms:"AI, ai",others:[]) }
}
@Test func listenInterestDecodesNewAndLegacyFeeds() throws {
    let legacy = #"{"owner":"a","feeds":[],"saved":[],"interests":["ai"],"language":"English"}"#
    #expect(try JSONDecoder().decode(ListenCatalog.self, from: Data(legacy.utf8)).interestSources == nil)
    let current = #"{"owner":"a","feeds":[],"saved":[],"interests":["custom:Robotics"],"language":"English","interestSources":[{"id":"custom:Robotics","keywords":["grippers"],"urls":[]}]}"#
    #expect(try JSONDecoder().decode(ListenCatalog.self, from: Data(current.utf8)).interestSources?.first?.keywords == ["grippers"])
}

@Test func listenInterestSuggestionsRespectExistingDraftAndLimits() throws {
    let draft = try ListenInterest.make(name: "Pro basketball", websites: "www.espn.com", terms: "Chicago Bulls", others: [])
    let sites = draft.choices(["https://ESPN.com/", "nba.com", "www.nba.com", "localhost", "test.local"], for: .websites)
    #expect(sites == ["nba.com"])
    #expect(draft.choices(["chicago   bulls","NBA","nba","a,b","bad.org"], for: .keywords) == ["NBA"])
    #expect(draft.existing(.keywords) == ["Chicago Bulls"])
    #expect(draft.existing(.websites) == ["espn.com"])
    let hosts = (1...12).map { "news\($0).com" }
    let selected = draft.choices(hosts, for: .websites)
    #expect(selected.count == 10)
    let full = try ListenInterest.make(name:"Space flight", websites:selected.joined(separator:"\n"),
      terms:(1...10).map { "term\($0)" }.joined(separator:", "), others:[])
    #expect(full.urls.count == 10 && full.keywords.count == 10 && ListenInterest.limit == 5)
}

@Test func listenRetiredTopicNeverReturnsToDailyPicksOrRadio() throws {
    #expect(!ListenCatalog.topics.contains("india"))
    #expect(ListenCatalog.label("business") == "Business")
    let data = #"{"owner":"a","feeds":[],"saved":[],"interests":["india","sports","custom:Space"],"language":"English"}"#
    var catalog = try JSONDecoder().decode(ListenCatalog.self, from: Data(data.utf8))
    catalog.radioProfile = ListenProfile(topics: ["india", "science"], language: "English")
    catalog.removeRetiredTopics()
    #expect(catalog.interests == ["sports", "custom:Space"])
    #expect(catalog.radioProfile?.topics == ["science"])
    catalog.interests = ["india"]
    catalog.removeRetiredTopics()
    #expect(catalog.interests == ["ai", "business", "tech"])
}

@Test func listenSaveMixOnlyWhenChanged() {
    let saved = ListenProfile(topics: ["ai"], language: "English")
    var draft = saved
    draft.mode = "Driving"
    #expect(draft.effectiveMix != saved.effectiveMix)
    draft.mode = "Everyday"
    draft.daily = true
    draft.format = "headline"
    draft.count = 5
    #expect(draft.effectiveMix == saved.effectiveMix)
    draft.daily = false
    #expect(draft.effectiveMix != saved.effectiveMix)
}

@Test func listenLineupLabelsKeepOriginalAndMatchArtwork() {
    let item = story("best tech gifts for travel fans — from headphones to cameras")
    #expect(item.compactTitle == "Topic best tech gifts for travel fans")
    #expect(item.title.hasSuffix("cameras"))
    #expect(item.lineupTile == 4)
    #expect(story("talk to your doctor").lineupTile == 5)
    #expect(story("Dune and AI").lineupTile == 7)
    #expect(story("OpenAI").lineupTile == 0)
}

@Test func listenHeadlineRejectsChangedClaims() {
    let whoop = story("Whoop wants its AI agent to talk to your doctor – here’s how")
    #expect(!whoop.acceptsHeadline("Whoop will integrate AI with telehealth."))
    #expect(!whoop.acceptsHeadline("Whoop AI agent to talk to doctor"))
    #expect(whoop.acceptsHeadline("Whoop wants AI to talk to your doctor"))
    #expect(!story("Plan may not reach 10 cities").acceptsHeadline("Plan may reach 10 cities"))
}

@Test func listenMergedDailyTopicsPreserveSubscriptions() {
    var c = ListenCatalog(owner:"a",feeds:[
        .init(category:"ai",items:[story("1"),story("2")],views:nil,day:nil),
        .init(category:"tech",items:[story("1","tech"),story("3","tech")],views:nil,day:nil)
    ],interests:["tech","business","ai"],language:"Any language",saved:[story("4")],dailyMix:nil,radioProfile:nil,votes:nil,trending:nil)
    #expect(c.dailyTopics == ["tech","money"])
    #expect(c.dailyPicks("tech","For You").map(\.id) == ["1","3","2"])
    #expect(c.dailyPicks("tech","Saved").map(\.id) == ["4"])
    #expect(c.interests == ["tech","business","ai"])
    for source in ["ai","tech"] {
        c.interests = [source]
        #expect(c.dailyTopics == [source,"money"])
        #expect(c.dailySources(source) == [source])
        #expect(ListenCatalog.dailyLabel(source) == "AI & Technology")
    }
}

@Test func listenMoneyAfterMergingAIAndHidingBusiness() {
    let interests = ["ai","business","tech","startups","markets","custom:Pro basketball"]
    let c = ListenCatalog(owner:"a",feeds:[
        .init(category:"markets",items:[story("finance","markets")],views:nil,day:nil)
    ],interests:interests,language:"Any language",saved:[story("bookmark")],dailyMix:nil,radioProfile:nil,votes:nil,trending:nil)
    #expect(c.dailyTopics == ["ai","money","startups","markets","custom:Pro basketball"])
    #expect(ListenCatalog.dailyLabel(c.dailyTopics[1]) == "Money & Finance")
    #expect(ListenCatalog.dailyLabel("markets") == "Stock Market")
    #expect(c.dailyPicks("money","For You").map(\.id) == ["finance"])
    #expect(c.dailyPicks("money","Saved").map(\.id) == ["bookmark"])
    #expect(c.interests == interests)
}

@Test func listenEntertainmentAndNewsAreVideoOnly() {
    let interests = ["ai","business","tech","startups","custom:Pro basketball"]
    var c = ListenCatalog(owner:"a",feeds:[],interests:interests,language:"English",saved:[],dailyMix:nil,radioProfile:nil,votes:nil,trending:nil)
    #expect(c.videoTopics == ["ai","money","entertainment","news","startups","custom:Pro basketball"])
    #expect(ListenCatalog.dailyLabel(c.videoTopics[2]) == "Entertainment")
    #expect(!c.dailyTopics.contains("entertainment"))
    #expect(ListenCatalog.dailyLabel(c.videoTopics[3]) == "News")
    #expect(!c.dailyTopics.contains("news"))
    #expect(c.interests == interests)
    c.interests = ["ai","tech","startups","health"]
    #expect(c.dailyTopics == ["ai","startups","money","health"])
    #expect(c.videoTopics == ["ai","startups","money","entertainment","news","health"])
    c.interests = ["ai"]
    #expect(c.videoTopics == ["ai","money","entertainment","news"])
}
