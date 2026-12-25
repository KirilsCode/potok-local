import AppKit
let folder = ".build/Potok.iconset"
try FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
for base in [16,32,128,256,512] {
 for scale in [1,2] {
  let n=base*scale
  let image=NSImage(size:NSSize(width:n,height:n))
  image.lockFocus()
  let transform=NSAffineTransform()
  transform.scale(by:CGFloat(n)/1024)
  transform.concat()
  let rect=NSBezierPath(roundedRect:NSRect(x:72,y:72,width:880,height:880),xRadius:192,yRadius:192)
  NSGradient(starting:NSColor(srgbRed:0.22,green:0.17,blue:0.35,alpha:1), ending:NSColor(srgbRed:0.06,green:0.05,blue:0.11,alpha:1))!.draw(in:rect,angle:-75)
  for i in 0...2 {
   let y:CGFloat=CGFloat(330+i*152)
   let wave=NSBezierPath()
   wave.move(to:NSPoint(x:240,y:y))
   wave.curve(to:NSPoint(x:784,y:y+60),controlPoint1:NSPoint(x:435,y:y+275),controlPoint2:NSPoint(x:560,y:y-210))
   wave.lineWidth=82
   wave.lineCapStyle = .round
   NSColor(srgbRed:0.69+CGFloat(i)*0.07,green:0.55+CGFloat(i)*0.1,blue:1,alpha:1).setStroke()
   wave.stroke()
  }
  image.unlockFocus()
  let imageData=NSBitmapImageRep(data:image.tiffRepresentation!)!.representation(using:.png,properties:[:])!
  try imageData.write(to:URL(fileURLWithPath:"\(folder)/icon_\(base)x\(base)\(scale==1 ? "" : "@2x").png"))
 }
}
