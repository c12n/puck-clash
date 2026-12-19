import SwiftUI

// Puck Clash for iOS. Copyright (c) 2026 c12n Apps. MIT licensed.
// The game itself is bundled in Web/ so it plays offline, and it
// fetches live NHL data from the self-hosted Puck Clash server.
@main
struct PuckClashApp: App {
    var body: some Scene {
        WindowGroup {
            ContentView()
        }
    }
}
