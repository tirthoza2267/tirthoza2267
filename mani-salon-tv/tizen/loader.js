/*
 * Mani Salon TV — installed-app loader (ES5, runs on Tizen 3.0).
 *
 * Loads the newest player code (tv.js) from the salon's Cloudflare site so fixes reach the TV
 * without reinstalling the app. If the site is unreachable, falls back to the copy bundled in
 * the .wgt. tv.js guards against running twice.
 */
(function () {
  'use strict';
  var server = String((window.MANI_CONFIG && window.MANI_CONFIG.server) || '').replace(/\/+$/, '');
  var fellBack = false;

  function loadLocal() {
    if (fellBack || window.__maniSalonStarted) return;
    fellBack = true;
    var s = document.createElement('script');
    s.src = 'tv.js';
    document.body.appendChild(s);
  }

  if (!server) { loadLocal(); return; }

  // Newest styles too (bundled tv.css is already applied; this only overrides it when online).
  var css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = server + '/tv.css?v=' + Math.floor(new Date().getTime() / 3600000);
  document.getElementsByTagName('head')[0].appendChild(css);

  var remote = document.createElement('script');
  // Hourly cache-buster: picks up updates without re-downloading on every launch.
  remote.src = server + '/tv.js?v=' + Math.floor(new Date().getTime() / 3600000);
  remote.onerror = loadLocal;
  document.body.appendChild(remote);
  setTimeout(loadLocal, 8000); // slow network at power-on: don't keep the screen black
})();
