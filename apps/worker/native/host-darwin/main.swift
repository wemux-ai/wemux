import AppKit
import ApplicationServices
import CoreGraphics
import CoreImage
import CoreMedia
import CoreVideo
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers
import VideoToolbox

// Wemux Host Darwin sidecar.
// Local IPC: NDJSON over stdin/stdout authenticated with WEMUX_HOST_NATIVE_TOKEN.
// Capture: ScreenCaptureKit -> VideoToolbox H.264 (Annex-B) with JPEG fallback.
// Window info: CGWindowList + NSWorkspace metadata for read-only risk checks.
// Input: CGEvent injection, fail-closed without Accessibility permission.

let sidecarProtocolVersion = "wemux-host-darwin.v1"

final class JsonLineWriter {
    private let lock = NSLock()
    private let handle = FileHandle.standardOutput

    func send(_ object: [String: Any]) {
        guard JSONSerialization.isValidJSONObject(object),
              let data = try? JSONSerialization.data(withJSONObject: object),
              var line = String(data: data, encoding: .utf8) else {
            return
        }
        line.append("\n")
        lock.lock()
        defer { lock.unlock() }
        handle.write(Data(line.utf8))
    }
}

struct CaptureConfig: Equatable {
    var codec: String = "h264"
    var maxFps: Int = 15
    var maxBitrateKbps: Int = 3000
    var maxWidth: Int = 1920
    var maxHeight: Int = 1080

    static func parse(_ raw: Any?) -> CaptureConfig {
        var config = CaptureConfig()
        guard let dict = raw as? [String: Any] else {
            return config
        }
        if let codec = dict["codec"] as? String, codec == "jpeg" || codec == "h264" {
            config.codec = codec
        }
        if let maxFps = intValue(dict["maxFps"]) {
            config.maxFps = max(1, min(60, maxFps))
        }
        if let bitrate = intValue(dict["maxBitrateKbps"]) {
            config.maxBitrateKbps = max(100, min(20_000, bitrate))
        }
        if let maxWidth = intValue(dict["maxWidth"]) {
            config.maxWidth = max(64, min(8192, maxWidth))
        }
        if let maxHeight = intValue(dict["maxHeight"]) {
            config.maxHeight = max(64, min(8192, maxHeight))
        }
        return config
    }
}

func intValue(_ value: Any?) -> Int? {
    if let number = value as? NSNumber {
        return number.intValue
    }
    if let string = value as? String {
        return Int(string)
    }
    return nil
}

func doubleValue(_ value: Any?) -> Double? {
    if let number = value as? NSNumber {
        return number.doubleValue
    }
    if let string = value as? String {
        return Double(string)
    }
    return nil
}

func permissionState(_ granted: Bool) -> String {
    return granted ? "granted" : "denied"
}

func permissionFields() -> [String: Any] {
    return [
        "screenRecording": permissionState(CGPreflightScreenCaptureAccess()),
        "accessibility": permissionState(AXIsProcessTrusted()),
    ]
}

func activeDisplayIds() -> [CGDirectDisplayID] {
    var count: UInt32 = 0
    guard CGGetActiveDisplayList(0, nil, &count) == .success, count > 0 else {
        return []
    }
    var ids = [CGDirectDisplayID](repeating: 0, count: Int(count))
    var actualCount: UInt32 = 0
    guard CGGetActiveDisplayList(count, &ids, &actualCount) == .success else {
        return []
    }
    return Array(ids.prefix(Int(actualCount)))
}

func listDisplays() -> [[String: Any]] {
    var displays: [[String: Any]] = []
    for id in activeDisplayIds() {
        let bounds = CGDisplayBounds(id)
        let pixelWidth = CGDisplayPixelsWide(id)
        let pixelHeight = CGDisplayPixelsHigh(id)
        guard pixelWidth > 0, pixelHeight > 0 else {
            continue
        }
        var scale = 1.0
        if bounds.width > 0 {
            scale = Double(pixelWidth) / Double(bounds.width)
        }
        let roundedScale = max(1.0, (scale * 100.0).rounded() / 100.0)
        displays.append([
            "id": String(id),
            "width": Int(pixelWidth),
            "height": Int(pixelHeight),
            "scale": roundedScale,
            "primary": CGDisplayIsMain(id) != 0,
        ])
    }
    displays.sort { left, right in
        let leftPrimary = left["primary"] as? Bool ?? false
        let rightPrimary = right["primary"] as? Bool ?? false
        if leftPrimary != rightPrimary {
            return leftPrimary
        }
        return (left["id"] as? String ?? "") < (right["id"] as? String ?? "")
    }
    return displays
}

func frontmostApplicationInfo() -> (pid: Int, appName: String, bundleId: String?) {
    guard let app = NSWorkspace.shared.frontmostApplication else {
        return (0, "", nil)
    }
    let bundleId = app.bundleIdentifier?.trimmingCharacters(in: .whitespacesAndNewlines)
    let name = app.localizedName?.trimmingCharacters(in: .whitespacesAndNewlines)
    let resolvedName: String
    if let name = name, !name.isEmpty {
        resolvedName = name
    } else if let bundleId = bundleId, !bundleId.isEmpty {
        resolvedName = bundleId
    } else {
        resolvedName = "Unknown"
    }
    let resolvedBundleId = (bundleId?.isEmpty == false) ? bundleId : nil
    return (Int(app.processIdentifier), resolvedName, resolvedBundleId)
}

func parseWindowBounds(_ raw: Any?) -> CGRect? {
    guard let dict = raw as? [String: Any] else {
        return nil
    }
    let x = doubleValue(dict["X"]) ?? 0
    let y = doubleValue(dict["Y"]) ?? 0
    let width = doubleValue(dict["Width"]) ?? 0
    let height = doubleValue(dict["Height"]) ?? 0
    guard x.isFinite, y.isFinite, width.isFinite, height.isFinite, width > 1, height > 1 else {
        return nil
    }
    return CGRect(x: x, y: y, width: width, height: height)
}

func displayIdForWindowBounds(_ bounds: CGRect) -> String? {
    let center = CGPoint(x: bounds.midX, y: bounds.midY)
    var bestDisplay: CGDirectDisplayID?
    var bestArea: CGFloat = 0
    for id in activeDisplayIds() {
        let displayBounds = CGDisplayBounds(id)
        if displayBounds.contains(center) {
            return String(id)
        }
        let intersection = displayBounds.intersection(bounds)
        if !intersection.isNull && !intersection.isEmpty {
            let area = intersection.width * intersection.height
            if bestDisplay == nil || area > bestArea {
                bestDisplay = id
                bestArea = area
            }
        }
    }
    return bestDisplay.map { String($0) }
}

// Read-only window metadata for computer.info / list_windows / active_window risk checks.
func collectWindowInfo(includeOffscreen: Bool) -> [[String: Any]] {
    let options: CGWindowListOption = includeOffscreen
        ? [.optionAll, .excludeDesktopElements]
        : [.optionOnScreenOnly, .excludeDesktopElements]
    guard let rawWindows = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else {
        return []
    }
    let frontmostPid = frontmostApplicationInfo().pid
    var appNameCache: [Int: String] = [:]
    var windows: [[String: Any]] = []
    var activeWindowId: String?
    for raw in rawWindows {
        let layer = intValue(raw[kCGWindowLayer as String]) ?? 0
        guard layer == 0 else { continue }
        let alpha = doubleValue(raw[kCGWindowAlpha as String]) ?? 1.0
        guard alpha > 0.01 else { continue }
        guard let bounds = parseWindowBounds(raw[kCGWindowBounds as String]) else { continue }
        let windowNumber = intValue(raw[kCGWindowNumber as String])
        guard let windowNumber = windowNumber else { continue }
        let windowId = String(windowNumber)
        if windowId.isEmpty { continue }
        let pid = intValue(raw[kCGWindowOwnerPID as String]) ?? 0
        let ownerName = (raw[kCGWindowOwnerName as String] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let appName: String = {
            if let ownerName = ownerName, !ownerName.isEmpty {
                return ownerName
            }
            if pid > 0, let cached = appNameCache[pid] {
                return cached
            }
            if pid > 0, let app = NSRunningApplication(processIdentifier: pid_t(pid)) {
                let name = app.localizedName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                let bundle = app.bundleIdentifier?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                let resolved = !name.isEmpty ? name : (!bundle.isEmpty ? bundle : "Unknown")
                appNameCache[pid] = resolved
                return resolved
            }
            return "Unknown"
        }()
        let bundleId: String? = {
            guard pid > 0 else { return nil }
            let candidate = NSRunningApplication(processIdentifier: pid_t(pid))?.bundleIdentifier?
                .trimmingCharacters(in: .whitespacesAndNewlines)
            return (candidate?.isEmpty == false) ? candidate : nil
        }()
        let title = (raw[kCGWindowName as String] as? String) ?? ""
        let onScreen: Bool = {
            if let number = raw[kCGWindowIsOnscreen as String] as? NSNumber {
                return number.boolValue
            }
            if let flag = raw[kCGWindowIsOnscreen as String] as? Bool {
                return flag
            }
            return !includeOffscreen
        }()
        var isActive = false
        if frontmostPid > 0 && pid == frontmostPid && onScreen && activeWindowId == nil {
            activeWindowId = windowId
            isActive = true
        }
        var entry: [String: Any] = [
            "windowId": windowId,
            "appName": appName,
            "title": title,
            "bounds": [
                "x": Double(bounds.origin.x),
                "y": Double(bounds.origin.y),
                "width": Double(bounds.width),
                "height": Double(bounds.height),
            ],
            "isActive": isActive,
            "isOnScreen": onScreen,
        ]
        if let bundleId = bundleId {
            entry["bundleId"] = bundleId
        }
        if let displayId = displayIdForWindowBounds(bounds) {
            entry["displayId"] = displayId
        }
        windows.append(entry)
    }
    if let activeWindowId = activeWindowId {
        for index in windows.indices {
            windows[index]["isActive"] = (windows[index]["windowId"] as? String) == activeWindowId
        }
    }
    return windows
}

func activeWindowSnapshot() -> (window: Any, app: [String: Any]) {
    let frontmost = frontmostApplicationInfo()
    let windows = collectWindowInfo(includeOffscreen: false)
    let activeWindow = windows.first { ($0["isActive"] as? Bool) == true }
    var app: [String: Any] = [:]
    if frontmost.pid > 0 {
        app["pid"] = frontmost.pid
        app["appName"] = frontmost.appName
        if let bundleId = frontmost.bundleId {
            app["bundleId"] = bundleId
        }
    }
    return (activeWindow ?? NSNull(), app)
}

final class InputInjector {
    private let source = CGEventSource(stateID: .hidSystemState)
    private let lock = NSLock()
    private var heldKeys = Set<Int>()
    private var heldButtons = Set<String>()

    private func clampUnit(_ value: Double) -> Double {
        return min(1.0, max(0.0, value))
    }

    private func resolvePoint(x: Double, y: Double, displayId: String?) -> CGPoint? {
        guard x.isFinite, y.isFinite else {
            return nil
        }
        var displayID = CGMainDisplayID()
        if let rawDisplayId = displayId, !rawDisplayId.isEmpty {
            if let parsed = CGDirectDisplayID(rawDisplayId), activeDisplayIds().contains(parsed) {
                displayID = parsed
            } else {
                return nil
            }
        }
        let bounds = CGDisplayBounds(displayID)
        guard bounds.width > 0, bounds.height > 0 else {
            return nil
        }
        return CGPoint(
            x: bounds.origin.x + clampUnit(x) * Double(bounds.width),
            y: bounds.origin.y + clampUnit(y) * Double(bounds.height)
        )
    }

    private func eventFlags(_ names: [String]) -> CGEventFlags {
        var flags: CGEventFlags = []
        for name in names {
            switch name {
            case "cmd":
                flags.insert(.maskCommand)
            case "shift":
                flags.insert(.maskShift)
            case "alt":
                flags.insert(.maskAlternate)
            case "ctrl":
                flags.insert(.maskControl)
            default:
                break
            }
        }
        return flags
    }

    private func postKey(keyCode: CGKeyCode, down: Bool, flags: CGEventFlags) -> Bool {
        guard let event = CGEvent(
            keyboardEventSource: source,
            virtualKey: keyCode,
            keyDown: down
        ) else {
            return false
        }
        event.flags = flags
        event.post(tap: .cghidEventTap)
        return true
    }

    private func postMouse(type: CGEventType, point: CGPoint, button: CGMouseButton) -> Bool {
        guard let event = CGEvent(
            mouseEventSource: source,
            mouseType: type,
            mouseCursorPosition: point,
            mouseButton: button
        ) else {
            return false
        }
        event.setIntegerValueField(.mouseEventClickState, value: 1)
        event.post(tap: .cghidEventTap)
        return true
    }

    func releaseAll() {
        guard AXIsProcessTrusted() else {
            return
        }
        lock.lock()
        let keys = heldKeys
        let buttons = heldButtons
        heldKeys.removeAll()
        heldButtons.removeAll()
        lock.unlock()
        for key in keys {
            _ = postKey(keyCode: CGKeyCode(key), down: false, flags: [])
        }
        let point = CGEvent(source: source)?.location ?? .zero
        for button in buttons {
            switch button {
            case "right":
                _ = postMouse(type: .rightMouseUp, point: point, button: .right)
            case "middle":
                _ = postMouse(type: .otherMouseUp, point: point, button: .center)
            default:
                _ = postMouse(type: .leftMouseUp, point: point, button: .left)
            }
        }
    }

    func handle(_ input: [String: Any]) -> String? {
        guard let kind = input["kind"] as? String else {
            return "invalid_input"
        }
        guard AXIsProcessTrusted() else {
            return "accessibility_not_trusted"
        }

        if kind == "pointer.move" {
            guard let x = doubleValue(input["x"]), let y = doubleValue(input["y"]),
                  let point = resolvePoint(x: x, y: y, displayId: input["displayId"] as? String) else {
                return "invalid_coordinates"
            }
            guard let event = CGEvent(
                mouseEventSource: source,
                mouseType: .mouseMoved,
                mouseCursorPosition: point,
                mouseButton: .left
            ) else {
                return "event_creation_failed"
            }
            event.post(tap: .cghidEventTap)
            return nil
        }

        if kind == "pointer.button" {
            guard let x = doubleValue(input["x"]), let y = doubleValue(input["y"]) else {
                return "invalid_coordinates"
            }
            let buttonName = input["button"] as? String ?? "left"
            let down = (input["action"] as? String) == "down"
            guard let point = resolvePoint(x: x, y: y, displayId: input["displayId"] as? String) else {
                return "invalid_coordinates"
            }
            let eventType: CGEventType
            let mouseButton: CGMouseButton
            switch buttonName {
            case "right":
                eventType = down ? .rightMouseDown : .rightMouseUp
                mouseButton = .right
            case "middle":
                eventType = down ? .otherMouseDown : .otherMouseUp
                mouseButton = .center
            default:
                eventType = down ? .leftMouseDown : .leftMouseUp
                mouseButton = .left
            }
            guard postMouse(type: eventType, point: point, button: mouseButton) else {
                return "event_creation_failed"
            }
            lock.lock()
            if down {
                heldButtons.insert(buttonName)
            } else {
                heldButtons.remove(buttonName)
            }
            lock.unlock()
            return nil
        }

        if kind == "pointer.wheel" {
            guard let x = doubleValue(input["x"]), let y = doubleValue(input["y"]),
                  let point = resolvePoint(x: x, y: y, displayId: input["displayId"] as? String) else {
                return "invalid_coordinates"
            }
            let deltaX = doubleValue(input["deltaX"]) ?? 0
            let deltaY = doubleValue(input["deltaY"]) ?? 0
            let wheel1 = Int32(max(-10000, min(10000, -deltaY)))
            let wheel2 = Int32(max(-10000, min(10000, -deltaX)))
            guard let event = CGEvent(
                scrollWheelEvent2Source: source,
                units: .pixel,
                wheelCount: 2,
                wheel1: wheel1,
                wheel2: wheel2,
                wheel3: 0
            ) else {
                return "event_creation_failed"
            }
            event.location = point
            event.post(tap: .cghidEventTap)
            return nil
        }

        if kind == "key" {
            guard let keyCode = intValue(input["keyCode"]), keyCode >= 0, keyCode <= 255 else {
                return "invalid_key_code"
            }
            let down = (input["action"] as? String) == "down"
            let flags = eventFlags(input["flags"] as? [String] ?? [])
            guard postKey(keyCode: CGKeyCode(keyCode), down: down, flags: flags) else {
                return "event_creation_failed"
            }
            lock.lock()
            if down {
                heldKeys.insert(keyCode)
            } else {
                heldKeys.remove(keyCode)
            }
            lock.unlock()
            return nil
        }

        if kind == "text" {
            guard let text = input["text"] as? String, !text.isEmpty else {
                return "invalid_text"
            }
            let units = Array(text.utf16)
            var index = 0
            while index < units.count {
                let end = min(units.count, index + 20)
                var chunk = Array(units[index..<end])
                guard let keyDown = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: true),
                      let keyUp = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: false) else {
                    return "event_creation_failed"
                }
                keyDown.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: &chunk)
                keyDown.post(tap: .cghidEventTap)
                keyUp.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: &chunk)
                keyUp.post(tap: .cghidEventTap)
                index = end
            }
            return nil
        }

        return "unsupported_input_kind"
    }
}

final class H264Encoder {
    private let width: Int
    private let height: Int
    private let fps: Int
    private let bitrate: Int
    private let generation: Int
    private let isCurrent: (Int) -> Bool
    private let emitFrame: (Data, Bool, Int64) -> Void
    private var session: VTCompressionSession?
    private var forceKeyframe = true
    private let lock = NSLock()

    init?(
        width: Int,
        height: Int,
        fps: Int,
        bitrateKbps: Int,
        generation: Int,
        isCurrent: @escaping (Int) -> Bool,
        emitFrame: @escaping (Data, Bool, Int64) -> Void
    ) {
        self.width = width
        self.height = height
        self.fps = max(1, fps)
        self.bitrate = max(100, bitrateKbps) * 1000
        self.generation = generation
        self.isCurrent = isCurrent
        self.emitFrame = emitFrame

        var createdSession: VTCompressionSession?
        let status = VTCompressionSessionCreate(
            allocator: kCFAllocatorDefault,
            width: Int32(width),
            height: Int32(height),
            codecType: kCMVideoCodecType_H264,
            encoderSpecification: nil,
            imageBufferAttributes: nil,
            compressedDataAllocator: nil,
            outputCallback: nil,
            refcon: nil,
            compressionSessionOut: &createdSession
        )
        guard status == noErr, let session = createdSession else {
            return nil
        }
        self.session = session
        configureSession(session)
        VTCompressionSessionPrepareToEncodeFrames(session)
    }

    private func configureSession(_ session: VTCompressionSession) {
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_RealTime, value: kCFBooleanTrue)
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_ProfileLevel, value: kVTProfileLevel_H264_Main_AutoLevel)
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_AllowFrameReordering, value: kCFBooleanFalse)
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_ExpectedFrameRate, value: NSNumber(value: fps))
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_AverageBitRate, value: NSNumber(value: bitrate))
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_MaxKeyFrameInterval, value: NSNumber(value: fps * 2))
        let bytesPerSecond = max(1, bitrate / 8)
        let limits = [NSNumber(value: bytesPerSecond), NSNumber(value: 1)] as CFArray
        VTSessionSetProperty(session, key: kVTCompressionPropertyKey_DataRateLimits, value: limits)
    }

    func requestKeyframe() {
        lock.lock()
        forceKeyframe = true
        lock.unlock()
    }

    func encode(pixelBuffer: CVPixelBuffer, tsMs: Int64) {
        guard let session = session else {
            return
        }
        lock.lock()
        let shouldForce = forceKeyframe
        forceKeyframe = false
        lock.unlock()

        let pts = CMTime(value: tsMs, timescale: 1000)
        var frameProperties: CFDictionary?
        if shouldForce {
            let props: [String: Any] = [
                kVTEncodeFrameOptionKey_ForceKeyFrame as String: true,
            ]
            frameProperties = props as CFDictionary
        }
        let status = VTCompressionSessionEncodeFrame(
            session,
            imageBuffer: pixelBuffer,
            presentationTimeStamp: pts,
            duration: .invalid,
            frameProperties: frameProperties,
            infoFlagsOut: nil
        ) { [weak self] status, _, sampleBuffer in
            guard let self = self, status == noErr, let sampleBuffer = sampleBuffer else {
                return
            }
            self.handleEncodedSampleBuffer(sampleBuffer)
        }
        if status != noErr {
            return
        }
    }

    private func handleEncodedSampleBuffer(_ sampleBuffer: CMSampleBuffer) {
        guard isCurrent(generation) else {
            return
        }
        guard let formatDescription = CMSampleBufferGetFormatDescription(sampleBuffer) else {
            return
        }
        let keyframe = isKeyframe(sampleBuffer)
        var payload = Data()
        var spsList: [Data] = []
        var ppsList: [Data] = []

        var parameterSetCount = 0
        var nalUnitHeaderLength: Int32 = 4
        let countStatus = CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
            formatDescription,
            parameterSetIndex: 0,
            parameterSetPointerOut: nil,
            parameterSetSizeOut: nil,
            parameterSetCountOut: &parameterSetCount,
            nalUnitHeaderLengthOut: &nalUnitHeaderLength
        )
        if countStatus == noErr {
            for index in 0..<parameterSetCount {
                var parameterSetPointer: UnsafePointer<UInt8>?
                var parameterSetSize = 0
                let status = CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
                    formatDescription,
                    parameterSetIndex: index,
                    parameterSetPointerOut: &parameterSetPointer,
                    parameterSetSizeOut: &parameterSetSize,
                    parameterSetCountOut: nil,
                    nalUnitHeaderLengthOut: nil
                )
                guard status == noErr, let pointer = parameterSetPointer, parameterSetSize > 0 else {
                    continue
                }
                let data = Data(bytes: pointer, count: parameterSetSize)
                if index == 0 {
                    spsList.append(data)
                } else if index == 1 {
                    ppsList.append(data)
                }
            }
        }

        if keyframe {
            for sps in spsList {
                payload.append(contentsOf: [0, 0, 0, 1])
                payload.append(sps)
            }
            for pps in ppsList {
                payload.append(contentsOf: [0, 0, 0, 1])
                payload.append(pps)
            }
        }

        guard let dataBuffer = CMSampleBufferGetDataBuffer(sampleBuffer) else {
            return
        }
        var totalLength = 0
        var dataPointer: UnsafeMutablePointer<Int8>?
        let pointerStatus = CMBlockBufferGetDataPointer(
            dataBuffer,
            atOffset: 0,
            lengthAtOffsetOut: nil,
            totalLengthOut: &totalLength,
            dataPointerOut: &dataPointer
        )
        guard pointerStatus == kCMBlockBufferNoErr, let pointer = dataPointer, totalLength > 0 else {
            return
        }
        let lengthSize = Int(max(4, nalUnitHeaderLength))
        var offset = 0
        while offset + lengthSize <= totalLength {
            var nalLength = 0
            for byteIndex in 0..<lengthSize {
                nalLength = (nalLength << 8) | Int(UInt8(bitPattern: pointer[offset + byteIndex]))
            }
            offset += lengthSize
            guard nalLength > 0, offset + nalLength <= totalLength else {
                break
            }
            payload.append(contentsOf: [0, 0, 0, 1])
            payload.append(UnsafeBufferPointer(start: UnsafeRawPointer(pointer + offset).assumingMemoryBound(to: UInt8.self), count: nalLength))
            offset += nalLength
        }
        guard !payload.isEmpty else {
            return
        }
        let tsMs = Int64((CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sampleBuffer)) * 1000.0).rounded())
        emitFrame(payload, keyframe, tsMs)
    }

    private func isKeyframe(_ sampleBuffer: CMSampleBuffer) -> Bool {
        guard let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[CFString: Any]],
              let first = attachments.first else {
            return true
        }
        if let notSync = first[kCMSampleAttachmentKey_NotSync] as? Bool {
            return !notSync
        }
        if let notSyncNumber = first[kCMSampleAttachmentKey_NotSync] as? NSNumber {
            return !notSyncNumber.boolValue
        }
        return true
    }

    func invalidate() {
        lock.lock()
        let session = self.session
        self.session = nil
        lock.unlock()
        if let session = session {
            VTCompressionSessionInvalidate(session)
        }
    }
}

final class CaptureController: NSObject, SCStreamOutput, SCStreamDelegate {
    private let writer: JsonLineWriter
    private let sampleQueue = DispatchQueue(label: "wemux.host.capture.samples")
    private let encodeQueue = DispatchQueue(label: "wemux.host.capture.encode")
    private let stateLock = NSLock()
    private let ciContext = CIContext(options: [.useSoftwareRenderer: false])

    private var config = CaptureConfig()
    private var stream: SCStream?
    private var encoder: H264Encoder?
    private var activeCodec = "h264"
    private var displayId: String = ""
    private var captureWidth = 0
    private var captureHeight = 0
    private var capturing = false
    private var generation = 0
    private var forceKeyframe = true

    init(writer: JsonLineWriter) {
        self.writer = writer
        super.init()
    }

    private func currentGeneration(_ value: Int) -> Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        return capturing && generation == value
    }

    private func emitStatus(_ status: String, errorCode: String? = nil) {
        var payload: [String: Any] = [
            "type": "event",
            "event": "captureStatus",
            "status": status,
            "codec": activeCodec,
        ]
        payload.merge(permissionFields()) { _, new in new }
        let displays = listDisplays()
        if !displays.isEmpty {
            payload["displays"] = displays
        }
        if let errorCode = errorCode {
            payload["error"] = ["code": errorCode, "message": errorCode]
        }
        writer.send(payload)
    }

    private func emitError(_ code: String) {
        writer.send([
            "type": "event",
            "event": "captureStatus",
            "status": "error",
            "error": ["code": code, "message": code],
        ])
    }

    private func selectShareableDisplay(from content: SCShareableContent, requestedId: String?) -> SCDisplay? {
        if let requestedId = requestedId, !requestedId.isEmpty {
            if let parsed = CGDirectDisplayID(requestedId) {
                return content.displays.first(where: { $0.displayID == parsed })
            }
            return nil
        }
        if let mainDisplay = content.displays.first(where: { $0.displayID == CGMainDisplayID() }) {
            return mainDisplay
        }
        return content.displays.first
    }

    private func fetchShareableContent() -> (SCShareableContent?, String?) {
        let semaphore = DispatchSemaphore(value: 0)
        var shareableContent: SCShareableContent?
        var errorText: String?
        SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: true) { content, error in
            shareableContent = content
            errorText = error?.localizedDescription
            semaphore.signal()
        }
        if semaphore.wait(timeout: .now() + 8.0) == .timedOut {
            return (nil, "shareable_content_timeout")
        }
        if let shareableContent = shareableContent {
            return (shareableContent, nil)
        }
        return (nil, errorText ?? "shareable_content_unavailable")
    }

    @discardableResult
    private func stopStreamSync() -> Bool {
        stateLock.lock()
        let wasCapturing = capturing
        capturing = false
        generation += 1
        let currentStream = stream
        let currentEncoder = encoder
        stream = nil
        encoder = nil
        stateLock.unlock()

        currentEncoder?.invalidate()
        guard let currentStream = currentStream else {
            return wasCapturing
        }
        let semaphore = DispatchSemaphore(value: 0)
        currentStream.stopCapture { _ in
            semaphore.signal()
        }
        _ = semaphore.wait(timeout: .now() + 5.0)
        return wasCapturing
    }

    func start(config newConfig: CaptureConfig, displayId requestedDisplayId: String?) -> String? {
        guard CGPreflightScreenCaptureAccess() else {
            return "screen_recording_permission_denied"
        }
        stopStreamSync()

        let (content, fetchError) = fetchShareableContent()
        guard let content = content else {
            return fetchError ?? "shareable_content_unavailable"
        }
        guard let display = selectShareableDisplay(from: content, requestedId: requestedDisplayId) else {
            return "unsupported_display"
        }

        let bounds = CGDisplayBounds(display.displayID)
        let pixelWidth = Double(display.width)
        let pixelHeight = Double(display.height)
        guard pixelWidth > 0, pixelHeight > 0, bounds.width > 0, bounds.height > 0 else {
            return "invalid_display_size"
        }
        let scale = min(1.0, min(Double(newConfig.maxWidth) / pixelWidth, Double(newConfig.maxHeight) / pixelHeight))
        var outputWidth = max(2, Int((pixelWidth * scale).rounded()))
        var outputHeight = max(2, Int((pixelHeight * scale).rounded()))
        outputWidth -= outputWidth % 2
        outputHeight -= outputHeight % 2
        outputWidth = max(2, outputWidth)
        outputHeight = max(2, outputHeight)

        let streamConfig = SCStreamConfiguration()
        streamConfig.width = outputWidth
        streamConfig.height = outputHeight
        streamConfig.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(max(1, newConfig.maxFps)))
        streamConfig.pixelFormat = kCVPixelFormatType_32BGRA
        streamConfig.queueDepth = 5
        streamConfig.showsCursor = true
        if #available(macOS 13.0, *) {
            streamConfig.capturesAudio = false
        }
        if #available(macOS 14.0, *) {
            streamConfig.captureResolution = .best
        }

        let filter = SCContentFilter(display: display, excludingWindows: [])
        let newStream = SCStream(filter: filter, configuration: streamConfig, delegate: self)
        do {
            try newStream.addStreamOutput(self, type: .screen, sampleHandlerQueue: sampleQueue)
        } catch {
            return "stream_output_failed"
        }

        stateLock.lock()
        generation += 1
        let nextGeneration = generation
        config = newConfig
        activeCodec = newConfig.codec
        displayId = String(display.displayID)
        captureWidth = outputWidth
        captureHeight = outputHeight
        forceKeyframe = true
        stream = newStream
        encoder = nil
        capturing = true
        stateLock.unlock()

        if newConfig.codec == "h264" {
            let createdEncoder = H264Encoder(
                width: outputWidth,
                height: outputHeight,
                fps: newConfig.maxFps,
                bitrateKbps: newConfig.maxBitrateKbps,
                generation: nextGeneration,
                isCurrent: { [weak self] value in self?.currentGeneration(value) ?? false },
                emitFrame: { [weak self] payload, keyframe, tsMs in
                    self?.emitH264Frame(payload: payload, keyframe: keyframe, tsMs: tsMs)
                }
            )
            if let createdEncoder = createdEncoder {
                stateLock.lock()
                if generation == nextGeneration {
                    encoder = createdEncoder
                } else {
                    createdEncoder.invalidate()
                }
                stateLock.unlock()
            } else {
                stateLock.lock()
                if generation == nextGeneration {
                    activeCodec = "jpeg"
                }
                stateLock.unlock()
            }
        }

        let semaphore = DispatchSemaphore(value: 0)
        var startError: String?
        newStream.startCapture { error in
            if let error = error {
                startError = error.localizedDescription
            }
            semaphore.signal()
        }
        if semaphore.wait(timeout: .now() + 8.0) == .timedOut {
            stopStreamSync()
            return "stream_start_timeout"
        }
        if let startError = startError {
            stopStreamSync()
            return "stream_start_failed: \(startError)"
        }
        emitStatus("capturing")
        return nil
    }

    func configure(_ newConfig: CaptureConfig, displayId requestedDisplayId: String?) -> String? {
        stateLock.lock()
        let wasCapturing = capturing
        let previousConfig = config
        let sameSettings = previousConfig == newConfig
        stateLock.unlock()
        guard wasCapturing else {
            return nil
        }
        if sameSettings && requestedDisplayId == nil {
            stateLock.lock()
            forceKeyframe = true
            let currentEncoder = encoder
            stateLock.unlock()
            currentEncoder?.requestKeyframe()
            return nil
        }
        let error = start(config: newConfig, displayId: requestedDisplayId)
        return error
    }

    func stop() {
        let wasCapturing = stopStreamSync()
        if wasCapturing {
            emitStatus("stopped")
        }
    }

    private func emitH264Frame(payload: Data, keyframe: Bool, tsMs: Int64) {
        stateLock.lock()
        let width = captureWidth
        let height = captureHeight
        let currentDisplayId = displayId
        let active = capturing && activeCodec == "h264"
        stateLock.unlock()
        guard active, width > 0, height > 0 else {
            return
        }
        writer.send([
            "type": "event",
            "event": "frame",
            "header": [
                "codec": "h264",
                "keyframe": keyframe,
                "tsMs": tsMs,
                "width": width,
                "height": height,
                "displayId": currentDisplayId,
            ],
            "dataBase64": payload.base64EncodedString(),
        ])
    }

    private func emitJpegFrame(pixelBuffer: CVPixelBuffer, tsMs: Int64) {
        stateLock.lock()
        let width = captureWidth
        let height = captureHeight
        let currentDisplayId = displayId
        let active = capturing
        stateLock.unlock()
        guard active else {
            return
        }
        let ciImage = CIImage(cvPixelBuffer: pixelBuffer)
        guard let cgImage = ciContext.createCGImage(ciImage, from: ciImage.extent) else {
            return
        }
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(
            data as CFMutableData,
            UTType.jpeg.identifier as CFString,
            1,
            nil
        ) else {
            return
        }
        let properties: [CFString: Any] = [
            kCGImageDestinationLossyCompressionQuality: 0.62,
        ]
        CGImageDestinationAddImage(destination, cgImage, properties as CFDictionary)
        guard CGImageDestinationFinalize(destination) else {
            return
        }
        let payload = data as Data
        guard !payload.isEmpty else {
            return
        }
        writer.send([
            "type": "event",
            "event": "frame",
            "header": [
                "codec": "jpeg",
                "keyframe": true,
                "tsMs": tsMs,
                "width": width,
                "height": height,
                "displayId": currentDisplayId,
            ],
            "dataBase64": payload.base64EncodedString(),
        ])
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of outputType: SCStreamOutputType) {
        guard outputType == .screen, sampleBuffer.isValid else {
            return
        }
        if let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
           let first = attachments.first,
           let statusValue = first[SCStreamFrameInfo.status] as? Int,
           statusValue != SCFrameStatus.complete.rawValue {
            return
        }
        guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else {
            return
        }
        let tsMs = Int64((CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sampleBuffer)) * 1000.0).rounded())
        stateLock.lock()
        let active = capturing
        let codec = activeCodec
        let currentEncoder = encoder
        let shouldForce = forceKeyframe
        forceKeyframe = false
        let currentGenerationValue = generation
        stateLock.unlock()
        guard active else {
            return
        }
        if codec == "h264", let currentEncoder = currentEncoder {
            if shouldForce {
                currentEncoder.requestKeyframe()
            }
            encodeQueue.async {
                guard self.currentGeneration(currentGenerationValue) else {
                    return
                }
                currentEncoder.encode(pixelBuffer: pixelBuffer, tsMs: tsMs)
            }
        } else {
            encodeQueue.async {
                guard self.currentGeneration(currentGenerationValue) else {
                    return
                }
                self.emitJpegFrame(pixelBuffer: pixelBuffer, tsMs: tsMs)
            }
        }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        stateLock.lock()
        let wasCapturing = capturing
        capturing = false
        let currentEncoder = encoder
        encoder = nil
        stateLock.unlock()
        currentEncoder?.invalidate()
        if wasCapturing {
            emitError("stream_stopped: \(error.localizedDescription)")
        }
    }
}

let token = ProcessInfo.processInfo.environment["WEMUX_HOST_NATIVE_TOKEN"] ?? ""
if token.isEmpty {
    FileHandle.standardError.write(Data("WEMUX_HOST_NATIVE_TOKEN is required\n".utf8))
    exit(2)
}

let writer = JsonLineWriter()
let injector = InputInjector()
let capture = CaptureController(writer: writer)
let commandQueue = DispatchQueue(label: "wemux.host.command")

func respond(_ requestId: Any?, ok: Bool, extra: [String: Any] = [:], error: String? = nil) {
    var payload = extra
    payload["id"] = requestId ?? NSNull()
    payload["ok"] = ok
    if let error = error {
        payload["error"] = error
    }
    writer.send(payload)
}

func handleCommand(_ type: String, _ command: [String: Any], _ requestId: Any?) {
    switch type {
    case "hello":
        var extra: [String: Any] = [
            "protocolVersion": sidecarProtocolVersion,
            "encoders": ["h264", "jpeg"],
            "displays": listDisplays(),
            "pid": ProcessInfo.processInfo.processIdentifier,
        ]
        extra.merge(permissionFields()) { _, new in new }
        respond(requestId, ok: true, extra: extra)

    case "permissions":
        respond(requestId, ok: true, extra: permissionFields())

    case "promptScreenRecording":
        let granted = CGRequestScreenCaptureAccess()
        var extra = permissionFields()
        extra["screenRecording"] = permissionState(granted)
        respond(requestId, ok: true, extra: extra)

    case "promptAccessibility":
        let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
        let granted = AXIsProcessTrustedWithOptions(options)
        var extra = permissionFields()
        extra["accessibility"] = permissionState(granted)
        respond(requestId, ok: true, extra: extra)

    case "displays":
        respond(requestId, ok: true, extra: ["displays": listDisplays()])

    case "windows":
        let includeOffscreen = (command["includeOffscreen"] as? Bool) ?? false
        respond(requestId, ok: true, extra: ["windows": collectWindowInfo(includeOffscreen: includeOffscreen)])

    case "activeWindow":
        let snapshot = activeWindowSnapshot()
        respond(requestId, ok: true, extra: ["window": snapshot.window, "app": snapshot.app])

    case "startCapture":
        let parsedConfig = CaptureConfig.parse(command["config"])
        let requestedDisplayId = command["displayId"] as? String
        if let error = capture.start(config: parsedConfig, displayId: requestedDisplayId) {
            respond(requestId, ok: false, error: error)
        } else {
            respond(requestId, ok: true, extra: ["codec": parsedConfig.codec])
        }

    case "configure":
        let parsedConfig = CaptureConfig.parse(command["config"])
        let requestedDisplayId = command["displayId"] as? String
        if let error = capture.configure(parsedConfig, displayId: requestedDisplayId) {
            respond(requestId, ok: false, error: error)
        } else {
            respond(requestId, ok: true)
        }

    case "stopCapture":
        capture.stop()
        respond(requestId, ok: true)

    case "input":
        if let input = command["input"] as? [String: Any] {
            if let error = injector.handle(input) {
                respond(requestId, ok: false, error: error)
            } else {
                respond(requestId, ok: true)
            }
        } else {
            respond(requestId, ok: false, error: "invalid_input")
        }

    case "releaseAllInput":
        injector.releaseAll()
        respond(requestId, ok: true)

    case "stop":
        capture.stop()
        injector.releaseAll()
        respond(requestId, ok: true)

    default:
        respond(requestId, ok: false, error: "unknown_command")
    }
}

while let line = readLine() {
    let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty {
        continue
    }
    guard let data = trimmed.data(using: .utf8),
          let raw = try? JSONSerialization.jsonObject(with: data),
          let command = raw as? [String: Any] else {
        respond(nil, ok: false, error: "invalid_json_command")
        continue
    }
    let requestId = command["id"]
    let providedToken = command["token"] as? String ?? ""
    guard providedToken == token else {
        respond(requestId, ok: false, error: "unauthorized")
        continue
    }
    guard let type = command["type"] as? String else {
        respond(requestId, ok: false, error: "missing_command_type")
        continue
    }
    commandQueue.async {
        handleCommand(type, command, requestId)
    }
}

commandQueue.sync {
    capture.stop()
    injector.releaseAll()
}
exit(0)
