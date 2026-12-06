import AVFoundation
import Capacitor
import Foundation
import UIKit
import Speech

/// Dictation with Apple's speech recognizer. One recognition at a time; its start() call settles
/// exactly once with the final text, a cancellation or an error code, after any "partial" events.
/// With onDevice set it requires on-device recognition and never uses Apple's servers.
@objc(MousseSpeechPlugin)
public class MousseSpeechPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "MousseSpeechPlugin"
    public let jsName = "MousseSpeech"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "available", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise),
    ]

    /// How long stop() waits for the final result before settling with the words heard so far.
    private let stopGrace: TimeInterval = 3

    private let engine = AVAudioEngine()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    /// The start() call waiting for its result, from the permission prompts until it settles.
    private var active: CAPPluginCall?
    /// Bumped by every start, cancel and settle: a permission answer for an older attempt is dropped.
    private var attempt = 0
    /// Set only while this plugin has the input tap installed and the audio session activated.
    private var ownsTap = false
    private var ownsSession = false
    private var heard = ""
    private var stopTimer: Timer?

    override public func load() {
        NotificationCenter.default.addObserver(self, selector: #selector(appHidden), name: UIApplication.didEnterBackgroundNotification, object: nil)
    }

    private func recognizer(_ language: String?) -> SFSpeechRecognizer? {
        if let language { return SFSpeechRecognizer(locale: Locale(identifier: language)) }
        return SFSpeechRecognizer()
    }

    @objc func available(_ call: CAPPluginCall) {
        let recognizer = recognizer(call.getString("language"))
        call.resolve([
            "onDevice": recognizer?.supportsOnDeviceRecognition ?? false,
            "online": recognizer?.isAvailable ?? false,
        ])
    }

    @objc func start(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard self.active == nil else { return call.reject("Already listening", "busy") }
            self.attempt += 1
            let mine = self.attempt
            self.active = call
            SFSpeechRecognizer.requestAuthorization { status in
                DispatchQueue.main.async {
                    guard self.attempt == mine else { return }
                    guard status == .authorized else { return self.settle(error: "denied") }
                    AVAudioSession.sharedInstance().requestRecordPermission { granted in
                        DispatchQueue.main.async {
                            // Cancelled, or the app left, while the prompt was open: never open the microphone.
                            guard self.attempt == mine else { return }
                            guard granted else { return self.settle(error: "denied") }
                            self.begin(call)
                        }
                    }
                }
            }
        }
    }

    private func begin(_ call: CAPPluginCall) {
        let onDevice = call.getBool("onDevice") ?? false
        guard let recognizer = recognizer(call.getString("language")), recognizer.isAvailable else {
            return settle(error: "unavailable")
        }
        if onDevice && !recognizer.supportsOnDeviceRecognition {
            return settle(error: "unavailable")
        }
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        request.requiresOnDeviceRecognition = onDevice
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.record, mode: .measurement, options: [])
            try session.setActive(true)
            ownsSession = true
            let input = engine.inputNode
            input.installTap(onBus: 0, bufferSize: 1024, format: input.outputFormat(forBus: 0)) { buffer, _ in
                request.append(buffer)
            }
            ownsTap = true
            engine.prepare()
            try engine.start()
        } catch {
            // settle() takes back the tap and the session this attempt set up.
            return settle(error: "unavailable")
        }
        heard = ""
        self.request = request
        task = recognizer.recognitionTask(with: request) { [weak self] result, error in
            DispatchQueue.main.async {
                guard let self, self.request === request else { return }
                if let result {
                    self.heard = result.bestTranscription.formattedString
                    if result.isFinal { return self.settle(text: self.heard) }
                    self.notifyListeners("partial", data: ["text": self.heard])
                }
                if let error = error as NSError? {
                    // Words already heard still count when recognition ends without a final result.
                    if !self.heard.isEmpty { return self.settle(text: self.heard) }
                    self.settle(error: Self.code(error))
                }
            }
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if self.active != nil, self.request != nil {
                self.releaseAudio()
                self.request?.endAudio()
                if self.stopTimer == nil {
                    self.stopTimer = Timer.scheduledTimer(withTimeInterval: self.stopGrace, repeats: false) { [weak self] _ in
                        guard let self else { return }
                        self.settle(text: self.heard)
                    }
                }
            }
            call.resolve()
        }
    }

    @objc func cancel(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.settle(cancelled: true)
            call.resolve()
        }
    }

    @objc private func appHidden() {
        DispatchQueue.main.async { self.settle(cancelled: true) }
    }

    /// Stops the microphone, touching only the tap and session this plugin set up.
    private func releaseAudio() {
        if ownsTap {
            if engine.isRunning { engine.stop() }
            engine.inputNode.removeTap(onBus: 0)
            ownsTap = false
        }
        if ownsSession {
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            ownsSession = false
        }
    }

    /// Settles the start() call once and releases the microphone and the recognizer.
    private func settle(text: String = "", error: String? = nil, cancelled: Bool = false) {
        attempt += 1
        stopTimer?.invalidate()
        stopTimer = nil
        releaseAudio()
        task?.cancel()
        task = nil
        request = nil
        guard let call = active else { return }
        active = nil
        if let error { return call.reject(error, error) }
        call.resolve(["text": cancelled ? "" : text, "cancelled": cancelled])
    }

    private static func code(_ error: NSError) -> String {
        // kAFAssistantErrorDomain 1110: no speech detected.
        if error.code == 1110 { return "no_speech" }
        if error.code == 1700 || error.domain == "kLSRErrorDomain" { return "unavailable" }
        return "failed"
    }
}
