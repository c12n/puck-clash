import SwiftUI
import WebKit

struct ContentView: View {
    var body: some View {
        GameWebView()
            .ignoresSafeArea(edges: .bottom)
            .background(Color(red: 0.04, green: 0.10, blue: 0.18))
    }
}

struct GameWebView: UIViewRepresentable {
    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default() // keeps the saved game
        let webView = WKWebView(frame: .zero, configuration: config)
        webView.isOpaque = false
        webView.backgroundColor = UIColor(red: 0.04, green: 0.10, blue: 0.18, alpha: 1)
        webView.scrollView.backgroundColor = webView.backgroundColor
        let bundle = Bundle.main.bundleURL
        let candidates = [
            bundle.appendingPathComponent("Web/index.html"),
            bundle.appendingPathComponent("index.html"),
        ]
        if let index = candidates.first(where: { FileManager.default.fileExists(atPath: $0.path) }) {
            webView.loadFileURL(index, allowingReadAccessTo: bundle)
        } else {
            webView.loadHTMLString(
                "<body style='background:#071a2e;color:#fff;font-family:sans-serif'>" +
                "<h1>Puck Clash</h1><p>Game files missing from the app bundle.</p></body>",
                baseURL: nil)
        }
        return webView
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}
}
