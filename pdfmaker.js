'use strict';
// Minimal PDF writer: one JPEG image per page, no dependencies.
const A4 = [595.28, 841.89];

function makePdf(pages, opts = {}) {
  const margin = opts.margin === undefined ? 14 : opts.margin;
  const objs = [];                         // objs[i] = Buffer for object (i + 1)
  const add = b => { objs.push(Buffer.isBuffer(b) ? b : Buffer.from(b, 'latin1')); return objs.length; };
  add('');                                 // 1 = catalog (filled later)
  add('');                                 // 2 = pages tree (filled later)
  const kids = [];
  for (const pg of pages) {
    const fit = opts.size === 'fit';
    let pw, ph;
    if (fit) { pw = pg.w * 0.75; ph = pg.h * 0.75; } else { [pw, ph] = pg.w > pg.h && opts.autoRotate !== false ? [A4[1], A4[0]] : A4; }
    const aw = pw - 2 * (fit ? 0 : margin), ah = ph - 2 * (fit ? 0 : margin);
    const sc = Math.min(aw / pg.w, ah / pg.h), w = pg.w * sc, h = pg.h * sc;
    const x = (pw - w) / 2, y = (ph - h) / 2;
    const img = add(Buffer.concat([
      Buffer.from('<< /Type /XObject /Subtype /Image /Width ' + pg.w + ' /Height ' + pg.h + ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + pg.jpeg.length + ' >>\nstream\n', 'latin1'),
      pg.jpeg, Buffer.from('\nendstream', 'latin1')]));
    const content = 'q ' + w.toFixed(2) + ' 0 0 ' + h.toFixed(2) + ' ' + x.toFixed(2) + ' ' + y.toFixed(2) + ' cm /Im0 Do Q';
    const cs = add('<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream');
    const page = add('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + pw.toFixed(2) + ' ' + ph.toFixed(2) + '] /Resources << /XObject << /Im0 ' + img + ' 0 R >> >> /Contents ' + cs + ' 0 R >>');
    kids.push(page + ' 0 R');
  }
  objs[0] = Buffer.from('<< /Type /Catalog /Pages 2 0 R >>', 'latin1');
  objs[1] = Buffer.from('<< /Type /Pages /Kids [' + kids.join(' ') + '] /Count ' + kids.length + ' >>', 'latin1');
  const parts = [Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'latin1')], offsets = [];
  let pos = parts[0].length;
  objs.forEach((o, i) => {
    offsets.push(pos);
    const b = Buffer.concat([Buffer.from((i + 1) + ' 0 obj\n', 'latin1'), o, Buffer.from('\nendobj\n', 'latin1')]);
    parts.push(b); pos += b.length;
  });
  let xref = 'xref\n0 ' + (objs.length + 1) + '\n0000000000 65535 f \n';
  for (const o of offsets) xref += String(o).padStart(10, '0') + ' 00000 n \n';
  xref += 'trailer\n<< /Size ' + (objs.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + pos + '\n%%EOF\n';
  parts.push(Buffer.from(xref, 'latin1'));
  return Buffer.concat(parts);
}

// images: array of Buffers (png/jpg/...) -> PDF Buffer, using Electron's nativeImage to normalise to JPEG
function imagesToPdf(buffers, nativeImage, opts) {
  const pages = [];
  for (const b of buffers) {
    const img = nativeImage.createFromBuffer(b);
    if (img.isEmpty()) throw new Error('One of the files is not a readable image.');
    const s = img.getSize();
    pages.push({ jpeg: img.toJPEG(88), w: s.width, h: s.height });
  }
  if (!pages.length) throw new Error('Choose at least one image.');
  return makePdf(pages, opts);
}

module.exports = { makePdf, imagesToPdf };
