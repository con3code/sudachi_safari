//
//  ViewController.swift
//  Shared (App)
//
//  Created by 林向達 on 2026/02/22.
//

import WebKit

#if os(iOS)
import UIKit
typealias PlatformViewController = UIViewController
#elseif os(macOS)
import Cocoa
import SafariServices
typealias PlatformViewController = NSViewController
#endif

let extensionBundleIdentifier = "com.con3.Sudachi-Safari-Demo.Extension"

private enum HostBridgeAction: String {
    case openPreferences = "open-preferences"
    case hostInit = "host-init"
    case downloadFullDictionary = "download-full-dictionary"
    case deleteFullDictionary = "delete-full-dictionary"
    case pollDictionaryProgress = "poll-dictionary-progress"
    case setPersistentCache = "set-persistent-cache"
}

class ViewController: PlatformViewController, WKNavigationDelegate, WKScriptMessageHandler {

    @IBOutlet var webView: WKWebView!
    private let dictionaryManager = HostDictionaryManager()
    private var latestExtensionEnabledState: Bool?

    override func viewDidLoad() {
        super.viewDidLoad()

        self.webView.navigationDelegate = self
        self.dictionaryManager.setStateListener { [weak self] _ in
            DispatchQueue.main.async {
                self?.pushHostStateToWebView()
            }
        }

#if os(iOS)
        self.webView.scrollView.isScrollEnabled = false
#endif

        self.webView.configuration.userContentController.add(self, name: "controller")
        self.webView.loadFileURL(
            Bundle.main.url(forResource: "Main", withExtension: "html")!,
            allowingReadAccessTo: Bundle.main.resourceURL!
        )
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
#if os(iOS)
        webView.evaluateJavaScript("show('ios')")
        pushHostStateToWebView()
#elseif os(macOS)
        webView.evaluateJavaScript("show('mac')")
        SFSafariExtensionManager.getStateOfSafariExtension(withIdentifier: extensionBundleIdentifier) { [weak self] state, error in
            guard let self = self, let state = state, error == nil else {
                return
            }

            DispatchQueue.main.async {
                self.latestExtensionEnabledState = state.isEnabled
                if #available(macOS 13, *) {
                    webView.evaluateJavaScript("show('mac', \(state.isEnabled), true)")
                } else {
                    webView.evaluateJavaScript("show('mac', \(state.isEnabled), false)")
                }
                self.pushHostStateToWebView()
            }
        }
#endif
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any],
              let actionValue = body["action"] as? String,
              let action = HostBridgeAction(rawValue: actionValue) else {
#if os(macOS)
            if let simple = message.body as? String, simple == HostBridgeAction.openPreferences.rawValue {
                openPreferences()
            }
#endif
            return
        }

        handleHostAction(action, body: body)
    }

    private func handleHostAction(_ action: HostBridgeAction, body: [String: Any]) {
        switch action {
        case .openPreferences:
#if os(macOS)
            openPreferences()
#else
            break
#endif
        case .hostInit:
            pushHostStateToWebView()
        case .downloadFullDictionary:
            dictionaryManager.startDownload()
        case .deleteFullDictionary:
            dictionaryManager.deleteDictionary()
        case .pollDictionaryProgress:
            pushHostStateToWebView()
        case .setPersistentCache:
            let enabled = (body["enabled"] as? Bool) ?? false
            SudachiSettingsStore.shared.persistentCacheEnabled = enabled
            pushHostStateToWebView()
        }
    }

#if os(macOS)
    private func openPreferences() {
        SFSafariApplication.showPreferencesForExtension(withIdentifier: extensionBundleIdentifier) { error in
            guard error == nil else {
                return
            }

            DispatchQueue.main.async {
                NSApp.terminate(self)
            }
        }
    }
#endif

    private func pushHostStateToWebView() {
        let state = dictionaryManager.currentState()
        SudachiSettingsStore.shared.preferredEngine = .full
        var payload: [String: Any] = [
            "preferred_engine": SudachiEngine.full.rawValue,
            "dictionary": [
                "exists": state.exists,
                "path": state.path,
                "size": state.size,
                "downloaded_at": state.downloadedAt
            ],
            "download": [
                "is_downloading": state.isDownloading,
                "progress": state.progress,
                "message": state.message
            ],
            "persistent_cache_enabled": SudachiSettingsStore.shared.persistentCacheEnabled
        ]
        if let latestExtensionEnabledState {
            payload["extension_enabled"] = latestExtensionEnabledState
        }

        guard
            let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
            let json = String(data: data, encoding: .utf8)
        else {
            return
        }
        webView.evaluateJavaScript("window.__sudachiHostUpdate(\(json));", completionHandler: nil)
    }
}
