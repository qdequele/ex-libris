// Apple's on-device text recognition (Vision, the engine of iOS) on one photo, for eval:scan.
// Usage: apple-ocr <photo>. Prints a JSON array of lines, each {text, confidence, box}, box being
// [x, y, width, height] in fractions of the upright photo (EXIF orientation applied), origin top
// left. Three passes, upright and a quarter turn each way, so vertical spines are read too; the
// same text at the same place is kept once.
import Foundation
import ImageIO
import Vision

guard CommandLine.arguments.count == 2 else {
  FileHandle.standardError.write("usage: apple-ocr <photo>\n".data(using: .utf8)!)
  exit(2)
}
let url = URL(fileURLWithPath: CommandLine.arguments[1])
guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
  let image = CGImageSourceCreateImageAtIndex(source, 0, nil)
else {
  FileHandle.standardError.write("cannot read \(url.path)\n".data(using: .utf8)!)
  exit(1)
}
let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
let exif = (properties?[kCGImagePropertyOrientation] as? UInt32) ?? 1
let base = CGImagePropertyOrientation(rawValue: exif) ?? .up

/// The orientation that shows Vision the upright photo turned by `quarter` quarter turns
/// (+1 clockwise, -1 counter-clockwise).
func turned(_ orientation: CGImagePropertyOrientation, _ quarter: Int) -> CGImagePropertyOrientation {
  let order: [CGImagePropertyOrientation] = [.up, .right, .down, .left]
  let index = order.firstIndex(of: orientation) ?? 0
  return order[((index + quarter) % 4 + 4) % 4]
}

var lines: [[String: Any]] = []
var seen: [(text: String, x: Double, y: Double)] = []
for quarter in [0, 1, -1] {
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate
  request.recognitionLanguages = ["fr-FR", "en-US"]
  request.usesLanguageCorrection = false
  do {
    try VNImageRequestHandler(cgImage: image, orientation: turned(base, quarter)).perform([request])
  } catch {
    FileHandle.standardError.write("recognition failed: \(error)\n".data(using: .utf8)!)
    exit(1)
  }
  for observation in request.results ?? [] {
    guard let top = observation.topCandidates(1).first, top.confidence >= 0.3,
      top.string.count >= 2
    else { continue }
    // Vision's box: origin bottom left, in the frame it was shown. To origin top left first,
    // then back to the upright frame.
    let b = observation.boundingBox
    var (x, y, w, h) = (Double(b.minX), Double(1 - b.maxY), Double(b.width), Double(b.height))
    if quarter == 1 { (x, y, w, h) = (y, 1 - x - w, h, w) }
    if quarter == -1 { (x, y, w, h) = (1 - y - h, x, h, w) }
    let text = top.string.lowercased()
    let cx = x + w / 2
    let cy = y + h / 2
    if seen.contains(where: { $0.text == text && abs($0.x - cx) < 0.02 && abs($0.y - cy) < 0.02 }) {
      continue
    }
    seen.append((text, cx, cy))
    lines.append([
      "text": top.string,
      "confidence": (Double(top.confidence) * 100).rounded() / 100,
      "box": [x, y, w, h].map { ($0 * 1000).rounded() / 1000 },
    ])
  }
}
let data = try JSONSerialization.data(withJSONObject: lines)
print(String(data: data, encoding: .utf8)!)
