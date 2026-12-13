import ExpoModulesCore
import ImageIO
import Vision

/// Apple's on-device text recognition (the Vision framework) for the shelf scan: reads the text
/// of a photo before it is sent, so the vision model gets exact spellings and the app can tell
/// at once whether the titles are big enough. Same passes as scripts/eval-scan/ocr/apple-ocr.swift.
public class TextRecognitionModule: Module {
  public func definition() -> ModuleDefinition {
    Name("TextRecognition")

    // Runs off the main thread (async functions run on the module's queue).
    AsyncFunction("recognize") { (uri: URL) -> [String: Any] in
      try TextRecognizer.recognize(url: uri)
    }
  }
}

enum TextRecognizer {
  /// Longest side the photo is read at: enough for spine text, bounded memory on 48 MP photos.
  static let maxSide = 4096
  /// Most lines returned (packages/shared OCR_MAX_LINES).
  static let maxLines = 400
  /// Longest text returned (packages/shared OCR_MAX_TEXT_LENGTH).
  static let maxTextLength = 200

  struct Failure: Error, CustomStringConvertible {
    let description: String
  }

  /// `{ width, height, lines: [{ text, confidence, box: [x, y, w, h] }] }`, the size and the boxes
  /// in the upright photo (EXIF orientation applied), boxes in fractions, origin top left.
  static func recognize(url: URL) throws -> [String: Any] {
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else {
      throw Failure(description: "cannot read \(url.lastPathComponent)")
    }
    // The thumbnail API applies the EXIF orientation: the image comes out upright.
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: maxSide,
    ]
    guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {
      throw Failure(description: "cannot decode \(url.lastPathComponent)")
    }

    var lines: [[String: Any]] = []
    var seen: [(text: String, x: Double, y: Double)] = []
    // Upright, then a quarter turn each way, so vertical spines are read too.
    for (quarter, orientation) in [(0, CGImagePropertyOrientation.up), (1, .right), (-1, .left)] {
      let request = VNRecognizeTextRequest()
      request.recognitionLevel = .accurate
      request.recognitionLanguages = ["fr-FR", "en-US"]
      request.usesLanguageCorrection = false
      try VNImageRequestHandler(cgImage: image, orientation: orientation).perform([request])
      for observation in request.results ?? [] {
        guard let top = observation.topCandidates(1).first, top.confidence >= 0.3 else { continue }
        let text = String(top.string.trimmingCharacters(in: .whitespacesAndNewlines).prefix(maxTextLength))
        guard text.count >= 2 else { continue }
        // Vision's box: origin bottom left, in the frame it was shown. To origin top left, then
        // back to the upright frame.
        let b = observation.boundingBox
        var (x, y, w, h) = (Double(b.minX), Double(1 - b.maxY), Double(b.width), Double(b.height))
        if quarter == 1 { (x, y, w, h) = (y, 1 - x - w, h, w) }
        if quarter == -1 { (x, y, w, h) = (1 - y - h, x, h, w) }
        // Clip to the photo.
        let left = min(max(x, 0), 1), topEdge = min(max(y, 0), 1)
        let right = min(max(x + w, 0), 1), bottom = min(max(y + h, 0), 1)
        guard right - left > 0.0005, bottom - topEdge > 0.0005 else { continue }
        let cx = (left + right) / 2, cy = (topEdge + bottom) / 2
        let key = text.lowercased()
        if seen.contains(where: { $0.text == key && abs($0.x - cx) < 0.02 && abs($0.y - cy) < 0.02 }) {
          continue
        }
        seen.append((key, cx, cy))
        let round = { (value: Double) in (value * 1000).rounded(.down) / 1000 }
        lines.append([
          "text": text,
          "confidence": (Double(top.confidence) * 100).rounded() / 100,
          "box": [round(left), round(topEdge), max(round(right - left), 0.001), max(round(bottom - topEdge), 0.001)],
        ])
        if lines.count >= maxLines { break }
      }
      if lines.count >= maxLines { break }
    }
    return ["width": image.width, "height": image.height, "lines": lines]
  }
}
