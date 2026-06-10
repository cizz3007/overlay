import AppKit
import CoreGraphics
import Foundation
import ScreenCaptureKit

struct HelperError: Error, CustomStringConvertible {
  let message: String

  var description: String {
    message
  }
}

struct Region: Codable {
  let x: Int
  let y: Int
  let width: Int
  let height: Int
}

struct DisplayPayload: Codable {
  let id: String
  let name: String
  let left: Int
  let top: Int
  let width: Int
  let height: Int
  let rotation: Int
  let isPrimary: Bool
  let scaleX: Double
  let scaleY: Double
}

struct StatusResponse: Encodable {
  let ok: Bool
}

struct ErrorResponse: Encodable {
  let ok: Bool
  let error: String
}

struct DisplayResponse: Encodable {
  let ok: Bool
  let displays: [DisplayPayload]
}

struct CaptureResponse: Encodable {
  let ok: Bool
  let width: Int
  let height: Int
  let stride: Int
  let pixelFormat: String
  let data: String
}

func writeJson<T: Encodable>(_ payload: T) throws {
  let encoder = JSONEncoder()
  encoder.outputFormatting = [.sortedKeys]
  let data = try encoder.encode(payload)
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write(Data([0x0a]))
}

func fail(_ error: Error) {
  let message = String(describing: error)
  do {
    try writeJson(ErrorResponse(ok: false, error: message))
  } catch {
    fputs("{\"ok\":false,\"error\":\"json encoding failed\"}\n", stderr)
  }
}

func decodePayload<T: Decodable>(_ type: T.Type, from argument: String?) throws -> T {
  let data = Data((argument ?? "{}").utf8)
  return try JSONDecoder().decode(type, from: data)
}

func shareableContent() async throws -> SCShareableContent {
  try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
}

func displayPayload(for display: SCDisplay) -> DisplayPayload {
  let frame = display.frame
  let frameWidth = max(1.0, frame.width)
  let frameHeight = max(1.0, frame.height)
  let scaleX = Double(display.width) / Double(frameWidth)
  let scaleY = Double(display.height) / Double(frameHeight)
  let left = Int((Double(frame.minX) * scaleX).rounded())
  let top = Int((Double(frame.minY) * scaleY).rounded())

  return DisplayPayload(
    id: String(display.displayID),
    name: "Display \(display.displayID)",
    left: left,
    top: top,
    width: Int(display.width),
    height: Int(display.height),
    rotation: 0,
    isPrimary: display.displayID == CGMainDisplayID(),
    scaleX: scaleX,
    scaleY: scaleY
  )
}

func displayContains(_ region: Region, display: DisplayPayload) -> Bool {
  region.x >= display.left &&
    region.y >= display.top &&
    region.x + region.width <= display.left + display.width &&
    region.y + region.height <= display.top + display.height
}

func chooseDisplay(for region: Region, from displays: [SCDisplay]) throws -> SCDisplay {
  if let exact = displays.first(where: { displayContains(region, display: displayPayload(for: $0)) }) {
    return exact
  }

  let regionCenterX = region.x + region.width / 2
  let regionCenterY = region.y + region.height / 2
  if let nearest = displays.min(by: { left, right in
    let leftPayload = displayPayload(for: left)
    let rightPayload = displayPayload(for: right)
    let leftCenterX = leftPayload.left + leftPayload.width / 2
    let leftCenterY = leftPayload.top + leftPayload.height / 2
    let rightCenterX = rightPayload.left + rightPayload.width / 2
    let rightCenterY = rightPayload.top + rightPayload.height / 2
    let leftDistance = hypot(Double(regionCenterX - leftCenterX), Double(regionCenterY - leftCenterY))
    let rightDistance = hypot(Double(regionCenterX - rightCenterX), Double(regionCenterY - rightCenterY))
    return leftDistance < rightDistance
  }) {
    return nearest
  }

  throw HelperError(message: "No ScreenCaptureKit display is available")
}

func sourceRect(for region: Region, display: SCDisplay) -> CGRect {
  let payload = displayPayload(for: display)
  return CGRect(
    x: Double(region.x - payload.left) / payload.scaleX,
    y: Double(region.y - payload.top) / payload.scaleY,
    width: Double(region.width) / payload.scaleX,
    height: Double(region.height) / payload.scaleY
  )
}

func rgbaData(from image: CGImage, width: Int, height: Int) throws -> Data {
  let stride = width * 4
  var data = Data(count: stride * height)
  let colorSpace = CGColorSpaceCreateDeviceRGB()
  let bitmapInfo = CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue

  try data.withUnsafeMutableBytes { bytes in
    guard let baseAddress = bytes.baseAddress else {
      throw HelperError(message: "Unable to allocate capture buffer")
    }
    guard let context = CGContext(
      data: baseAddress,
      width: width,
      height: height,
      bitsPerComponent: 8,
      bytesPerRow: stride,
      space: colorSpace,
      bitmapInfo: bitmapInfo
    ) else {
      throw HelperError(message: "Unable to create RGBA CGContext")
    }

    context.interpolationQuality = .none
    context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
  }

  return data
}

func captureRegion(_ region: Region) async throws {
  let content = try await shareableContent()
  let display = try chooseDisplay(for: region, from: content.displays)
  let filter = SCContentFilter(display: display, excludingWindows: [])
  let config = SCStreamConfiguration()
  config.width = region.width
  config.height = region.height
  config.sourceRect = sourceRect(for: region, display: display)
  config.pixelFormat = kCVPixelFormatType_32BGRA
  config.showsCursor = false

  let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
  let data = try rgbaData(from: image, width: region.width, height: region.height)
  try writeJson(CaptureResponse(
    ok: true,
    width: region.width,
    height: region.height,
    stride: region.width * 4,
    pixelFormat: "rgba",
    data: data.base64EncodedString()
  ))
}

func listDisplays() async throws {
  let content = try await shareableContent()
  try writeJson(DisplayResponse(
    ok: true,
    displays: content.displays.map { displayPayload(for: $0) }
  ))
}

func run() async {
  let command = CommandLine.arguments.dropFirst().first ?? "check"
  let payload = CommandLine.arguments.dropFirst(2).first

  do {
    switch command {
    case "check":
      _ = try await shareableContent()
      try writeJson(StatusResponse(ok: true))
    case "list-displays":
      try await listDisplays()
    case "capture-region":
      let region = try decodePayload(Region.self, from: payload)
      try await captureRegion(region)
    default:
      throw HelperError(message: "Unknown command: \(command)")
    }
  } catch {
    fail(error)
  }
}

await run()
