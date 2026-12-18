import ApplicationServices
import CoreGraphics
import Foundation

func writeResponse(_ id: Any?, _ ok: Bool, _ extra: [String: Any] = [:]) {
    var payload = extra
    payload["id"] = id ?? NSNull()
    payload["ok"] = ok
    guard let data = try? JSONSerialization.data(withJSONObject: payload),
          let line = String(data: data, encoding: .utf8) else {
        return
    }
    FileHandle.standardOutput.write(Data("\(line)\n".utf8))
}

func boolValue(_ value: Any?) -> Bool {
    if let bool = value as? Bool {
        return bool
    }
    if let number = value as? NSNumber {
        return number.boolValue
    }
    return false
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

func intValue(_ value: Any?) -> Int? {
    if let number = value as? NSNumber {
        return number.intValue
    }
    if let string = value as? String {
        return Int(string)
    }
    return nil
}

func eventFlags(_ names: [String]) -> CGEventFlags {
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

func permissionsPayload() -> [String: Any] {
    return [
        "accessibility": AXIsProcessTrusted(),
        "screenRecording": CGPreflightScreenCaptureAccess(),
    ]
}

let eventSource = CGEventSource(stateID: .hidSystemState)

while let line = readLine() {
    if line.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        continue
    }
    guard let data = line.data(using: .utf8),
          let raw = try? JSONSerialization.jsonObject(with: data),
          let command = raw as? [String: Any],
          let type = command["type"] as? String else {
        writeResponse(nil, false, ["error": "invalid_json_command"])
        continue
    }

    let requestId = command["id"]

    if type == "permissions" {
        var extra = permissionsPayload()
        extra["screenRecordingHelper"] = extra.removeValue(forKey: "screenRecording")
        writeResponse(requestId, true, extra)
        continue
    }

    if type == "promptAccessibility" {
        let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
        let trusted = AXIsProcessTrustedWithOptions(options)
        var extra = permissionsPayload()
        extra["screenRecordingHelper"] = extra.removeValue(forKey: "screenRecording")
        extra["accessibility"] = trusted
        writeResponse(requestId, true, extra)
        continue
    }

    if type == "promptScreenRecording" {
        let granted = CGRequestScreenCaptureAccess()
        var extra = permissionsPayload()
        extra["screenRecordingHelper"] = extra.removeValue(forKey: "screenRecording")
        extra["screenRecording"] = granted
        writeResponse(requestId, true, extra)
        continue
    }

    guard AXIsProcessTrusted() else {
        writeResponse(requestId, false, [
            "error": "accessibility_not_trusted",
            "accessibility": false,
            "screenRecording": CGPreflightScreenCaptureAccess(),
        ])
        continue
    }

    if type == "mouse.move" {
        guard let x = doubleValue(command["x"]), let y = doubleValue(command["y"]),
              x.isFinite, y.isFinite else {
            writeResponse(requestId, false, ["error": "invalid_coordinates"])
            continue
        }
        guard let event = CGEvent(
            mouseEventSource: eventSource,
            mouseType: .mouseMoved,
            mouseCursorPosition: CGPoint(x: x, y: y),
            mouseButton: .left
        ) else {
            writeResponse(requestId, false, ["error": "event_creation_failed"])
            continue
        }
        event.post(tap: .cghidEventTap)
        writeResponse(requestId, true)
        continue
    }

    if type == "mouse.button" {
        guard let x = doubleValue(command["x"]), let y = doubleValue(command["y"]),
              x.isFinite, y.isFinite else {
            writeResponse(requestId, false, ["error": "invalid_coordinates"])
            continue
        }
        let buttonName = command["button"] as? String ?? "left"
        let down = boolValue(command["down"])
        let point = CGPoint(x: x, y: y)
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
        guard let event = CGEvent(
            mouseEventSource: eventSource,
            mouseType: eventType,
            mouseCursorPosition: point,
            mouseButton: mouseButton
        ) else {
            writeResponse(requestId, false, ["error": "event_creation_failed"])
            continue
        }
        event.setIntegerValueField(.mouseEventClickState, value: 1)
        event.post(tap: .cghidEventTap)
        writeResponse(requestId, true)
        continue
    }

    if type == "scroll" {
        let deltaX = doubleValue(command["deltaX"]) ?? 0
        let deltaY = doubleValue(command["deltaY"]) ?? 0
        let wheel1 = Int32(max(-10000, min(10000, -deltaY)))
        let wheel2 = Int32(max(-10000, min(10000, -deltaX)))
        guard let event = CGEvent(
            scrollWheelEvent2Source: eventSource,
            units: .pixel,
            wheelCount: 2,
            wheel1: wheel1,
            wheel2: wheel2,
            wheel3: 0
        ) else {
            writeResponse(requestId, false, ["error": "event_creation_failed"])
            continue
        }
        if let x = doubleValue(command["x"]), let y = doubleValue(command["y"]), x.isFinite, y.isFinite {
            event.location = CGPoint(x: x, y: y)
        }
        event.post(tap: .cghidEventTap)
        writeResponse(requestId, true)
        continue
    }

    if type == "key" {
        guard let keyCode = intValue(command["keyCode"]), keyCode >= 0, keyCode <= 255 else {
            writeResponse(requestId, false, ["error": "invalid_key_code"])
            continue
        }
        let down = boolValue(command["down"])
        let flags = eventFlags(command["flags"] as? [String] ?? [])
        guard let event = CGEvent(
            keyboardEventSource: eventSource,
            virtualKey: CGKeyCode(keyCode),
            keyDown: down
        ) else {
            writeResponse(requestId, false, ["error": "event_creation_failed"])
            continue
        }
        event.flags = flags
        event.post(tap: .cghidEventTap)
        writeResponse(requestId, true)
        continue
    }

    writeResponse(requestId, false, ["error": "unknown_command"])
}
