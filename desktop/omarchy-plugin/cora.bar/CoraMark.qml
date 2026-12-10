import QtQuick
import qs.Commons

Item {
  id: root

  property real iconSize: 13
  property color color: Color.foreground
  property color accentColor: "#f2a93b"
  property string fontFamily: Style.font.family
  property int workingCount: 0
  property bool dimmed: false

  readonly property bool showBadge: workingCount > 0
  implicitWidth: showBadge ? Math.round(iconSize + Style.space(3) + badgeText.implicitWidth) : Math.round(iconSize)
  implicitHeight: Math.round(iconSize)
  width: implicitWidth
  height: implicitHeight
  opacity: dimmed ? 0.45 : 1.0

  Canvas {
    id: canvas
    width: Math.round(root.iconSize)
    height: Math.round(root.iconSize)
    anchors.left: parent.left
    anchors.verticalCenter: parent.verticalCenter
    renderStrategy: Canvas.Cooperative
    antialiasing: true

    onPaint: {
      var ctx = getContext("2d")
      ctx.reset()
      ctx.clearRect(0, 0, width, height)
      ctx.strokeStyle = root.color
      ctx.lineCap = "round"
      ctx.lineJoin = "round"

      var scale = Math.min(width, height) / 18.0
      ctx.save()
      ctx.scale(scale, scale)

      ctx.lineWidth = 1.35
      ctx.beginPath()
      ctx.arc(9.0, 9.0, 6.2, 0, Math.PI * 2)
      ctx.stroke()

      ctx.lineWidth = 1.2
      ctx.beginPath()
      ctx.moveTo(2.4, 10.6)
      ctx.bezierCurveTo(6.2, 11.9, 10.6, 10.0, 14.8, 6.4)
      ctx.stroke()

      ctx.restore()
    }

    Connections {
      target: root
      function onColorChanged() { canvas.requestPaint() }
      function onIconSizeChanged() { canvas.requestPaint() }
    }
    Component.onCompleted: requestPaint()
  }

  Text {
    id: badgeText
    visible: root.showBadge
    anchors.left: canvas.right
    anchors.leftMargin: Style.space(3)
    anchors.verticalCenter: parent.verticalCenter
    textFormat: Text.PlainText
    renderType: Text.NativeRendering
    text: root.workingCount > 9 ? "9+" : String(root.workingCount)
    color: root.accentColor
    font.family: root.fontFamily
    font.pixelSize: Style.font.caption
    font.weight: Font.Normal
  }
}
