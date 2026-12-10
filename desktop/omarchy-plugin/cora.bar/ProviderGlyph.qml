import QtQuick
import QtQuick.Effects
import qs.Commons
import "Model.js" as Model

Item {
  id: root

  property string provider: ""
  property string providerName: ""
  property real iconSize: 11
  property color color: Color.foreground
  property string fontFamily: Style.font.family

  readonly property string iconRelPath: Model.iconForProvider(provider)
  readonly property bool hasIcon: iconRelPath !== ""

  implicitWidth: hasIcon ? Math.round(iconSize) : Math.round(fallbackText.implicitWidth)
  implicitHeight: Math.round(iconSize)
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
    textFormat: Text.PlainText
    renderType: Text.NativeRendering
    text: Model.shortProviderCode(root.provider, root.providerName)
    color: root.color
    font.family: root.fontFamily
    font.pixelSize: Style.font.caption
    font.weight: Font.Normal
  }
}
