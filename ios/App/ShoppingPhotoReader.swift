import Foundation
import Vision

/// The recognition request never contains the photo, camera metadata or shopping list.
struct ShoppingPhotoReader: Encodable, Sendable {
    let labels: [String]
    let text: [String]
    let consent: Bool

    static func read(_ jpeg: Data) async throws -> ShoppingPhotoReader {
        try await Task.detached(priority: .userInitiated) {
            let objects = VNClassifyImageRequest()
            let ocr = VNRecognizeTextRequest()
            ocr.recognitionLevel = .accurate
            ocr.usesLanguageCorrection = false
            ocr.automaticallyDetectsLanguage = true
            let handler = VNImageRequestHandler(data: jpeg, options: [:])
            // Either observation can be useful on its own (e.g. unpackaged produce).
            try? handler.perform([objects])
            try? handler.perform([ocr])
            let labels = (objects.results ?? [])
                .filter { $0.confidence >= 0.2 }
                .sorted { $0.confidence > $1.confidence }
                .prefix(6)
                .map { $0.identifier.replacingOccurrences(of: "_", with: " ") }
            let lines = (ocr.results ?? []).sorted { $0.boundingBox.height > $1.boundingBox.height }
            var text: [String] = []
            for line in lines {
                guard let candidate = line.topCandidates(1).first, candidate.confidence >= 0.5 else { continue }
                let value = candidate.string.trimmingCharacters(in: .whitespacesAndNewlines)
                // Omit contact details, URLs and long numeric identifiers.
                guard !value.isEmpty, value.utf16.count <= 160, !text.contains(value),
                      value.rangeOfCharacter(from: .controlCharacters) == nil,
                      value.range(of: #"(?i)@|https?://|www\.|(?:\d[\s().-]*){7}"#, options: .regularExpression) == nil
                else { continue }
                text.append(value)
                if text.count == 16 { break }
            }
            guard !labels.isEmpty || !text.isEmpty else {
                throw APIError.server(422, "No clear product found. Try a closer photo of the item or its label, or enter details manually.")
            }
            return ShoppingPhotoReader(labels: labels, text: text, consent: true)
        }.value
    }
}
