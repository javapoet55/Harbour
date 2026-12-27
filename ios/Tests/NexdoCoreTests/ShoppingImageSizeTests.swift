import Foundation
import ImageIO
import Testing
@testable import NexdoCore

@Test func shoppingPhotosLimitBytesAndPixelsWithoutUpscaling() throws {
    for (width, height) in [(48, 32), (1200, 900), (900, 1200)] {
        // Repeatable high-detail pixels exercise the size fallback.
        var state: UInt32 = 42
        let pixels = Data((0..<(width * height * 4)).map { _ -> UInt8 in
            state = state &* 1664525 &+ 1013904223
            return UInt8(state >> 24)
        })
        let provider = try #require(CGDataProvider(data: pixels as CFData))
        let input = try #require(CGImage(width: width, height: height, bitsPerComponent: 8,
          bitsPerPixel: 32, bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(),
          bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue),
          provider: provider, decode: nil, shouldInterpolate: true, intent: .defaultIntent))
        let encoded = try #require(ShoppingItemImage.jpeg(input))
        #expect(encoded.count <= 20_000)
        #expect(encoded.base64EncodedString().hasPrefix("/9j/"))
        #expect(ShoppingItemImage.forCache(encoded) == encoded)
        let source = try #require(CGImageSourceCreateWithData(encoded as CFData, nil))
        let image = try #require(CGImageSourceCreateImageAtIndex(source, 0, nil))
        #expect(image.width <= min(320, width))
        #expect(image.height <= min(320, height))
        #expect(abs(Double(image.width) / Double(image.height) - Double(width) / Double(height)) < 0.01)
    }
}

@Test func shoppingOfflineCacheCompactsOversizedPhotosAndPreservesCloudReference() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    let source = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("Media.xcassets/instore-bag.imageset/art.png")
    let original = try Data(contentsOf: source)
    #expect(original.count > 20_000)
    let list = try JSONDecoder().decode(GroceryList.self, from: Data(#"""
    {"id":"list","title":"Groceries","date":"2026-12-26","timeZone":"UTC","weekly":false,"revision":1,
    "items":[{"id":"a","name":"A","category":"Other","quantity":"1","size":"","notes":"","checked":false,"imageRef":"a"}]}
    """#.utf8))
    let cache = ShoppingPhotoCache(url: directory.appendingPathComponent("owner.sqlite"))
    let live = list.withPhotos(["a":original.base64EncodedString()])
    cache.update([live])
    let saved = await cache.read(list)
    let text = try #require(saved["a"])
    let bytes = try #require(Data(base64Encoded: text))
    #expect(text.hasPrefix("/9j/"))
    #expect(bytes.count <= 20_000)
    #expect(live.photos["a"] == original.base64EncodedString())
    let restored = list.withPhotos(saved)
    #expect(restored.items[0].imageRef == "a")
    let payload = try JSONEncoder().encode(restored)
    #expect(!String(decoding: payload, as: UTF8.self).contains(text))
}
