import QtQuick
import QtQuick.Effects
import qs.Commons
import "Model.js" as Model

// Monochrome provider icon tinted cleanly to the bar or popup foreground using
// Omarchy's standard alpha-mask MultiEffect pattern, with a compact text fallback.
Item {
  id: root

  property string provider: ""
  property string providerName: ""
  property real iconSize: 13
  property color color: Color.foreground
  property string fontFamily: Style.font.family

  readonly property string iconRelPath: Model.iconForProvider(provider)
  readonly property bool hasIcon: iconRelPath !== ""

  implicitWidth: hasIcon ? iconSize : fallbackText.implicitWidth
  implicitHeight: iconSize
  width: implicitWidth
  height: implicitHeight

  Image {
    id: iconSource
    visible: false
    anchors.fill: parent
    source: root.hasIcon ? Qt.resolvedUrl(root.iconRelPath) : ""
    sourceSize.width: Math.max(16, Math.round(root.iconSize * 2))
    sourceSize.height: Math.max(16, Math.round(root.iconSize * 2))
    fillMode: Image.PreserveAspectFit
    smooth: true
    mipmap: true
  }

  Rectangle {
    visible: root.hasIcon
    anchors.fill: iconSource
    color: root.color
    layer.enabled: true
    layer.effect: MultiEffect {
      maskEnabled: true
      maskSource: iconSource
    }
  }

  Text {
    id: fallbackText
    visible: !root.hasIcon
    anchors.centerIn: parent
    text: Model.shortProviderCode(root.provider, root.providerName)
    color: root.color
    font.family: root.fontFamily
    font.pixelSize: Math.max(9, Math.round(root.iconSize * 0.78))
    font.weight: Font.DemiBold
  }
}
