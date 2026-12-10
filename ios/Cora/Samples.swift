import CoraKit
import Foundation

/// Sample data for the simulator screenshots (`CORA_DEMO=1`), the same as the Mac app's.
enum Samples {
    static let now = Date()
    private static let italian = ProcessInfo.processInfo.environment["CORA_DEMO_LOCALE"] == "it"
    private static func l(_ en: String, _ it: String) -> String { italian ? it : en }

    static func days(_ base: Int) -> [DayTokens] {
        (0..<30).map { index in
            let date = Calendar.current.date(byAdding: .day, value: index - 29, to: now)!
            let day = ISO8601DateFormatter.string(from: date, timeZone: .current, formatOptions: [.withFullDate])
            let wave = Int((sin(Double(index) / 3) + 1.3) * Double(base) * (index % 6 == 5 ? 0.3 : 1))
            return try! JSONDecoder().decode(DayTokens.self, from: Data(#"{"day":"\#(day)","tokensIn":\#(wave * 4 / 5),"tokensOut":\#(wave / 5),"turns":\#(max(1, wave / 9000))}"#.utf8))
        }
    }

    static func usage(_ base: Int) -> AgentUsage {
        let list = days(base)
        let sum = { (slice: ArraySlice<DayTokens>) in Tokens(tokensIn: slice.map(\.tokensIn).reduce(0, +), tokensOut: slice.map(\.tokensOut).reduce(0, +), turns: slice.map(\.turns).reduce(0, +)) }
        return AgentUsage(today: sum(list.suffix(1)), week: sum(list.suffix(7)), month: sum(list[...]), days: list)
    }

    /// About five months of daily usage for the heatmaps: quiet weekends, a busy stretch, a pause.
    static let history: UsageHistory = {
        let bases = [("ag_buzz", 2_400_000), ("ag_ada", 900_000), ("ag_nico", 1_300_000), ("ag_radix", 300_000)]
        let today = Heatmap.dayKey(now, timeZone: .current)
        var rows: [UsageHistory.Row] = []
        for (offset, (agent, base)) in bases.enumerated() {
            let span = offset == 0 ? 365 : 150 - offset * 35
            for index in 0..<span {
                let date = Calendar.current.date(byAdding: .day, value: index - span + 1, to: now)!
                let weekday = Calendar.current.component(.weekday, from: date)
                if (index * 7 + offset * 3) % 11 == 0 || (index > 40 && index < 48 && offset != 0) { continue }
                let wave = (sin(Double(index + offset * 5) / 6) + 1.25) * (index > span - 30 ? 1.6 : 1)
                let total = Int(Double(base) * wave * (weekday == 1 || weekday == 7 ? 0.25 : 1))
                rows.append(UsageHistory.Row(agentId: agent, day: Heatmap.dayKey(date, timeZone: .current), tokensIn: total * 4 / 5, tokensOut: total / 5, turns: max(1, total / 40_000)))
            }
        }
        return UsageHistory(today: today, usage: rows)
    }()

    static let thinking = Step(kind: .thinking, at: now.addingTimeInterval(-40),
                               text: l("Revenue is up in two regions out of three: I lead the summary with that and keep the details for page 4.",
                                       "I ricavi crescono in due regioni su tre: apro il riepilogo con questo dato e lascio i dettagli a pagina 4."))

    static let steps: [String: [Step]] = ["tr_buzz": [
        Step(kind: .note, at: now.addingTimeInterval(-180), text: l("Goal: the quarterly report is drafted and checked", "Obiettivo: bozza del report trimestrale verificata")),
        Step(kind: .thinking, at: now.addingTimeInterval(-150), text: l("The sales sheet has the three months already: I group them by region before drawing the charts.", "Il foglio vendite ha già i tre mesi: li raggruppo per area prima di preparare i grafici.")),
        Step(kind: .tool, at: now.addingTimeInterval(-120), name: "shell", args: "{command: \"python3 build_report.py --quarter Q3\"}", result: "report.pdf: 12 pages\ncharts: 6\nchecks: all passed"),
        Step(kind: .text, at: now.addingTimeInterval(-60), text: l("Figures are in. Now the summary for the team.", "Dati verificati. Ora preparo la sintesi per il team.")),
        thinking,
    ]]

    static func items(_ texts: [String]) -> [Plan.Item] { texts.enumerated().map { Plan.Item(id: "item_\($0.offset)", text: $0.element) } }

    static let planItems = items([
        l("Collect the sales figures", "Raccogli i dati di vendita"),
        l("Check them against the invoices", "Verifica i totali con le fatture"),
        l("Draw the charts", "Prepara i grafici"),
        l("Write the summary", "Scrivi il riepilogo"),
        l("Share the report with the team", "Condividi il report con il team"),
    ])

    static let plans: PlanBoard = {
        let buzz = Plan(id: "plan_buzz", agentId: "ag_buzz", agentName: "Buzz", color: "#f2a93b", channelId: "1000000000000000001",
                        threadName: l("Quarterly report", "Report trimestrale"), link: "https://discord.com/channels/1/2",
                        name: l("Q3 report for the team", "Report Q3 per il team"), status: .active, items: planItems, done: 3, updatedAt: now.addingTimeInterval(-240),
                        tasks: [Plan.Reasoned(id: planItems[0].id, text: planItems[0].text, count: 38), Plan.Reasoned(id: planItems[1].id, text: planItems[1].text, count: 12), Plan.Reasoned(id: planItems[2].id, text: planItems[2].text, count: 5), Plan.Reasoned(id: planItems[3].id, text: planItems[3].text, count: 3)])
        let ada = Plan(id: "plan_ada", agentId: "ag_ada", agentName: "Ada", color: "#4f9cf7", channelId: "1000000000000000002",
                       threadName: l("Website launch", "Lancio sito web"),
                       name: l("Launch the new website", "Pubblica il nuovo sito"), status: .blocked,
                       items: items([
                           l("Check every page on mobile", "Verifica tutte le pagine su mobile"),
                           l("Fix the broken links", "Sistema i link rotti"),
                           l("Client approves the home page", "Approvazione della home page"),
                       ]), done: 2,
                       blockedReason: l("Waiting for the client to approve the home page", "In attesa dell'approvazione finale sulla home page"), updatedAt: now.addingTimeInterval(-3600 * 2))
        let history = [
            Plan(id: "plan_h1", agentId: "ag_nico", agentName: "Nico", color: "#e05aa5", channelId: "1571",
                 threadName: "Newsletter", name: l("Send the November newsletter", "Invia la newsletter di novembre"), status: .completed,
                 items: items([l("Write the draft", "Scrivi la bozza"), l("Proofread it", "Rileggi il testo"), l("Schedule the send", "Programma l'invio")]), done: 3, updatedAt: now.addingTimeInterval(-86400)),
            Plan(id: "plan_h2", agentId: "ag_buzz", agentName: "Buzz", color: "#f2a93b", channelId: "1572",
                 threadName: l("Supplier invoices", "Fatture fornitori"), name: l("Reconcile October invoices", "Riconcilia le fatture di ottobre"), status: .completed,
                 items: items([l("Download the invoices", "Scarica le fatture"), l("Match them to payments", "Abbina ai pagamenti"), l("Flag the differences", "Segnala le differenze")]), done: 3, updatedAt: now.addingTimeInterval(-86400 * 1.4)),
            Plan(id: "plan_h3", agentId: "ag_radix", agentName: "Radix", color: "#3fbf8f", channelId: "1573",
                 threadName: l("Office move", "Trasloco ufficio"), name: l("Book the movers", "Prenota il trasloco"), status: .closed,
                 items: items([l("Get three quotes", "Chiedi tre preventivi"), l("Pick a date", "Scegli la data"), l("Confirm the booking", "Conferma la prenotazione")]), done: 1, updatedAt: now.addingTimeInterval(-86400 * 3)),
        ]
        return PlanBoard(open: [buzz, ada], history: history, next: "older")
    }()

    /// The reasoning linked to the summary step of Buzz's plan, opened in the plan screenshot.
    static let planReasoning: [String: [Step]] = ["plan_buzz/item_3": [
        Step(kind: .thinking, at: now.addingTimeInterval(-300), text: l("Revenue is up in two regions out of three: the summary opens with that and leaves the details to the charts.", "I ricavi salgono in due aree su tre: apro la sintesi da qui e rimando i dettagli ai grafici.")),
        Step(kind: .tool, at: now.addingTimeInterval(-200), name: "shell", args: "{command: \"python3 summary.py --quarter Q3\"}", result: "summary.md: 310 words\nfigures checked: 42 of 42"),
        Step(kind: .text, at: now.addingTimeInterval(-120), text: l("Summary drafted. Next: share the report with the team.", "Sintesi pronta. Prossimo passo: condividere il report con il team.")),
    ]]

    static let snapshot: Snapshot = {
        let reset5h = now.addingTimeInterval(2 * 3600 + 600), resetWeek = now.addingTimeInterval(3 * 86400 + 4 * 3600)
        let claude = Account(id: "sub_claude", provider: "claude", label: "Claude Max", email: "alex@example.com", plan: "max",
            usage: QuotaUsage(windows: [QuotaWindow(id: "five_hour", kind: .session, usedPercent: 38, resetsAt: reset5h), QuotaWindow(id: "seven_day", kind: .weekly, usedPercent: 71, resetsAt: resetWeek),
                                        QuotaWindow(id: "weekly:fable", kind: .weekly, group: "Fable", usedPercent: 22, resetsAt: resetWeek)]), agentIds: ["ag_buzz", "ag_ada"])
        let codex = Account(id: "sub_codex", provider: "codex", label: "ChatGPT Pro", email: "alex@example.com", plan: "pro",
            usage: QuotaUsage(windows: [QuotaWindow(id: "codex:primary", kind: .session, usedPercent: 84, resetsAt: now.addingTimeInterval(41 * 60)), QuotaWindow(id: "codex:secondary", kind: .weekly, usedPercent: 46, resetsAt: resetWeek)]), agentIds: ["ag_nico"])
        let gemini = Account(id: "sub_gemini", provider: "gemini", label: "Gemini", email: "alex@example.com", plan: "pro",
            usage: QuotaUsage(windows: [QuotaWindow(id: "gemini:daily", kind: .custom, usedPercent: 12, resetsAt: now.addingTimeInterval(9 * 3600), minutes: 1440)]), agentIds: [])
        let kimi = Account(id: "sub_kimi", provider: "kimi", label: "Kimi", email: "agents@example.com", usage: QuotaUsage(state: "unavailable", windows: [], issue: "AUTH_REQUIRED"), agentIds: ["ag_radix"])
        let claudeBuzz = Account(id: "sub_claude_buzz", provider: "claude", label: "", email: "buzz@example.com", plan: "max",
            usage: QuotaUsage(windows: [QuotaWindow(id: "five_hour", kind: .session, usedPercent: 30, resetsAt: now.addingTimeInterval(6700)), QuotaWindow(id: "seven_day", kind: .weekly, usedPercent: 12, resetsAt: resetWeek)]), agentIds: ["ag_ada"])
        let grok = Account(id: "sub_grok", provider: "grok", label: "Grok", email: "alex@example.com",
            usage: QuotaUsage(windows: [QuotaWindow(id: "grok:weekly", kind: .weekly, usedPercent: 1, resetsAt: now.addingTimeInterval(6 * 86400))]), agentIds: [])
        let muse = Account(id: "sub_muse", provider: "muse", label: "Meta", email: "alex@example.com",
            usage: QuotaUsage(windows: [QuotaWindow(id: "muse:weekly", kind: .weekly, usedPercent: 93, resetsAt: now.addingTimeInterval(4 * 86400 + 9 * 3600))]), agentIds: [])
        let ollama = Account(id: "sub_ollama", provider: "ollama", label: "Ollama Cloud", email: "alex@example.com",
            usage: QuotaUsage(windows: [QuotaWindow(id: "ollama:monthly", kind: .custom, usedPercent: 21, resetsAt: now.addingTimeInterval(25 * 86400), minutes: 43200)]), agentIds: [])
        let deepseek = Account(id: "provider_deepseek", provider: "deepseek", label: "DeepSeek", server: true,
            usage: QuotaUsage(windows: [], balances: [Balance(kind: "total", currency: "USD", amount: "14.90"), Balance(kind: "granted", currency: "USD", amount: "0.00"), Balance(kind: "topped-up", currency: "USD", amount: "14.90")]), agentIds: [])
        let live = LiveTrace(traceId: "tr_buzz", channelId: "1000000000000000001", threadName: l("Quarterly report", "Report trimestrale"), link: "https://discord.com/channels/1/2",
                             startedAt: now.addingTimeInterval(-195), model: "claude/claude-opus-5-5",
                             goal: l("The quarterly report is drafted, checked against the invoices and ready to share.", "Il report trimestrale è verificato con le fatture ed è pronto da condividere."),
                             tokensIn: 184_200, tokensOut: 12_900, stepCount: 42, lastStep: thinking)
        let threads = [
            ThreadInfo(id: "1000000000000000001", name: l("Quarterly report", "Report trimestrale"), status: "active", lastAt: now, reasoning: thinking.text, tokensIn: 184_200, tokensOut: 12_900),
            ThreadInfo(id: "1000000000000000002", name: l("Website launch", "Lancio sito web"), listening: false, status: "ended", lastAt: now.addingTimeInterval(-3600 * 3),
                       reasoning: l("Every page works on mobile; the home page waits for the client.", "Tutte le pagine funzionano su mobile; la home page attende l'ok finale.")),
        ]
        let agents = [
            Agent(id: "ag_buzz", name: "Buzz", color: "#f2a93b", model: "claude/claude-opus-5-5", state: .working, accountIds: ["sub_claude"], usage: usage(52_000), live: [live], threads: threads),
            Agent(id: "ag_ada", name: "Ada", color: "#4f9cf7", model: "claude/claude-sonnet-5", state: .listening, accountIds: ["sub_claude"], usage: usage(31_000), threads: [threads[1]]),
            Agent(id: "ag_nico", name: "Nico", color: "#e05aa5", model: "codex/gpt-6", state: .idle, accountIds: ["sub_codex"], usage: usage(18_000)),
            Agent(id: "ag_radix", name: "Radix", color: "#3fbf8f", enabled: false, model: "hermes/kimi-k3", state: .off, accountIds: ["sub_kimi"], usage: usage(4_000)),
        ]
        return Snapshot(space: .init(name: "acme", origin: "https://acme.usecora.space"), user: .init(id: "u_alex", name: "Alex", email: "alex@example.com", role: "owner"), accounts: [claude, claudeBuzz, codex, grok, muse, gemini, kimi, ollama, deepseek], agents: agents, plans: plans,
                        requests: ProcessInfo.processInfo.environment["CORA_DEMO_QUESTIONS"] == "1" ? requests : [])
    }()

    /// Agents waiting for an answer, for the Questions screenshots.
    static let requests: [ChoiceRequest] = [
        ChoiceRequest(id: "ch_0a1b2c3d4e5f", agentId: "ag_buzz", agentName: "Buzz", color: "#f2a93b", channelId: "1000000000000000001",
                      threadName: l("Quarterly report", "Report trimestrale"),
                      link: "https://discord.com/channels/1/2",
                      question: l("The report is checked against the invoices. Shall I send it to the client now or wait for your review?",
                                  "Il report è verificato con le fatture. Lo invio subito al cliente o aspetto la tua revisione?"),
                      choices: [l("Send it now", "Invia ora"), l("Wait for my review", "Aspetta il mio ok"), l("Don't send", "Non inviare")],
                      askedAt: now.addingTimeInterval(-240)),
        ChoiceRequest(id: "ch_6f5e4d3c2b1a", agentId: "ag_ada", agentName: "Ada", color: "#4f9cf7", channelId: "1000000000000000002",
                      threadName: l("Website launch", "Lancio sito web"),
                      question: l("Every page passed on staging. Publish the site?", "Tutte le pagine passano su staging. Pubblico il sito?"),
                      choices: [l("Yes", "Sì"), l("No", "No")], askedAt: now.addingTimeInterval(-1500)),
    ]

    /// A thread's turns for the screenshots: the running one (shown live from the snapshot) and an earlier finished one.
    static func threadDetail(_ id: String) -> ThreadDetail? {
        let iso = ISO8601DateFormatter()
        let at = { (seconds: Double) in iso.string(from: now.addingTimeInterval(seconds)) }
        let threadName = l("Quarterly report", "Report trimestrale")
        let goal = l("Collect the sales figures for the Q3 report.", "Raccogli i dati di vendita per il report Q3.")
        let output = l("The sales figures for July, August and September are in sales-q3.csv.", "I dati di vendita di luglio, agosto e settembre sono in sales-q3.csv.")
        let thinkingText = l("The CRM export has the three months: I read it and total the figures per region.", "L'export CRM contiene i tre mesi: lo leggo e calcolo i totali per area.")
        let textDone = l("The Q3 figures are ready.", "I dati Q3 sono pronti.")
        let json = #"""
        {"thread":{"id":"\#(id)","name":"\#(threadName)","link":"https://discord.com/channels/1/2"},
         "traces":[
          {"id":"tr_buzz","agentId":"ag_buzz","agentName":"Buzz","kind":"chat","channelId":"\#(id)","startedAt":"\#(at(-195))","status":"running","steps":[]},
          {"id":"tr_buzz_0","agentId":"ag_buzz","agentName":"Buzz","kind":"chat","channelId":"\#(id)","startedAt":"\#(at(-1500))","endedAt":"\#(at(-1320))","status":"ok",
           "goal":"\#(goal)",
           "output":"\#(output)",
           "steps":[
            {"type":"thinking","at":"\#(at(-1490))","text":"\#(thinkingText)"},
            {"type":"tool","at":"\#(at(-1440))","name":"shell","args":{"command":"python3 export.py --quarter Q3"},"result":"sales-q3.csv: 1,284 rows"},
            {"type":"text","at":"\#(at(-1330))","text":"\#(textDone)"}]}]}
        """#
        return try? JSONDecoder().decode(ThreadDetail.self, from: Data(json.utf8))
    }
}
