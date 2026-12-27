import Foundation
import ImageIO
import SQLite3
import UniformTypeIdentifiers

/// Item photos are primarily displayed at 70–90 points. Allow room for 3x
/// displays, reducing quality before resolution for unusually busy photos.
enum ShoppingItemImage {
  static let maxEdge = 320
  static let maxBytes = 20_000

  static func jpeg(_ source: CGImage) -> Data? {
    for (edge, qualities) in [(maxEdge, [0.74, 0.60, 0.48]), (240, [0.58, 0.44]), (192, [0.48])] {
      let ratio = min(1, Double(edge) / Double(max(source.width, source.height)))
      let width = max(1, Int((Double(source.width) * ratio).rounded()))
      let height = max(1, Int((Double(source.height) * ratio).rounded()))
      guard
        let canvas = CGContext(
          data: nil, width: width, height: height, bitsPerComponent: 8,
          bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
          bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
      else { return nil }
      let rect = CGRect(x: 0, y: 0, width: width, height: height)
      canvas.setFillColor(gray: 1, alpha: 1)
      canvas.fill(rect)
      canvas.interpolationQuality = .high
      canvas.draw(source, in: rect)
      guard let flat = canvas.makeImage() else { return nil }
      for quality in qualities {
        let data = NSMutableData()
        guard
          let target = CGImageDestinationCreateWithData(
            data, UTType.jpeg.identifier as CFString, 1, nil)
        else { return nil }
        CGImageDestinationAddImage(
          target, flat, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
        if CGImageDestinationFinalize(target), data.length <= maxBytes { return data as Data }
      }
    }
    return nil
  }

  // Older synced items can be larger. Only shrink the local copy and never
  // re-encode an already compact JPEG on subsequent cart updates.
  static func forCache(_ data: Data) -> Data? {
    guard data.count > maxBytes else { return data }
    guard let source = CGImageSourceCreateWithData(data as CFData, nil),
      let image = CGImageSourceCreateThumbnailAtIndex(
        source, 0,
        [
          kCGImageSourceCreateThumbnailFromImageAlways: true,
          kCGImageSourceThumbnailMaxPixelSize: maxEdge,
          kCGImageSourceCreateThumbnailWithTransform: true,
        ] as CFDictionary)
    else { return nil }
    return jpeg(image)
  }
}

/// A separate protected database beside each account's active-list snapshot.
/// Never put blobs in cart edits. Prune removed photos and completed owner lists.
struct ShoppingPhotoCache: Sendable {
  let url: URL
  private static let queue = DispatchQueue(label: "com.nexdo.shopping.photos", qos: .utility)

  func update(_ lists: [GroceryList], writePhotos: Bool = true) {
    Self.queue.async {
      database { db in
        guard sqlite3_exec(db, "BEGIN IMMEDIATE", nil, nil, nil) == SQLITE_OK else { return }
        var keys = Set<String>()
        for list in lists
        where list.completedAt == nil && (list.role == nil || list.role == "owner") {
          for item in list.items {
            guard let ref = item.imageRef else { continue }
            let key = list.id + "/" + ref
            keys.insert(key)
            guard writePhotos, let photo = item.imageData, photo.utf8.count <= 2_000_000,
              let data = Data(base64Encoded: photo), !data.isEmpty,
              let bytes = ShoppingItemImage.forCache(data)
            else { continue }
            statement(
              db,
              """
              INSERT INTO photos (id, data) VALUES (?, ?)
              ON CONFLICT(id) DO UPDATE SET data=excluded.data WHERE data != excluded.data
              """, [key], blob: bytes
            ) { _ in }
          }
        }
        var expired = [String]()
        statement(db, "SELECT id FROM photos") { row in
          let key = String(cString: sqlite3_column_text(row, 0))
          if !keys.contains(key) { expired.append(key) }
        }
        for key in expired { statement(db, "DELETE FROM photos WHERE id=?", [key]) { _ in } }
        sqlite3_exec(db, "COMMIT", nil, nil, nil)
      }
    }
  }

  func read(_ list: GroceryList) async -> [String: String] {
    guard list.completedAt == nil, list.role == nil || list.role == "owner" else { return [:] }
    return await withCheckedContinuation { continuation in
      Self.queue.async {
        var photos = [String: String]()
        database { db in
          for ref in list.items.compactMap(\.imageRef) {
            statement(db, "SELECT data FROM photos WHERE id=?", [list.id + "/" + ref]) { row in
              if sqlite3_column_type(row, 0) == SQLITE_BLOB, let raw = sqlite3_column_blob(row, 0) {
                let data = Data(bytes: raw, count: Int(sqlite3_column_bytes(row, 0)))
                photos[ref] = data.base64EncodedString()
              } else if let text = sqlite3_column_text(row, 0) {
                // Older cache rows are Base64 strings until replaced.
                photos[ref] = String(cString: text)
              }
            }
          }
        }
        continuation.resume(returning: photos)
      }
    }
  }

  private func database(_ work: (OpaquePointer) -> Void) {
    var handle: OpaquePointer?
    defer { sqlite3_close(handle) }
    guard sqlite3_open(url.path, &handle) == SQLITE_OK, let db = handle else { return }
    try? FileManager.default.setAttributes(
      [.protectionKey: FileProtectionType.complete], ofItemAtPath: url.path)
    var local = url
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try? local.setResourceValues(values)
    sqlite3_exec(db, "PRAGMA auto_vacuum=FULL", nil, nil, nil)
    sqlite3_exec(db, "PRAGMA max_page_count=8192", nil, nil, nil)
    guard
      sqlite3_exec(
        db, "CREATE TABLE IF NOT EXISTS photos(id TEXT PRIMARY KEY, data BLOB NOT NULL)", nil, nil,
        nil) == SQLITE_OK
    else { return }
    work(db)
  }

  private func statement(
    _ db: OpaquePointer, _ sql: String, _ args: [String] = [], blob: Data? = nil,
    row: (OpaquePointer) -> Void
  ) {
    var handle: OpaquePointer?
    guard sqlite3_prepare_v2(db, sql, -1, &handle, nil) == SQLITE_OK, let stmt = handle else {
      return
    }
    defer { sqlite3_finalize(stmt) }
    for (index, value) in args.enumerated() {
      sqlite3_bind_text(
        stmt, Int32(index + 1), value, -1, unsafeBitCast(-1, to: sqlite3_destructor_type.self))
    }
    if let blob {
      let result = blob.withUnsafeBytes { bytes in
        sqlite3_bind_blob(
          stmt, Int32(args.count + 1), bytes.baseAddress, Int32(bytes.count),
          unsafeBitCast(-1, to: sqlite3_destructor_type.self))
      }
      guard result == SQLITE_OK else { return }
    }
    while sqlite3_step(stmt) == SQLITE_ROW { row(stmt) }
  }
}
