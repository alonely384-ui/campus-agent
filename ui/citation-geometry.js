/* Pure coordinate conversion. Stored rectangles use unrotated, crop-relative
 * PDF points with a top-left origin; PDF.js owns rotation and zoom. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CitationGeometry = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  function point(viewport, x, y, fallbackHeight) {
    var view = viewport.viewBox;
    var left = view ? view[0] : 0;
    var top = view ? view[3] : fallbackHeight;
    var result = viewport.convertToViewportPoint(left + x, top - y);
    return { x: result[0], y: result[1] };
  }
  return { point: point };
});
