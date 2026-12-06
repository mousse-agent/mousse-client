import AVFoundation
import Capacitor
import Foundation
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
    private var active: CAPPluginCall?
    private var heard = ""
    private var stopTimer: Timer?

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
        SFSpeechRecognizer.requestAuthorization { status in
            guard status == .authorized else {
                DispatchQueue.main.async { call.reject("Speech recognition was denied", "denied") }
                return
            }
            AVAudioSession.sharedInstance().requestRecordPermission { granted in
                DispatchQueue.main.async {
                    guard granted else { return call.reject("Microphone permission denied", "denied") }
                    self.begin(call)
                }
            }
        }
    }

    private func begin(_ call: CAPPluginCall) {
        guard active == nil else { return call.reject("Already listening", "busy") }
        let onDevice = call.getBool("onDevice") ?? false
        guard let recognizer = recognizer(call.getString("language")), recognizer.isAvailable else {
            return call.reject("Speech recognition is unavailable", "unavailable")
        }
        if onDevice && !recognizer.supportsOnDeviceRecognition {
            return call.reject("On-device recognition is unavailable", "unavailable")
        }
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        request.requiresOnDeviceRecognition = onDevice
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.record, mode: .measurement, options: .duckOthers)
            try session.setActive(true, options: .notifyOthersOnDeactivation)
            let input = engine.inputNode
            input.removeTap(onBus: 0)
            input.installTap(onBus: 0, bufferSize: 1024, format: input.outputFormat(forBus: 0)) { buffer, _ in
                request.append(buffer)
            }
            engine.prepare()
            try engine.start()
        } catch {
            engine.inputNode.removeTap(onBus: 0)
            return call.reject("The microphone could not start", "unavailable")
        }
        active = call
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
            if self.active != nil {
                self.engine.stop()
                self.engine.inputNode.removeTap(onBus: 0)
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

    /// Settles the start() call once and releases the microphone and the recognizer.
    private func settle(text: String = "", error: String? = nil, cancelled: Bool = false) {
        stopTimer?.invalidate()
        stopTimer = nil
        if engine.isRunning { engine.stop() }
        engine.inputNode.removeTap(onBus: 0)
        task?.cancel()
        task = nil
        request = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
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
