/* NameRadar icons — custom inline SVG set, one stroke system. No emoji. */
(function () {
  "use strict";
  function svg(inner, filled) {
    return '<svg viewBox="0 0 24 24" fill="' + (filled ? "currentColor" : "none") +
      '" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" ' +
      'stroke-linejoin="round" aria-hidden="true" focusable="false">' + inner + "</svg>";
  }
  window.NRIcons = {
    radar: svg('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5.5"/><circle cx="12" cy="12" r="2"/>' +
      '<path d="M12 12 L18.5 5.5"/><circle cx="16.6" cy="9.4" r="1.15" fill="currentColor" stroke="none"/>'),
    refresh: svg('<path d="M20 12a8 8 0 1 1-2.34-5.66"/><path d="M20 3v4h-4"/>'),
    bell: svg('<path d="M18 9a6 6 0 1 0-12 0c0 6-2.5 7-2.5 7h17S18 15 18 9"/><path d="M10 20a2.2 2.2 0 0 0 4 0"/>'),
    eye: svg('<path d="M2.5 12S6 5 12 5s9.5 7 9.5 7-3.5 7-9.5 7-9.5-7-9.5-7Z"/><circle cx="12" cy="12" r="3"/>'),
    plus: svg('<path d="M12 5v14M5 12h14"/>'),
    trash: svg('<path d="M4 7h16"/><path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/><path d="M6 7l1 13a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-13"/><path d="M10 11v6M14 11v6"/>'),
    star: svg('<path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8L3.5 9.7l5.9-.9Z"/>'),
    check: svg('<path d="M4.5 12.5l5 5L19.5 7"/>'),
    x: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
    bolt: svg('<path d="M13 2.5L4.5 13.5H11L9.5 21.5 19 10h-6.5Z"/>'),
    clock: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>'),
    external: svg('<path d="M14 4h6v6"/><path d="M20 4L11 13"/><path d="M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5"/>'),
    search: svg('<circle cx="11" cy="11" r="7"/><path d="M20.5 20.5L16 16"/>'),
    sliders: svg('<path d="M5 7h9M18 7h1M5 17h3M12 17h7"/><circle cx="16" cy="7" r="2.2"/><circle cx="10" cy="17" r="2.2"/>'),
    shield: svg('<path d="M12 3l7 2.5V11c0 5-3 8.5-7 10-4-1.5-7-5-7-10V5.5Z"/><path d="M9 12l2.2 2.2L15.5 10"/>'),
    gavel: svg('<path d="M13.5 4.5l6 6M11 7l6 6M14.8 3.2l6 6-2.3 2.3-6-6Z"/><path d="M10.5 10.5L4 17"/><path d="M3 21h8"/>'),
    tag: svg('<path d="M3.5 12.5v-9h9L21 12l-8.5 8.5Z"/><circle cx="8" cy="8" r="1.6"/>'),
    layers: svg('<path d="M12 3.5L21 8l-9 4.5L3 8Z"/><path d="M3.5 12.5L12 17l8.5-4.5"/><path d="M3.5 16.5L12 21l8.5-4.5"/>'),
    target: svg('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/>'),
    send: svg('<path d="M21 3L10.5 13.5"/><path d="M21 3l-6.8 18-3.7-7.5L3 9.8Z"/>')
  };
})();
