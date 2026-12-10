import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import Quickshell
import Quickshell.Io
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Model.js" as Model

Panel {
  id: root
  moduleName: "cora.bar"
  ipcTarget: "cora.bar"
  manageIpc: false

  property double nowMs: Date.now()
  property bool centredOnBar: false

  readonly property bool vertical: bar ? bar.vertical : false
  readonly property int barSize: bar ? bar.barSize : Style.bar.sizeHorizontal
  readonly property color foreground: bar ? bar.foreground : Commons.Color.foreground
  readonly property color urgent: bar ? bar.urgent : Commons.Color.urgent
  readonly property color warningColor: Commons.Color.warning
  readonly property color normalBarFill: "#34d399"
  readonly property color brandAccent: "#f2a93b"
  readonly property color dim: Qt.darker(foreground, 1.55)
  readonly property color surfaceCard: Qt.rgba(foreground.r, foreground.g, foreground.b, 0.05)
  readonly property color surfaceBorder: Qt.rgba(foreground.r, foreground.g, foreground.b, 0.11)
  readonly property color surfaceTrack: Qt.rgba(foreground.r, foreground.g, foreground.b, 0.14)
  readonly property string fontFamily: bar ? bar.fontFamily : Style.font.family

  readonly property bool stackedWindows: setting("stackedWindows", true) !== false
  readonly property int maxGroups: Math.max(1, Math.min(12, Number(setting("maxGroups", 6)) || 6))

  readonly property string statePath: {
    var rt = Quickshell.env("XDG_RUNTIME_DIR")
    if (rt && rt.length > 0) return rt + "/cora/bar-state.json"
    var cacheHome = Quickshell.env("XDG_CACHE_HOME")
    if (cacheHome && cacheHome.length > 0) return cacheHome + "/cora/bar-state.json"
    return Quickshell.env("HOME") + "/.cache/cora/bar-state.json"
  }

  WatchedFile {
    id: stateFile
    path: root.statePath
  }

  readonly property var cora: Model.parseState(stateFile.text)
  readonly property var visibleGroups: Model.visibleBarGroups(cora, maxGroups)
  readonly property string worstLevel: Model.worstLevel(cora)
  readonly property bool hasSpaces: cora.spaces && cora.spaces.length > 0
  readonly property string primaryTitle: hasSpaces ? (cora.spaces[0].name || "Cora") : "Cora"

  function levelColor(level, baseColor) {
    if (level === "critical") return root.urgent
    if (level === "warning") return root.warningColor
    return baseColor
  }

  function barFillColor(level) {
    if (level === "critical") return root.urgent
    if (level === "warning") return root.warningColor
    return root.normalBarFill
  }

  function coraCommand() {
    var cmd = cora && cora.appCommand ? String(cora.appCommand).trim() : ""
    return cmd.length > 0 ? cmd : "cora"
  }

  function launchCora(mode) {
    var args = [coraCommand()]
    if (mode && String(mode).length > 0) {
      args.push("--mode")
      args.push(String(mode))
    }
    Quickshell.execDetached(args)
  }

  function refreshCora() {
    stateFile.reread()
    root.nowMs = Date.now()
    if (cora.running) {
      Quickshell.execDetached([coraCommand(), "--refresh"])
    }
  }

  function togglePin(server, accountId) {
    if (!server || !accountId) return
    Quickshell.execDetached([coraCommand(), "--toggle-pin", String(server), String(accountId)])
  }

  function inMiddleOfBar() {
    var win = root.QsWindow.window
    if (!win) return false
    var at = root.mapToItem(null, root.width / 2, root.height / 2)
    var span = root.vertical ? win.height : win.width
    var mid = root.vertical ? at.y : at.x
    return span > 0 && mid > span / 3 && mid < span * 2 / 3
  }

  function openPanel() {
    root.centredOnBar = root.inMiddleOfBar()
    root.nowMs = Date.now()
    stateFile.reread()
    root.open()
    if (root.centredOnBar) Qt.callLater(function() {
      if (root.opened && root.bar && typeof root.bar.setCenterHoverRevealSuppressed === "function") {
        root.bar.setCenterHoverRevealSuppressed(true)
      }
    })
  }

  function togglePanel() {
    if (root.opened) root.close()
    else root.openPanel()
  }

  onOpenedChanged: {
    if (!opened && centredOnBar && bar && typeof bar.setCenterHoverRevealSuppressed === "function") {
      bar.setCenterHoverRevealSuppressed(false)
    } else if (opened) {
      root.nowMs = Date.now()
      stateFile.reread()
      Qt.callLater(function() { if (keyCatcher) keyCatcher.forceActiveFocus() })
    }
  }

  Timer {
    interval: 15000
    running: true
    repeat: true
    onTriggered: {
      root.nowMs = Date.now()
      stateFile.reread()
    }
  }

  IpcHandler {
    target: root.ipcTarget
    function open(): void { root.openPanel() }
    function close(): void { root.close() }
    function show(): void { root.openPanel() }
    function hide(): void { root.close() }
    function toggle(): void { root.togglePanel() }
    function refresh(): string { root.refreshCora(); return "ok" }
  }

  implicitWidth: button.implicitWidth
  implicitHeight: button.implicitHeight

  WidgetButton {
    id: button
    anchors.fill: parent
    bar: root.bar
    labelVisible: false
    hasVisualContent: true
    active: root.cora.running && root.worstLevel === "critical"
    dimmed: !root.cora.running
    fixedWidth: root.vertical ? root.barSize : Math.max(Style.bar.iconSlot, Math.round(barRow.implicitWidth + Style.space(14)))
    fixedHeight: root.vertical ? Style.bar.iconSlot : root.barSize
    tooltipText: root.opened ? "" : Model.summaryTooltip(root.cora)

    onPressed: function(b) {
      if (b === Qt.RightButton) {
        root.launchCora("panel")
      } else if (b === Qt.MiddleButton) {
        root.refreshCora()
      } else {
        root.togglePanel()
      }
    }

    Row {
      id: barRow
      anchors.centerIn: parent
      spacing: Style.space(8)

      CoraMark {
        anchors.verticalCenter: parent.verticalCenter
        iconSize: Math.min(16, Math.max(13, Style.bar.iconSize))
        color: root.barForeground
        accentColor: root.brandAccent
        workingCount: root.cora.running ? root.cora.workingCount : 0
        dimmed: !root.cora.running
      }

      Repeater {
        model: (!root.vertical && root.cora.running) ? root.visibleGroups : []

        Row {
          id: groupRow
          required property var modelData
          anchors.verticalCenter: parent.verticalCenter
          spacing: Style.space(4)

          ProviderGlyph {
            anchors.verticalCenter: parent.verticalCenter
            provider: groupRow.modelData.provider || ""
            providerName: groupRow.modelData.providerName || ""
            iconSize: 13
            color: root.barForeground
            fontFamily: root.fontFamily
          }

          Repeater {
            model: groupRow.modelData.items || []

            Item {
              id: subSlot
              required property var modelData
              readonly property bool useStacked: root.stackedWindows && modelData.lines && modelData.lines.length > 1
              anchors.verticalCenter: parent.verticalCenter
              implicitWidth: useStacked ? stackedCol.implicitWidth : singleVal.implicitWidth
              implicitHeight: useStacked ? stackedCol.implicitHeight : singleVal.implicitHeight
              width: implicitWidth
              height: implicitHeight

              Column {
                id: stackedCol
                visible: subSlot.useStacked
                anchors.centerIn: parent
                spacing: -1

                Repeater {
                  model: subSlot.useStacked ? subSlot.modelData.lines : []

                  Row {
                    id: lineRow
                    required property var modelData
                    spacing: Style.space(2)

                    Text {
                      textFormat: Text.PlainText
                      text: lineRow.modelData.tag || ""
                      color: root.barForeground
                      opacity: 0.62
                      font.family: root.fontFamily
                      font.pixelSize: 8
                      font.weight: Font.Medium
                      anchors.baseline: lineVal.baseline
                    }

                    Text {
                      id: lineVal
                      textFormat: Text.PlainText
                      text: lineRow.modelData.value || ""
                      color: root.levelColor(lineRow.modelData.level, root.barForeground)
                      font.family: root.fontFamily
                      font.pixelSize: 9.5
                      font.weight: Font.DemiBold
                    }
                  }
                }
              }

              Text {
                id: singleVal
                visible: !subSlot.useStacked
                anchors.centerIn: parent
                textFormat: Text.PlainText
                text: subSlot.modelData.value || "–"
                color: root.levelColor(subSlot.modelData.level, root.barForeground)
                font.family: root.fontFamily
                font.pixelSize: Style.font.caption
                font.weight: Font.DemiBold
              }
            }
          }
        }
      }
    }
  }

  KeyboardPanel {
    id: panel
    anchorItem: button
    owner: root
    bar: root.bar
    open: root.opened
    centerOnBar: root.centredOnBar
    focusTarget: keyCatcher
    contentWidth: panel.fittedContentWidth(Style.space(384))
    contentHeight: panel.fittedContentHeight(column.implicitHeight + Style.space(4), Style.space(580))

    PanelKeyCatcher {
      id: keyCatcher
      anchors.fill: parent
      onCloseRequested: root.close()
      onTabRequested: function(direction) { root.switchPanel(direction) }
      onTextKey: function(key) {
        var lower = String(key || "").toLowerCase()
        if (lower === "r") root.refreshCora()
        else if (lower === "o") { root.launchCora("panel"); root.close() }
      }

      Flickable {
        id: panelFlick
        anchors.fill: parent
        contentWidth: width
        contentHeight: column.implicitHeight
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        flickableDirection: Flickable.VerticalFlick
        interactive: contentHeight > height
        ScrollBar.vertical: ScrollBar { policy: ScrollBar.AsNeeded }

        Column {
          id: column
          x: Style.space(2)
          width: panelFlick.width - Style.space(4)
          spacing: Style.space(10)

          // ---- Hero header --------------------------------------------------
          RowLayout {
            width: parent.width
            spacing: Style.space(10)

            CoraMark {
              iconSize: 22
              color: root.foreground
              accentColor: root.brandAccent
              workingCount: root.cora.running ? root.cora.workingCount : 0
              dimmed: !root.cora.running
              Layout.alignment: Qt.AlignVCenter
            }

            ColumnLayout {
              Layout.fillWidth: true
              spacing: Style.space(1)

              Text {
                textFormat: Text.PlainText
                Layout.fillWidth: true
                text: root.primaryTitle
                color: root.foreground
                font.family: root.fontFamily
                font.pixelSize: Style.font.title
                font.weight: Font.DemiBold
                elide: Text.ElideRight
              }

              Text {
                textFormat: Text.PlainText
                Layout.fillWidth: true
                text: {
                  if (!root.cora.running) return "Cora app is not running"
                  var parts = []
                  if (root.cora.workingCount > 0) parts.push(root.cora.workingCount + " working")
                  else if (root.hasSpaces) parts.push("Live")
                  else parts.push("No space connected")
                  var ago = Model.formatAgo(root.cora.updatedAt, root.nowMs)
                  if (ago) parts.push(ago)
                  return parts.join(" · ")
                }
                color: root.dim
                font.family: root.fontFamily
                font.pixelSize: Style.font.caption
                elide: Text.ElideRight
              }
            }

            Rectangle {
              visible: root.cora.running
              implicitWidth: Style.space(28)
              implicitHeight: Style.space(26)
              radius: Style.space(7)
              color: refreshMouse.containsMouse ? root.surfaceBorder : root.surfaceCard
              border.width: 1
              border.color: root.surfaceBorder

              Text {
                anchors.centerIn: parent
                text: "↻"
                color: root.foreground
                font.family: root.fontFamily
                font.pixelSize: Style.font.body
              }

              MouseArea {
                id: refreshMouse
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onClicked: root.refreshCora()
              }
            }

            Rectangle {
              implicitWidth: openLabel.implicitWidth + Style.space(16)
              implicitHeight: Style.space(26)
              radius: Style.space(7)
              color: openMouse.containsMouse ? Qt.lighter(root.brandAccent, 1.08) : root.brandAccent

              Text {
                id: openLabel
                anchors.centerIn: parent
                textFormat: Text.PlainText
                text: root.cora.running ? "Open Cora" : "Launch Cora"
                color: "#15130f"
                font.family: root.fontFamily
                font.pixelSize: Style.font.caption
                font.weight: Font.DemiBold
              }

              MouseArea {
                id: openMouse
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onClicked: {
                  root.launchCora(root.hasSpaces ? "panel" : "connect")
                  root.close()
                }
              }
            }
          }

          PanelSeparator { foreground: root.foreground }

          // ---- Not running / empty states -----------------------------------
          Column {
            visible: !root.cora.running
            width: parent.width
            spacing: Style.space(6)

            Text {
              textFormat: Text.PlainText
              width: parent.width
              wrapMode: Text.WordWrap
              text: "Launch Cora to stream live subscription quotas and active agents into the bar."
              color: root.dim
              font.family: root.fontFamily
              font.pixelSize: Style.font.body
            }
          }

          Column {
            visible: root.cora.running && !root.hasSpaces
            width: parent.width
            spacing: Style.space(6)

            Text {
              textFormat: Text.PlainText
              width: parent.width
              wrapMode: Text.WordWrap
              text: "No Cora space is connected yet. Open Cora and enter your space address to link it."
              color: root.dim
              font.family: root.fontFamily
              font.pixelSize: Style.font.body
            }
          }

          // ---- Spaces & Quotas ----------------------------------------------
          Repeater {
            model: root.cora.running ? root.cora.spaces : []

            Column {
              id: spaceBlock
              required property var modelData
              required property int index
              width: column.width
              spacing: Style.space(8)

              PanelSeparator {
                visible: spaceBlock.index > 0
                foreground: root.foreground
              }

              // Space header when multiple spaces are connected
              RowLayout {
                visible: root.cora.spaces.length > 1
                width: parent.width
                spacing: Style.space(6)

                Text {
                  textFormat: Text.PlainText
                  Layout.fillWidth: true
                  text: spaceBlock.modelData.name || spaceBlock.modelData.server
                  color: root.foreground
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.body
                  font.weight: Font.DemiBold
                }

                Text {
                  textFormat: Text.PlainText
                  text: spaceBlock.modelData.workingCount > 0 ? (spaceBlock.modelData.workingCount + " working") : ""
                  color: root.brandAccent
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.caption
                  font.weight: Font.DemiBold
                }
              }

              // Quotas section header
              RowLayout {
                visible: spaceBlock.modelData.quotas && spaceBlock.modelData.quotas.length > 0
                width: parent.width
                spacing: Style.space(6)

                Text {
                  textFormat: Text.PlainText
                  text: "Quotas"
                  color: root.dim
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.caption
                  font.weight: Font.DemiBold
                  Layout.fillWidth: true
                }

                Text {
                  textFormat: Text.PlainText
                  text: spaceBlock.modelData.hasExplicitPins ? "Pinned in bar" : "All in bar · pin to filter"
                  color: root.dim
                  font.family: root.fontFamily
                  font.pixelSize: Math.max(9, Style.font.caption - 1)
                }
              }

              // Quota cards
              Repeater {
                model: spaceBlock.modelData.quotas || []

                Rectangle {
                  id: quotaCard
                  required property var modelData
                  width: spaceBlock.width
                  implicitHeight: quotaCol.implicitHeight + Style.space(16)
                  radius: Style.space(8)
                  color: root.surfaceCard
                  border.width: 1
                  border.color: quotaCard.modelData.pinned ? Qt.rgba(0.95, 0.66, 0.23, 0.45) : root.surfaceBorder

                  Column {
                    id: quotaCol
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.top: parent.top
                    anchors.margins: Style.space(8)
                    spacing: Style.space(6)

                    RowLayout {
                      width: parent.width
                      spacing: Style.space(6)

                      ProviderGlyph {
                        provider: quotaCard.modelData.provider || ""
                        providerName: quotaCard.modelData.providerName || ""
                        iconSize: 14
                        color: root.foreground
                        fontFamily: root.fontFamily
                        Layout.alignment: Qt.AlignVCenter
                      }

                      Text {
                        textFormat: Text.PlainText
                        Layout.fillWidth: true
                        text: quotaCard.modelData.title || quotaCard.modelData.providerName || "Account"
                        color: root.foreground
                        font.family: root.fontFamily
                        font.pixelSize: Style.font.body
                        font.weight: Font.DemiBold
                        elide: Text.ElideRight
                      }

                      Text {
                        visible: Boolean(quotaCard.modelData.plan)
                        textFormat: Text.PlainText
                        text: String(quotaCard.modelData.plan || "")
                        color: root.dim
                        font.family: root.fontFamily
                        font.pixelSize: Style.font.caption
                      }

                      Rectangle {
                        implicitWidth: pinTxt.implicitWidth + Style.space(10)
                        implicitHeight: Style.space(20)
                        radius: Style.space(5)
                        color: quotaCard.modelData.pinned
                          ? Qt.rgba(0.95, 0.66, 0.23, 0.20)
                          : (pinMouse.containsMouse ? root.surfaceBorder : "transparent")
                        border.width: 1
                        border.color: quotaCard.modelData.pinned
                          ? Qt.rgba(0.95, 0.66, 0.23, 0.55)
                          : root.surfaceBorder

                        Text {
                          id: pinTxt
                          anchors.centerIn: parent
                          textFormat: Text.PlainText
                          text: quotaCard.modelData.pinned ? "Pinned" : "Pin"
                          color: quotaCard.modelData.pinned ? root.brandAccent : root.dim
                          font.family: root.fontFamily
                          font.pixelSize: Math.max(9, Style.font.caption - 1)
                          font.weight: Font.DemiBold
                        }

                        MouseArea {
                          id: pinMouse
                          anchors.fill: parent
                          hoverEnabled: true
                          cursorShape: Qt.PointingHandCursor
                          onClicked: root.togglePin(spaceBlock.modelData.server, quotaCard.modelData.accountId)
                        }
                      }
                    }

                    // Quota windows
                    Repeater {
                      model: quotaCard.modelData.windows || []

                      Column {
                        id: winBlock
                        required property var modelData
                        width: quotaCol.width
                        spacing: Style.space(3)

                        RowLayout {
                          width: parent.width
                          spacing: Style.space(6)

                          Text {
                            textFormat: Text.PlainText
                            Layout.fillWidth: true
                            text: winBlock.modelData.label || winBlock.modelData.tag || ""
                            color: root.dim
                            font.family: root.fontFamily
                            font.pixelSize: Style.font.caption
                            elide: Text.ElideRight
                          }

                          Text {
                            textFormat: Text.PlainText
                            text: String(winBlock.modelData.leftPercent) + "% left"
                            color: root.levelColor(winBlock.modelData.level, root.foreground)
                            font.family: root.fontFamily
                            font.pixelSize: Style.font.caption
                            font.weight: Font.DemiBold
                          }
                        }

                        Rectangle {
                          width: parent.width
                          height: 5
                          radius: 3
                          color: root.surfaceTrack

                          Rectangle {
                            height: parent.height
                            radius: 3
                            width: {
                              var pct = Math.max(0, Math.min(100, Number(winBlock.modelData.leftPercent) || 0))
                              if (pct <= 0) return 0
                              return Math.max(5, Math.round(parent.width * pct / 100))
                            }
                            color: root.barFillColor(winBlock.modelData.level)
                          }
                        }

                        RowLayout {
                          width: parent.width
                          spacing: Style.space(6)
                          visible: Boolean(winBlock.modelData.resetsAt)

                          Text {
                            textFormat: Text.PlainText
                            Layout.fillWidth: true
                            text: Model.formatReset(winBlock.modelData.resetsAt, root.nowMs)
                            color: root.dim
                            font.family: root.fontFamily
                            font.pixelSize: Math.max(9, Style.font.caption - 1)
                          }

                          Text {
                            textFormat: Text.PlainText
                            text: String(winBlock.modelData.usedPercent) + "% used"
                            color: root.dim
                            font.family: root.fontFamily
                            font.pixelSize: Math.max(9, Style.font.caption - 1)
                          }
                        }
                      }
                    }

                    // Balances (pay-as-you-go accounts)
                    Repeater {
                      model: quotaCard.modelData.balances || []

                      RowLayout {
                        id: balRow
                        required property var modelData
                        width: quotaCol.width
                        spacing: Style.space(6)

                        Text {
                          textFormat: Text.PlainText
                          Layout.fillWidth: true
                          text: balRow.modelData.kind === "total" ? "Balance" : String(balRow.modelData.kind || "Balance")
                          color: root.dim
                          font.family: root.fontFamily
                          font.pixelSize: Style.font.caption
                        }

                        Text {
                          textFormat: Text.PlainText
                          text: balRow.modelData.text || ""
                          color: balRow.modelData.empty ? root.urgent : root.foreground
                          font.family: root.fontFamily
                          font.pixelSize: Style.font.caption
                          font.weight: Font.DemiBold
                        }
                      }
                    }

                    Text {
                      visible: (!quotaCard.modelData.windows || quotaCard.modelData.windows.length === 0)
                        && (!quotaCard.modelData.balances || quotaCard.modelData.balances.length === 0)
                      textFormat: Text.PlainText
                      text: quotaCard.modelData.issue === "AUTH_REQUIRED" ? "Sign-in required in Cora" : "No quota reading yet"
                      color: quotaCard.modelData.issue === "AUTH_REQUIRED" ? root.warningColor : root.dim
                      font.family: root.fontFamily
                      font.pixelSize: Style.font.caption
                    }
                  }
                }
              }

              // Working agents summary + quick links
              RowLayout {
                visible: (spaceBlock.modelData.agents && spaceBlock.modelData.agents.length > 0)
                  || spaceBlock.modelData.openQuestions > 0
                  || spaceBlock.modelData.activePlans > 0
                width: parent.width
                spacing: Style.space(8)

                Text {
                  textFormat: Text.PlainText
                  Layout.fillWidth: true
                  text: {
                    var parts = []
                    if (spaceBlock.modelData.workingCount > 0) parts.push(spaceBlock.modelData.workingCount + " working")
                    else if (spaceBlock.modelData.agents && spaceBlock.modelData.agents.length > 0) parts.push(spaceBlock.modelData.agents.length + " agents ready")
                    if (spaceBlock.modelData.activePlans > 0) parts.push(spaceBlock.modelData.activePlans + " plans")
                    if (spaceBlock.modelData.openQuestions > 0) parts.push(spaceBlock.modelData.openQuestions + " questions")
                    return parts.join(" · ")
                  }
                  color: root.dim
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.caption
                  elide: Text.ElideRight
                }

                Text {
                  textFormat: Text.PlainText
                  text: "Live ›"
                  color: root.brandAccent
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.caption
                  font.weight: Font.DemiBold

                  MouseArea {
                    anchors.fill: parent
                    cursorShape: Qt.PointingHandCursor
                    onClicked: {
                      root.launchCora("live")
                      root.close()
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}
