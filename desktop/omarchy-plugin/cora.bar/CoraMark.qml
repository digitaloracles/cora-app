import QtQuick
import qs.Commons

// Native vector Cora planet mark, matching macOS CoraMark, with an optional
// live working count badge in the top-right corner.
Item {
  id: root

  property real iconSize: 16
  property color color: Color.foreground
  property color accentColor: "#f2a93b"
  property int workingCount: 0
  property bool dimmed: false

  readonly property bool showBadge: workingCount > 0
  implicitWidth: showBadge ? iconSize + Math.max(6, badgeText.implicitWidth) : iconSize
  implicitHeight: iconSize
  width: implicitWidth
  height: implicitHeight
  opacity: dimmed ? 0.45 : 1.0

  Canvas {
    id: canvas
    width: root.iconSize
    height: root.iconSize
    anchors.left: parent.left
    anchors.verticalCenter: parent.verticalCenter
    renderStrategy: Canvas.Cooperative
    antialiasing: true

    onPaint: {
      var ctx = getContext("2d")
      var w = width
      var h = height
      ctx.reset()
      ctx.clearRect(0, 0, w, h)
      ctx.strokeStyle = root.color
      ctx.lineCap = "round"
      ctx.lineJoin = "round"

      var scale = Math.min(w, h) / 18.0
      ctx.save()
      ctx.scale(scale, scale)

      // Planet ring
      ctx.lineWidth = 1.65
      ctx.beginPath()
      ctx.arc(8.5, 9.0, 6.4, 0, Math.PI * 2)
      ctx.stroke()

      // Orbital seam
      ctx.lineWidth = 1.45
      ctx.beginPath()
      ctx.moveTo(2.0, 10.7)
      ctx.bezierCurveTo(6.0, 12.1, 10.5, 10.1, 14.8, 6.2)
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
    anchors.leftMargin: Style.space(1)
    anchors.top: parent.top
    anchors.topMargin: -Style.space(1)
    text: root.workingCount > 9 ? "9+" : String(root.workingCount)
    color: root.accentColor
    font.family: Style.font.family
    font.pixelSize: Math.max(8, Math.round(root.iconSize * 0.56))
    font.weight: Font.Bold
  }
}
