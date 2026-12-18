/**
 * Emits the browser-side affine pointer mapper shared by Live Preview and React export.
 * It maps viewport CSS pixels into the selected element's local border-box coordinates.
 */
export function emitPointerLocalCoordinatesHelperLines(indent = '', typed = false): string[] {
  return [
    typed
      ? 'function mapPointerToLocalCoordinates(el: Element | null, clientX: number, clientY: number) {'
      : 'function mapPointerToLocalCoordinates(el, clientX, clientY) {',
    '  var fallback = { localX: 0, localY: 0, localNormalizedX: 0.5, localNormalizedY: 0.5, localCenteredX: 0, localCenteredY: 0, localAngleDeg: 0, localWidth: 0, localHeight: 0, localTargetAvailable: false };',
    '  if (!el || !Number.isFinite(clientX) || !Number.isFinite(clientY) || typeof el.getBoundingClientRect !== "function") return fallback;',
    '  try {',
    typed
      ? '    var box = el as Element & { offsetWidth?: number; clientWidth?: number; offsetHeight?: number; clientHeight?: number };'
      : '    var box = el;',
    '    var rect = el.getBoundingClientRect();',
    '    var width = Number(box.offsetWidth) || Number(box.clientWidth) || 0;',
    '    var height = Number(box.offsetHeight) || Number(box.clientHeight) || 0;',
    '    if (!(width > 0)) width = Number(rect.width) || 0;',
    '    if (!(height > 0)) height = Number(rect.height) || 0;',
    '    if (!(width > 0) || !(height > 0)) return fallback;',
    '    var a = 1, b = 0, c = 0, d = 1;',
    typed
      ? '    for (var current: Element | null = el; current && current.nodeType === 1; current = current.parentElement) {'
      : '    for (var current = el; current && current.nodeType === 1; current = current.parentElement) {',
    '      var style = window.getComputedStyle(current);',
    '      var perspective = style.perspective || "none";',
    '      if (perspective !== "none" && perspective !== "0px") return fallback;',
    '      var transform = style.transform || "none";',
    '      var ta = 1, tb = 0, tc = 0, td = 1;',
    '      if (transform !== "none") {',
    '        if (typeof DOMMatrix !== "function") return fallback;',
    '        var matrix = new DOMMatrix(transform);',
    '        if (matrix.is2D === false) return fallback;',
    '        ta = matrix.a; tb = matrix.b; tc = matrix.c; td = matrix.d;',
    '      }',
    '      var zoom = Number.parseFloat(style.zoom);',
    '      if (Number.isFinite(zoom) && zoom > 0 && zoom !== 1) { ta *= zoom; tb *= zoom; tc *= zoom; td *= zoom; }',
    '      var na = ta * a + tc * b;',
    '      var nb = tb * a + td * b;',
    '      var nc = ta * c + tc * d;',
    '      var nd = tb * c + td * d;',
    '      a = na; b = nb; c = nc; d = nd;',
    '    }',
    '    var determinant = a * d - b * c;',
    '    if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-10) return fallback;',
    '    var minX = Math.min(0, a * width, c * height, a * width + c * height);',
    '    var minY = Math.min(0, b * width, d * height, b * width + d * height);',
    '    var originX = rect.left - minX;',
    '    var originY = rect.top - minY;',
    '    var dx = clientX - originX;',
    '    var dy = clientY - originY;',
    '    var localX = (d * dx - c * dy) / determinant;',
    '    var localY = (-b * dx + a * dy) / determinant;',
    '    if (!Number.isFinite(localX) || !Number.isFinite(localY)) return fallback;',
    '    var nx = localX / width;',
    '    var ny = localY / height;',
    '    return { localX: localX, localY: localY, localNormalizedX: nx, localNormalizedY: ny, localCenteredX: nx * 2 - 1, localCenteredY: ny * 2 - 1, localAngleDeg: Math.atan2(localY - height / 2, localX - width / 2) * 180 / Math.PI, localWidth: width, localHeight: height, localTargetAvailable: true };',
    '  } catch (_error) {',
    '    return fallback;',
    '  }',
    '}',
  ].map((line) => `${indent}${line}`);
}


/**
 * Emits a mapper from viewport CSS pixels into the page's canonical document
 * coordinate space. The page element's own CSS zoom/transform is inverted by
 * the shared affine mapper, so fixed-width pages remain in design pixels when
 * the browser scales them to fit a smaller viewport.
 */
export function emitPointerPageCoordinatesHelperLines(indent = '', typed = false): string[] {
  return [
    typed
      ? 'function mapPointerToPageCoordinates(page: Element | null, clientX: number, clientY: number) {'
      : 'function mapPointerToPageCoordinates(page, clientX, clientY) {',
    '  var fallback = { pageX: 0, pageY: 0, pageTargetAvailable: false };',
    '  if (!page) return fallback;',
    '  var point = mapPointerToLocalCoordinates(page, clientX, clientY);',
    '  if (!point.localTargetAvailable || !Number.isFinite(point.localX) || !Number.isFinite(point.localY)) return fallback;',
    '  var documentWidth = Number(page.getAttribute("data-folio-document-width"));',
    '  var documentHeight = Number(page.getAttribute("data-folio-document-height"));',
    '  var pageScaleX = Number.isFinite(documentWidth) && documentWidth > 0 && point.localWidth > 0 ? documentWidth / point.localWidth : 1;',
    '  var pageScaleY = Number.isFinite(documentHeight) && documentHeight > 0 && point.localHeight > 0 ? documentHeight / point.localHeight : 1;',
    '  var pageX = point.localX * pageScaleX;',
    '  var pageY = point.localY * pageScaleY;',
    '  if (!Number.isFinite(pageX) || !Number.isFinite(pageY)) return fallback;',
    '  return { pageX: pageX, pageY: pageY, pageTargetAvailable: true };',
    '}',
  ].map((line) => `${indent}${line}`);
}
