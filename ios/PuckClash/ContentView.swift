import SwiftUI
import WebKit

struct ContentView: View {
    var body: some View {
        ZStack(alignment: .bottom) {
            GameWebView()
                .ignoresSafeArea(edges: .bottom)
            LiquidGlassBar()
                .padding(.horizontal, 18)
                .padding(.bottom, 10)
        }
        .background(Color(red: 0.04, green: 0.10, blue: 0.18))
    }
}

/// Native Liquid Glass chrome over the game. On iOS 26 and later this
/// uses the real glassEffect material; older systems fall back to a
/// translucent material with the same shape.
struct LiquidGlassBar: View {
    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "hockey.puck.fill")
                .font(.title3)
            VStack(alignment: .leading, spacing: 0) {
                Text("Puck Clash")
                    .font(.headline)
                Text("Live NHL cards, packs and fantasy")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer()
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 12)
        .modifier(GlassSurface())
    }
}

struct GlassSurface: ViewModifier {
    @ViewBuilder
    func body(content: Content) -> some View {
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            content.glassEffect(.regular, in: Capsule())
        } else {
            fallback(content)
        }
        #else
        fallback(content)
        #endif
    }

    private func fallback(_ content: Content) -> some View {
        Group {
            content
                .background(.ultraThinMaterial, in: Capsule())
                .overlay(
                    Capsule().strokeBorder(
                        Color.white.opacity(0.28), lineWidth: 1))
                .shadow(color: .black.opacity(0.28), radius: 16, y: 6)
        }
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
