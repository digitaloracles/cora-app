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
  readonly property color normalBarFill: "#48b885"
  readonly property color brandAccent: "#f2a93b"
  readonly property color dim: Qt.darker(foreground, 1.55)
  readonly property color surfaceCard: Qt.rgba(foreground.r, foreground.g, foreground.b, 0.045)
  readonly property color surfaceBorder: Qt.rgba(foreground.r, foreground.g, foreground.b, 0.10)
  readonly property color surfaceTrack: Qt.rgba(foreground.r, foreground.g, foreground.b, 0.14)
  readonly property string fontFamily: bar ? bar.fontFamily : Style.font.family

  readonly property bool showAllWindows: setting("showAllWindows", true) !== false
  readonly property int maxGroups: Math.max(1, Math.min(12, Number(setting("maxGroups", 8)) || 8))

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
      args.push("--mode=" + String(mode))
    }
    Quickshell.execDetached(args)
  }

  function installUpdate() {
    Quickshell.execDetached([coraCommand(), "--cora-install-update"])
  }

  function toggleAutostart() {
    if (!cora.running) return
    Quickshell.execDetached([coraCommand(), "--cora-toggle-autostart"])
  }

  function refreshCora() {
    stateFile.reread()
    root.nowMs = Date.now()
    if (cora.running) {
      Quickshell.execDetached([coraCommand(), "--cora-refresh"])
    }
  }

  function togglePin(server, accountId) {
    if (!server || !accountId) return
    Quickshell.execDetached([
      coraCommand(),
      "--cora-toggle-pin=" + encodeURIComponent(String(server)) + "|" + encodeURIComponent(String(accountId))
    ])
  }

  function formatInlineItem(item) {
    if (!item) return "–"
    if (root.showAllWindows && item.lines && item.lines.length > 1) {
      var parts = []
      for (var i = 0; i < item.lines.length; i++) {
        parts.push(item.lines[i].tag + " " + item.lines[i].value)
      }
      return parts.join(" · ")
    }
    return item.value || "–"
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

  function scrollBy(delta) {
    if (!panelFlick) return
    var maxY = Math.max(0, panelFlick.contentHeight - panelFlick.height)
    panelFlick.contentY = Math.max(0, Math.min(maxY, panelFlick.contentY + delta))
  }

  onOpenedChanged: {
    if (!opened && centredOnBar && bar && typeof bar.setCenterHoverRevealSuppressed === "function") {
      bar.setCenterHoverRevealSuppressed(false)
    } else if (opened) {
      root.nowMs = Date.now()
      stateFile.reread()
      Qt.callLater(function() {
        if (panelFlick) panelFlick.contentY = 0
        if (keyCatcher) keyCatcher.forceActiveFocus()
      })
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
      spacing: Style.space(10)

      CoraMark {
        anchors.verticalCenter: parent.verticalCenter
        iconSize: 13
        color: root.barForeground
        accentColor: root.brandAccent
        fontFamily: root.fontFamily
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
            iconSize: 11
            color: root.barForeground
            opacity: 0.85
            fontFamily: root.fontFamily
          }

          Repeater {
            model: groupRow.modelData.items || []

            Row {
              id: itemSlot
              required property var modelData
              required property int index
              anchors.verticalCenter: parent.verticalCenter
              spacing: Style.space(4)

              Text {
                visible: itemSlot.index > 0
                anchors.verticalCenter: parent.verticalCenter
                textFormat: Text.PlainText
                renderType: Text.NativeRendering
                text: "·"
                color: root.barForeground
                opacity: 0.4
                font.family: root.fontFamily
                font.pixelSize: Style.font.bodySmall
                font.weight: Font.Normal
              }

              Row {
                visible: root.showAllWindows && itemSlot.modelData.lines && itemSlot.modelData.lines.length > 1
                anchors.verticalCenter: parent.verticalCenter
                spacing: Style.space(6)

                Repeater {
                  model: (root.showAllWindows && itemSlot.modelData.lines && itemSlot.modelData.lines.length > 1) ? itemSlot.modelData.lines : []

                  Row {
                    id: winPair
                    required property var modelData
                    anchors.verticalCenter: parent.verticalCenter
                    spacing: Style.space(2)

                    Text {
                      anchors.verticalCenter: parent.verticalCenter
                      textFormat: Text.PlainText
                      renderType: Text.NativeRendering
                      text: winPair.modelData.tag || ""
                      color: root.barForeground
                      opacity: 0.48
                      font.family: root.fontFamily
                      font.pixelSize: Style.font.caption
                      font.weight: Font.Normal
                    }

                    Text {
                      anchors.verticalCenter: parent.verticalCenter
                      textFormat: Text.PlainText
                      renderType: Text.NativeRendering
                      text: winPair.modelData.value || ""
                      color: root.levelColor(winPair.modelData.level, root.barForeground)
                      font.family: root.fontFamily
                      font.pixelSize: Style.font.bodySmall
                      font.weight: Font.Normal
                    }
                  }
                }
              }

              Text {
                visible: !(root.showAllWindows && itemSlot.modelData.lines && itemSlot.modelData.lines.length > 1)
                anchors.verticalCenter: parent.verticalCenter
                textFormat: Text.PlainText
                renderType: Text.NativeRendering
                text: itemSlot.modelData.value || "–"
                color: root.levelColor(itemSlot.modelData.level, root.barForeground)
                font.family: root.fontFamily
                font.pixelSize: Style.font.bodySmall
                font.weight: Font.Normal
              }
            }
          }
        }
      }

      Text {
        visible: !root.vertical && root.cora.running && root.cora.barGroups.length > root.visibleGroups.length
        anchors.verticalCenter: parent.verticalCenter
        textFormat: Text.PlainText
        renderType: Text.NativeRendering
        text: "+" + (root.cora.barGroups.length - root.visibleGroups.length)
        color: root.barForeground
        opacity: 0.55
        font.family: root.fontFamily
        font.pixelSize: Style.font.caption
        font.weight: Font.Normal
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
    contentWidth: panel.fittedContentWidth(Style.space(360))
    contentHeight: panel.fittedContentHeight(column.implicitHeight + Style.space(4), Style.space(560))

    PanelKeyCatcher {
      id: keyCatcher
      anchors.fill: parent
      onCloseRequested: root.close()
      onTabRequested: function(direction) { root.switchPanel(direction) }
      onMoveRequested: function(dx, dy) {
        if (dy !== 0) root.scrollBy(dy * Style.space(48))
      }
      onTextKey: function(key) {
        var lower = String(key || "").toLowerCase()
        if (lower === "r") root.refreshCora()
        else if (lower === "o") { root.launchCora("panel"); root.close() }
      }

      WheelScroll {
        flickable: panelFlick
        stepHeight: Style.space(28)
      }

      Flickable {
        id: panelFlick
        anchors.fill: parent
        contentWidth: width
        contentHeight: column.implicitHeight
        clip: true
        interactive: false
        boundsBehavior: Flickable.StopAtBounds
        flickableDirection: Flickable.VerticalFlick
        ScrollBar.vertical: ScrollBar {
          policy: panelFlick.contentHeight > panelFlick.height ? ScrollBar.AsNeeded : ScrollBar.AlwaysOff
        }

        Column {
          id: column
          x: Style.space(2)
          width: panelFlick.width - Style.space(4)
          spacing: Style.space(10)

          // ---- Hero header --------------------------------------------------
          RowLayout {
            width: parent.width
            spacing: Style.space(8)

            CoraMark {
              iconSize: 18
              color: root.foreground
              accentColor: root.brandAccent
              fontFamily: root.fontFamily
              workingCount: root.cora.running ? root.cora.workingCount : 0
              dimmed: !root.cora.running
              Layout.alignment: Qt.AlignVCenter
            }

            ColumnLayout {
              Layout.fillWidth: true
              spacing: 1

              Text {
                textFormat: Text.PlainText
                renderType: Text.NativeRendering
                Layout.fillWidth: true
                text: root.primaryTitle
                color: root.foreground
                font.family: root.fontFamily
                font.pixelSize: Style.font.title
                font.weight: Font.Medium
                elide: Text.ElideRight
              }

              Text {
                textFormat: Text.PlainText
                renderType: Text.NativeRendering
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
                font.weight: Font.Normal
                elide: Text.ElideRight
              }
            }

            Rectangle {
              visible: root.cora.running
              implicitWidth: refreshLbl.implicitWidth + Style.space(12)
              implicitHeight: Style.space(24)
              radius: Style.space(6)
              color: refreshMouse.containsMouse ? root.surfaceBorder : root.surfaceCard
              border.width: 1
              border.color: root.surfaceBorder

              Text {
                id: refreshLbl
                anchors.centerIn: parent
                textFormat: Text.PlainText
                renderType: Text.NativeRendering
                text: "Refresh"
                color: root.foreground
                font.family: root.fontFamily
                font.pixelSize: Style.font.caption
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
              implicitWidth: openLabel.implicitWidth + Style.space(14)
              implicitHeight: Style.space(24)
              radius: Style.space(6)
              color: openMouse.containsMouse ? Qt.lighter(root.brandAccent, 1.08) : root.brandAccent

              Text {
                id: openLabel
                anchors.centerIn: parent
                textFormat: Text.PlainText
                renderType: Text.NativeRendering
                text: root.cora.running ? "Open" : "Launch"
                color: "#15130f"
                font.family: root.fontFamily
                font.pixelSize: Style.font.caption
                font.weight: Font.Medium
              }

              MouseArea {
                id: openMouse
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onClicked: {
                  root.launchCora(root.cora.running ? "panel" : "")
                  root.close()
                }
              }
            }
          }

          PanelSeparator { foreground: root.foreground }

          // ---- Update banner -------------------------------------------------
          Rectangle {
            visible: root.cora.running && Boolean(root.cora.update && root.cora.update.available)
            width: parent.width
            implicitHeight: updateRow.implicitHeight + Style.space(14)
            radius: Style.space(8)
            color: Qt.rgba(0.04, 0.52, 1.0, 0.12)
            border.width: 1
            border.color: Qt.rgba(0.04, 0.52, 1.0, 0.30)

            RowLayout {
              id: updateRow
              anchors.fill: parent
              anchors.margins: Style.space(7)
              spacing: Style.space(8)

              Column {
                Layout.fillWidth: true
                spacing: 2

                Text {
                  textFormat: Text.PlainText
                  renderType: Text.NativeRendering
                  text: root.cora.update ? ("Cora " + root.cora.update.version + " available") : ""
                  color: root.foreground
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.caption
                  font.weight: Font.DemiBold
                }

                Text {
                  textFormat: Text.PlainText
                  renderType: Text.NativeRendering
                  text: {
                    var u = root.cora.update
                    if (!u) return ""
                    if (u.stage === "downloading") return u.percent > 0 ? ("Downloading " + u.percent + "%…") : "Downloading…"
                    if (u.stage === "verifying") return "Verifying SHA-256…"
                    if (u.stage === "installing") return "Installing update…"
                    if (u.stage === "error") return u.error || "Update failed"
                    return "You have " + (root.cora.appVersion || "an older version")
                  }
                  color: root.dim
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.micro
                  elide: Text.ElideRight
                  width: parent.width
                }
              }

              Rectangle {
                implicitWidth: updBtnLbl.implicitWidth + Style.space(12)
                implicitHeight: Style.space(22)
                radius: Style.space(6)
                color: updMouse.containsMouse ? "#0070e0" : "#0a84ff"

                Text {
                  id: updBtnLbl
                  anchors.centerIn: parent
                  textFormat: Text.PlainText
                  renderType: Text.NativeRendering
                  text: (root.cora.update && root.cora.update.stage === "error") ? "Retry" : "Update"
                  color: "#ffffff"
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.micro
                  font.weight: Font.DemiBold
                }

                MouseArea {
                  id: updMouse
                  anchors.fill: parent
                  hoverEnabled: true
                  cursorShape: Qt.PointingHandCursor
                  onClicked: {
                    root.installUpdate()
                    root.close()
                  }
                }
              }
            }
          }

          // ---- Not running / empty states -----------------------------------
          Text {
            visible: !root.cora.running
            textFormat: Text.PlainText
            renderType: Text.NativeRendering
            width: parent.width
            wrapMode: Text.WordWrap
            text: "Launch Cora to view live quotas and pin subscriptions to the bar."
            color: root.dim
            font.family: root.fontFamily
            font.pixelSize: Style.font.bodySmall
          }

          Text {
            visible: root.cora.running && !root.hasSpaces
            textFormat: Text.PlainText
            renderType: Text.NativeRendering
            width: parent.width
            wrapMode: Text.WordWrap
            text: "No Cora space is connected yet. Open Cora and enter your space address to link it."
            color: root.dim
            font.family: root.fontFamily
            font.pixelSize: Style.font.bodySmall
          }

          // ---- Spaces & Quotas ----------------------------------------------
          Repeater {
            model: root.cora.running ? root.cora.spaces : []

            Column {
              id: spaceBlock
              required property var modelData
              required property int index
              width: column.width
              spacing: Style.space(7)

              PanelSeparator {
                visible: spaceBlock.index > 0
                foreground: root.foreground
              }

              RowLayout {
                visible: root.cora.spaces.length > 1
                width: parent.width
                spacing: Style.space(6)

                Text {
                  textFormat: Text.PlainText
                  renderType: Text.NativeRendering
                  Layout.fillWidth: true
                  text: spaceBlock.modelData.name || spaceBlock.modelData.server
                  color: root.foreground
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.body
                  font.weight: Font.Medium
                }

                Text {
                  textFormat: Text.PlainText
                  renderType: Text.NativeRendering
                  text: spaceBlock.modelData.workingCount > 0 ? (spaceBlock.modelData.workingCount + " working") : ""
                  color: root.brandAccent
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.caption
                }
              }

              RowLayout {
                visible: spaceBlock.modelData.quotas && spaceBlock.modelData.quotas.length > 0
                width: parent.width
                spacing: Style.space(6)

                Text {
                  textFormat: Text.PlainText
                  renderType: Text.NativeRendering
                  text: "Quotas"
                  color: root.dim
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.caption
                  Layout.fillWidth: true
                }

                Text {
                  textFormat: Text.PlainText
                  renderType: Text.NativeRendering
                  text: spaceBlock.modelData.hasExplicitPins ? "Pinned shown in bar" : "Pin to show in bar"
                  color: root.dim
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.caption
                }
              }

              Repeater {
                model: spaceBlock.modelData.quotas || []

                Rectangle {
                  id: quotaCard
                  required property var modelData
                  width: spaceBlock.width
                  implicitHeight: quotaCol.implicitHeight + Style.space(14)
                  radius: Style.space(7)
                  color: root.surfaceCard
                  border.width: 1
                  border.color: quotaCard.modelData.pinned ? Qt.rgba(0.95, 0.66, 0.23, 0.42) : root.surfaceBorder

                  Column {
                    id: quotaCol
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.top: parent.top
                    anchors.margins: Style.space(7)
                    spacing: Style.space(5)

                    RowLayout {
                      width: parent.width
                      spacing: Style.space(6)

                      ProviderGlyph {
                        provider: quotaCard.modelData.provider || ""
                        providerName: quotaCard.modelData.providerName || ""
                        iconSize: 12
                        color: root.foreground
                        opacity: 0.9
                        fontFamily: root.fontFamily
                        Layout.alignment: Qt.AlignVCenter
                      }

                      Text {
                        textFormat: Text.PlainText
                        renderType: Text.NativeRendering
                        Layout.fillWidth: true
                        text: quotaCard.modelData.title || quotaCard.modelData.providerName || "Account"
                        color: root.foreground
                        font.family: root.fontFamily
                        font.pixelSize: Style.font.bodySmall
                        font.weight: Font.Medium
                        elide: Text.ElideRight
                      }

                      Text {
                        visible: Boolean(quotaCard.modelData.plan)
                        textFormat: Text.PlainText
                        renderType: Text.NativeRendering
                        text: String(quotaCard.modelData.plan || "")
                        color: root.dim
                        font.family: root.fontFamily
                        font.pixelSize: Style.font.caption
                        Layout.maximumWidth: Style.space(86)
                        elide: Text.ElideRight
                      }

                      Rectangle {
                        implicitWidth: pinTxt.implicitWidth + Style.space(10)
                        implicitHeight: Style.space(19)
                        radius: Style.space(5)
                        color: quotaCard.modelData.pinned
                          ? Qt.rgba(0.95, 0.66, 0.23, 0.18)
                          : (pinMouse.containsMouse ? root.surfaceBorder : "transparent")
                        border.width: 1
                        border.color: quotaCard.modelData.pinned
                          ? Qt.rgba(0.95, 0.66, 0.23, 0.50)
                          : root.surfaceBorder

                        Text {
                          id: pinTxt
                          anchors.centerIn: parent
                          textFormat: Text.PlainText
                          renderType: Text.NativeRendering
                          text: quotaCard.modelData.pinned ? "Pinned" : "Pin"
                          color: quotaCard.modelData.pinned ? root.brandAccent : root.dim
                          font.family: root.fontFamily
                          font.pixelSize: Style.font.caption
                          font.weight: Font.Normal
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

                    Repeater {
                      model: quotaCard.modelData.windows || []

                      Column {
                        id: winBlock
                        required property var modelData
                        width: quotaCol.width
                        spacing: Style.space(2)

                        RowLayout {
                          width: parent.width
                          spacing: Style.space(6)

                          Text {
                            textFormat: Text.PlainText
                            renderType: Text.NativeRendering
                            Layout.fillWidth: true
                            text: winBlock.modelData.group ? (winBlock.modelData.group + " · " + (winBlock.modelData.tag || winBlock.modelData.label || "")) : (winBlock.modelData.label || winBlock.modelData.tag || "")
                            color: root.dim
                            font.family: root.fontFamily
                            font.pixelSize: Style.font.caption
                            elide: Text.ElideRight
                          }

                          Text {
                            textFormat: Text.PlainText
                            renderType: Text.NativeRendering
                            text: String(winBlock.modelData.leftPercent) + "% left"
                            color: root.levelColor(winBlock.modelData.level, root.foreground)
                            font.family: root.fontFamily
                            font.pixelSize: Style.font.caption
                            font.weight: Font.Normal
                          }
                        }

                        Rectangle {
                          width: parent.width
                          height: 4
                          radius: 2
                          color: root.surfaceTrack

                          Rectangle {
                            height: parent.height
                            radius: 2
                            width: {
                              var pct = Math.max(0, Math.min(100, Number(winBlock.modelData.leftPercent) || 0))
                              if (pct <= 0) return 0
                              return Math.max(4, Math.round(parent.width * pct / 100))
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
                            renderType: Text.NativeRendering
                            Layout.fillWidth: true
                            text: Model.formatReset(winBlock.modelData.resetsAt, root.nowMs)
                            color: root.dim
                            font.family: root.fontFamily
                            font.pixelSize: Style.font.caption
                          }

                          Text {
                            textFormat: Text.PlainText
                            renderType: Text.NativeRendering
                            text: String(winBlock.modelData.usedPercent) + "% used"
                            color: root.dim
                            font.family: root.fontFamily
                            font.pixelSize: Style.font.caption
                          }
                        }
                      }
                    }

                    Repeater {
                      model: quotaCard.modelData.balances || []

                      RowLayout {
                        id: balRow
                        required property var modelData
                        width: quotaCol.width
                        spacing: Style.space(6)

                        Text {
                          textFormat: Text.PlainText
                          renderType: Text.NativeRendering
                          Layout.fillWidth: true
                          text: balRow.modelData.kind === "total" ? "Balance" : String(balRow.modelData.kind || "Balance")
                          color: root.dim
                          font.family: root.fontFamily
                          font.pixelSize: Style.font.caption
                        }

                        Text {
                          textFormat: Text.PlainText
                          renderType: Text.NativeRendering
                          text: balRow.modelData.text || ""
                          color: balRow.modelData.empty ? root.urgent : root.foreground
                          font.family: root.fontFamily
                          font.pixelSize: Style.font.caption
                        }
                      }
                    }

                    Text {
                      visible: (!quotaCard.modelData.windows || quotaCard.modelData.windows.length === 0)
                        && (!quotaCard.modelData.balances || quotaCard.modelData.balances.length === 0)
                      textFormat: Text.PlainText
                      renderType: Text.NativeRendering
                      text: quotaCard.modelData.issue === "AUTH_REQUIRED" ? "Sign-in required in Cora" : "No quota reading yet"
                      color: quotaCard.modelData.issue === "AUTH_REQUIRED" ? root.warningColor : root.dim
                      font.family: root.fontFamily
                      font.pixelSize: Style.font.caption
                    }
                  }
                }
              }

              RowLayout {
                visible: (spaceBlock.modelData.agents && spaceBlock.modelData.agents.length > 0)
                  || spaceBlock.modelData.openQuestions > 0
                  || spaceBlock.modelData.activePlans > 0
                width: parent.width
                spacing: Style.space(8)

                Text {
                  textFormat: Text.PlainText
                  renderType: Text.NativeRendering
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
                  renderType: Text.NativeRendering
                  text: "Live ›"
                  color: root.brandAccent
                  font.family: root.fontFamily
                  font.pixelSize: Style.font.caption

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

          // ---- Start at login toggle (Omarchy / Hyprland + XDG) ------------
          PanelSeparator {
            visible: root.cora.running && Boolean(root.cora.autostart && root.cora.autostart.supported)
            foreground: root.foreground
          }

          RowLayout {
            visible: root.cora.running && Boolean(root.cora.autostart && root.cora.autostart.supported)
            width: parent.width
            spacing: Style.space(8)

            Text {
              textFormat: Text.PlainText
              renderType: Text.NativeRendering
              Layout.fillWidth: true
              text: "Start at login"
              color: root.foreground
              opacity: 0.88
              font.family: root.fontFamily
              font.pixelSize: Style.font.caption
            }

            Rectangle {
              id: autostartPill
              property bool isOn: Boolean(root.cora.autostart && root.cora.autostart.enabled)
              implicitWidth: 32
              implicitHeight: 18
              radius: 9
              color: isOn ? root.brandAccent : root.surfaceTrack

              Rectangle {
                width: 14
                height: 14
                radius: 7
                y: 2
                x: autostartPill.isOn ? 16 : 2
                color: "#ffffff"
              }

              MouseArea {
                anchors.fill: parent
                cursorShape: Qt.PointingHandCursor
                onClicked: root.toggleAutostart()
              }
            }
          }
        }
      }
    }
  }
}
