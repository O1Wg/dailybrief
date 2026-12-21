// A small, dim, looping video of a window at night, top-left, behind the page (dark theme only).
// Not loaded unless the window is 1200px or wider (so it fits beside the text column, never under it), or when Data Saver is on. If the visitor asked for less motion,
// a still frame is shown instead of the video. In the light theme nothing is downloaded until the visitor switches to dark. Everything comes from this site (see media-src in the CSP).
(function () {
  "use strict";

  var conn = navigator.connection;
  if (conn && conn.saveData) return;
  if (!window.matchMedia("(min-width: 1200px)").matches) return;
  var reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  var box = document.createElement("div");
  box.className = reduced ? "peek peek-still" : "peek";
  box.setAttribute("aria-hidden", "true");
  document.body.insertBefore(box, document.body.firstChild);
  if (reduced) return;

  var video = document.createElement("video");   // stays off the page, with nothing to download, until start()
  video.muted = true;
  video.defaultMuted = true;
  video.setAttribute("muted", "");          // some browsers only honour the attribute, and autoplay needs it
  video.loop = true;
  video.autoplay = true;
  video.playsInline = true;
  video.preload = "metadata";
  video.tabIndex = -1;
  video.disablePictureInPicture = true;

  // The browser takes the first file it can play: the webm looks the same at a third of the size, the mp4 is the fallback.
  var started = false;
  function start() {
    started = true;
    video.poster = "/media/peek-poster.jpg";
    [["/media/peek.webm", "video/webm"], ["/media/peek.mp4", "video/mp4"]].forEach(function (s) {
      var el = document.createElement("source");
      el.src = s[0];
      el.type = s[1];
      video.appendChild(el);
    });
    box.appendChild(video);
  }

  // Only play while it can be seen: not in a hidden tab, and not in the light theme (where it is hidden).
  function play() { var p = video.play(); if (p && p.catch) p.catch(function () {}); }
  function sync() {
    if (document.hidden || document.documentElement.dataset.theme === "light") video.pause();
    else {
      if (!started) start();
      play();
    }
  }
  document.addEventListener("visibilitychange", sync);
  new MutationObserver(sync).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  sync();
})();
