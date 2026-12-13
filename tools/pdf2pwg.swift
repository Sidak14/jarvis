import Foundation
import CoreGraphics
import ImageIO

// Turns a PDF or an image into PWG raster (what the Brother printer accepts over IPP), A4, and measures how much colour it has.
//   pdf2pwg <input> <output.pwg> <color|gray> <duplex 0|1> [dpi]
// Prints one line of JSON: {"pages":N,"colorFraction":0.012,"maxPageColorFraction":0.02}
// Needs no libraries beyond macOS (CoreGraphics, ImageIO). Built by src/print/tool.ts into data/bin/pdf2pwg.

let args = CommandLine.arguments

// pdf2pwg --merge out.pdf a.pdf b.pdf ...   joins PDFs into one (for a scan the document feeder returned in pieces)
if args.count >= 4 && args[1] == "--merge" {
    var box = CGRect(x: 0, y: 0, width: 595, height: 842)
    guard let ctx = CGContext(URL(fileURLWithPath: args[2]) as CFURL, mediaBox: &box, nil) else { exit(6) }
    for path in args[3...] {
        guard let doc = CGPDFDocument(URL(fileURLWithPath: path) as CFURL), doc.numberOfPages > 0 else { continue }
        for i in 1...doc.numberOfPages {
            guard let page = doc.page(at: i) else { continue }
            var mb = page.getBoxRect(.mediaBox)
            let info = [kCGPDFContextMediaBox as String: Data(bytes: &mb, count: MemoryLayout<CGRect>.size)] as CFDictionary
            ctx.beginPDFPage(info); ctx.drawPDFPage(page); ctx.endPDFPage()
        }
    }
    ctx.closePDF()
    exit(0)
}
guard args.count >= 5 else { FileHandle.standardError.write("usage: pdf2pwg in out color|gray duplex [dpi]\n".data(using: .utf8)!); exit(2) }
let inURL = URL(fileURLWithPath: args[1])
let outPath = args[2]
let gray = args[3] == "gray"
let duplex = args[4] == "1"
let dpi = args.count > 5 ? Int(args[5]) ?? 300 : 300
let ptW = 595.0, ptH = 842.0                                  // A4 in points
let pxW = Int((ptW * Double(dpi) / 72.0).rounded()), pxH = Int((ptH * Double(dpi) / 72.0).rounded())

// ---- what are we printing: PDF pages, or one image
enum Page { case pdf(CGPDFPage), image(CGImage) }
var pages: [Page] = []
let head = (try? Data(contentsOf: inURL, options: .mappedIfSafe).prefix(5)) ?? Data()
if head == Data("%PDF-".utf8) {
    guard let doc = CGPDFDocument(inURL as CFURL), doc.numberOfPages > 0 else { FileHandle.standardError.write("cannot read pdf\n".data(using: .utf8)!); exit(3) }
    for i in 1...doc.numberOfPages { if let p = doc.page(at: i) { pages.append(.pdf(p)) } }
} else {
    guard let src = CGImageSourceCreateWithURL(inURL as CFURL, nil) else { FileHandle.standardError.write("cannot read image\n".data(using: .utf8)!); exit(3) }
    let opts: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: 6000]
    guard let img = CGImageSourceCreateThumbnailAtIndex(src, 0, opts as CFDictionary) ?? CGImageSourceCreateImageAtIndex(src, 0, nil) else { FileHandle.standardError.write("cannot decode image\n".data(using: .utf8)!); exit(3) }
    pages.append(.image(img))
}

// ---- big-endian helpers for the 1796-byte page header
func put32(_ h: inout [UInt8], _ off: Int, _ v: UInt32) { h[off] = UInt8(v >> 24 & 255); h[off+1] = UInt8(v >> 16 & 255); h[off+2] = UInt8(v >> 8 & 255); h[off+3] = UInt8(v & 255) }
func putStr(_ h: inout [UInt8], _ off: Int, _ s: String) { for (i, b) in Array(s.utf8).prefix(63).enumerated() { h[off + i] = b } }

func header(width: Int, height: Int, bpp: Int, total: Int) -> [UInt8] {
    var h = [UInt8](repeating: 0, count: 1796)
    putStr(&h, 0, "PwgRaster")
    put32(&h, 272, duplex ? 1 : 0)                             // Duplex
    put32(&h, 276, UInt32(dpi)); put32(&h, 280, UInt32(dpi))   // HWResolution
    put32(&h, 292, UInt32(ptW)); put32(&h, 296, UInt32(ptH))   // ImagingBoundingBox (0,0,w,h)
    put32(&h, 340, 1)                                          // NumCopies (copies are an IPP attribute)
    put32(&h, 352, UInt32(ptW)); put32(&h, 356, UInt32(ptH))   // PageSize
    put32(&h, 372, UInt32(width)); put32(&h, 376, UInt32(height))
    put32(&h, 384, 8); put32(&h, 388, UInt32(bpp)); put32(&h, 392, UInt32(width * bpp / 8))
    put32(&h, 396, 0)                                          // chunked colour order
    put32(&h, 400, gray ? 18 : 19)                             // sGray / sRGB
    put32(&h, 420, gray ? 1 : 3)
    put32(&h, 452, UInt32(total))                              // TotalPageCount
    put32(&h, 456, 1); put32(&h, 460, 1)                       // CrossFeedTransform, FeedTransform
    put32(&h, 472, 0xFFFFFF)                                   // AlternatePrimary
    putStr(&h, 1732, "iso_a4_210x297mm")
    return h
}

/// PWG/CUPS raster line compression: a repeat count for the whole line, then runs of pixels.
func compress(rows: [[UInt8]], bpp: Int) -> [UInt8] {
    let px = bpp / 8
    var out = [UInt8]()
    var r = 0
    while r < rows.count {
        var same = 1
        while r + same < rows.count && same < 256 && rows[r + same] == rows[r] { same += 1 }
        out.append(UInt8(same - 1))
        let row = rows[r]
        let n = row.count / px
        var i = 0
        while i < n {
            // run of identical pixels?
            var run = 1
            while i + run < n && run < 128 && row[(i+run)*px..<(i+run+1)*px] == row[i*px..<(i+1)*px] { run += 1 }
            if run >= 2 {
                out.append(UInt8(run - 1)); out.append(contentsOf: row[i*px..<(i+1)*px]); i += run
            } else {
                // literal: pixels until the next run of 2+
                var lit = 1
                while i + lit < n && lit < 128 {
                    let a = (i+lit)*px
                    if i + lit + 1 < n && row[a..<a+px] == row[a+px..<a+2*px] { break }
                    lit += 1
                }
                if lit == 1 { out.append(0); out.append(contentsOf: row[i*px..<(i+1)*px]) }
                else { out.append(UInt8(257 - lit)); out.append(contentsOf: row[i*px..<(i+lit)*px]) }
                i += lit
            }
        }
        r += same
    }
    return out
}

// ---- render each page
var file = Data("RaS2".utf8)
var coloured = 0, sampled = 0, worst = 0.0
let rgb = CGColorSpaceCreateDeviceRGB(), grey = CGColorSpaceCreateDeviceGray()

for (index, page) in pages.enumerated() {
    let bpp = gray ? 8 : 24
    let bytesPerPixelCtx = gray ? 1 : 4
    let ctxRow = pxW * bytesPerPixelCtx
    var buffer = [UInt8](repeating: 255, count: ctxRow * pxH)
    let info: UInt32 = gray ? CGImageAlphaInfo.none.rawValue : CGImageAlphaInfo.noneSkipLast.rawValue
    buffer.withUnsafeMutableBytes { raw in
        guard let ctx = CGContext(data: raw.baseAddress, width: pxW, height: pxH, bitsPerComponent: 8, bytesPerRow: ctxRow, space: gray ? grey : rgb, bitmapInfo: info) else { exit(4) }
        ctx.setFillColor(gray: 1, alpha: 1); ctx.fill(CGRect(x: 0, y: 0, width: pxW, height: pxH))
        let scale = Double(dpi) / 72.0
        ctx.scaleBy(x: CGFloat(scale), y: CGFloat(scale))     // from here on: points, origin bottom-left
        // a back side of a duplex sheet goes to this printer rotated by 180 degrees
        if duplex && index % 2 == 1 { ctx.translateBy(x: CGFloat(ptW), y: CGFloat(ptH)); ctx.rotate(by: .pi) }
        var w = 0.0, h = 0.0
        switch page {
        case .pdf(let p): let b = p.getBoxRect(.cropBox); let r = p.rotationAngle; (w, h) = (r % 180 == 0) ? (Double(b.width), Double(b.height)) : (Double(b.height), Double(b.width))
        case .image(let im): (w, h) = (Double(im.width), Double(im.height))
        }
        // fit inside A4 with a 5 mm margin for images, none for pdf; turn landscape pages so they use the sheet
        let margin = { if case .image = page { return 14.0 } else { return 0.0 } }()
        let availW = ptW - 2 * margin, availH = ptH - 2 * margin
        let upright = min(availW / w, availH / h), turned = min(availW / h, availH / w)
        let rotate = turned > upright * 1.05
        let s = rotate ? turned : upright
        ctx.translateBy(x: CGFloat(ptW / 2), y: CGFloat(ptH / 2))
        if rotate { ctx.rotate(by: -.pi / 2) }
        ctx.scaleBy(x: CGFloat(s), y: CGFloat(s))
        ctx.translateBy(x: CGFloat(-w / 2), y: CGFloat(-h / 2))
        switch page {
        case .pdf(let p):
            ctx.saveGState()
            let box = p.getBoxRect(.cropBox)
            ctx.concatenate(p.getDrawingTransform(.cropBox, rect: CGRect(x: 0, y: 0, width: w, height: h), rotate: 0, preserveAspectRatio: true))
            _ = box
            ctx.drawPDFPage(p)
            ctx.restoreGState()
        case .image(let im):
            ctx.interpolationQuality = .high
            ctx.draw(im, in: CGRect(x: 0, y: 0, width: w, height: h))
        }
    }
    // colour statistics, on every 4th pixel (the unrotated bitmap: rotation does not change the amount)
    var pageColoured = 0, pageSampled = 0
    if !gray {
        var y = 0
        while y < pxH { var x = 0; while x < pxW {
            let o = y * ctxRow + x * 4
            let r = Int(buffer[o]), g = Int(buffer[o+1]), b = Int(buffer[o+2])
            if max(r, g, b) - min(r, g, b) > 48 { pageColoured += 1 }
            pageSampled += 1; x += 4 }; y += 4 }
    } else {
        pageSampled = 1
    }
    coloured += pageColoured; sampled += pageSampled
    worst = max(worst, Double(pageColoured) / Double(max(1, pageSampled)))

    // pack to 24-bit rows and compress
    var rows = [[UInt8]](); rows.reserveCapacity(pxH)
    for y in 0..<pxH {
        let base = y * ctxRow
        if gray { rows.append(Array(buffer[base..<base + pxW])) }
        else {
            var row = [UInt8](repeating: 0, count: pxW * 3)
            var o = base, d = 0
            for _ in 0..<pxW { row[d] = buffer[o]; row[d+1] = buffer[o+1]; row[d+2] = buffer[o+2]; o += 4; d += 3 }
            rows.append(row)
        }
    }
    file.append(contentsOf: header(width: pxW, height: pxH, bpp: bpp, total: pages.count))
    file.append(contentsOf: compress(rows: rows, bpp: bpp))
}
do { try file.write(to: URL(fileURLWithPath: outPath)) } catch { FileHandle.standardError.write("cannot write output\n".data(using: .utf8)!); exit(5) }
let frac = sampled > 0 && !gray ? Double(coloured) / Double(sampled) : 0
print("{\"pages\":\(pages.count),\"colorFraction\":\(String(format: "%.5f", frac)),\"maxPageColorFraction\":\(String(format: "%.5f", worst))}")
