import Foundation
import Testing
@testable import CoraKit

@Suite struct PanelLinkTests {
    @Test(arguments: [
        "https://claude.ai/oauth/authorize", "https://claude.ai/oauth/authorize?opaque-challenge",
        "https://claude.com/cai/oauth/authorize?code=true&state=fixture",
        "https://platform.claude.com/oauth/authorize?client_id=fixture",
        "https://console.anthropic.com/oauth/authorize?client_id=fixture",
        "https://accounts.google.com/o/oauth2/auth?response_type=code&state=fixture",
        "https://auth.openai.com/codex/device",
        "https://accounts.x.ai/oauth2/device?user_code=TEST-ONLY",
        "https://auth.meta.com/oauth/device/?code=TEST-ONLY",
        "https://chat.qwen.ai/authorize?user_code=TEST-ONLY",
        "https://www.kimi.ai/code/authorize_device?user_code=TEST-ONLY",
        "https://console.mistral.ai/vibe/sign-in?complete_token=fixture",
        "https://ollama.com/connect?name=fixture",
        "https://login.tailscale.com/a/fixture",
        "https://github.com/apps/fixture/installations/new",
        "https://app.asana.com/-/oauth_authorize?client_id=fixture",
        "https://linear.app/oauth/authorize?response_type=code",
        "https://discord.com/oauth2/authorize?scope=bot",
        "https://example.test/tenant/custom?client_id=fixture&response_type=code",
        "https://example.test/oauth2/v2.0/authorize",
        "https://ACCOUNTS.GOOGLE.COM:443/o/oauth2/v2/auth?client_id=fixture"
    ])
    func authorizationStartsOutsideThePanel(_ address: String) throws {
        let url = try #require(URL(string: address))
        #expect(!PanelLink.opensInApp(url, preference: true))
        #expect(!PanelLink.opensInApp(url, preference: false))
    }

    @Test(arguments: [
        "https://claude.ai/chat/example",
        "https://claude.ai/oauth/callback?code=fixture", "https://accounts.google.com/gsi/transform?state=fixture",
        "https://example.test/?next=https://claude.ai/oauth/authorize?state=fixture",
        "https://example.test/docs/oauth/tutorial", "https://example.test/oauth/callback?code=fixture",
        "https://claude.ai.example.test/chat?state=fixture",
        "https://user@claude.ai/oauth/authorize?state=fixture",
        "https://claude.ai:8443/oauth/authorize?state=fixture",
        "http://claude.ai/oauth/authorize?state=fixture",
        "http://127.0.0.1:4370/desktop", "about:blank"
    ])
    func ordinaryTabsRespectThePreference(_ address: String) throws {
        let url = try #require(URL(string: address))
        #expect(PanelLink.opensInApp(url, preference: true))
        #expect(!PanelLink.opensInApp(url, preference: false))
    }

    @Test func explicitSignInAcceptsNewProvidersAndOnlyLocalLoopbackHandoffs() throws {
        let local = try #require(URL(string: "http://127.0.0.1:4370"))
        let external = try #require(URL(string: "https://new.example.test/custom-login"))
        let handoff = try #require(URL(string: "http://127.0.0.1:4370/#/authorize-browser/fixture"))
        #expect(PanelLink.browserDestination(external, from: local))
        #expect(PanelLink.browserDestination(handoff, from: local))
        #expect(!PanelLink.browserDestination(handoff, from: external))
        for value in ["javascript:void(0)", "file:///tmp/test", "cora://connect", "https://user@example.test",
                      "http://example.test/login", "http://127.0.0.1:4371/#/authorize-browser/test", "http://127.0.0.1:4370/other"] {
            let url = try #require(URL(string: value))
            #expect(!PanelLink.browserDestination(url, from: local))
        }
    }

    @Test func initialPanelChoiceOpensRemoteDirectlyWithoutLocalSpace() throws {
        let remote = try #require(URL(string: "https://notseb.usecora.space"))
        let local = try #require(URL(string: "http://127.0.0.1:4370"))

        #expect(PanelLink.initialChoice(selected: remote, localExists: false, remotes: [remote]) == .remote(remote))
        #expect(PanelLink.initialChoice(selected: nil, localExists: false, remotes: [remote]) == .remote(remote))
        #expect(PanelLink.initialChoice(selected: remote, localExists: true, remotes: [remote]) == .remote(remote))
        #expect(PanelLink.initialChoice(selected: local, localExists: true, remotes: [remote]) == .local)
        #expect(PanelLink.initialChoice(selected: nil, localExists: true, remotes: [remote]) == .local)
        #expect(PanelLink.initialChoice(selected: nil, localExists: false, remotes: []) == .welcome)
    }
}
