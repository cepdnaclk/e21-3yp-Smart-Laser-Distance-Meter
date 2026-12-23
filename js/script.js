// SmartMeasure Pro — project site interactions (no dependencies)
(function () {
  "use strict";
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Scroll progress bar + nav shadow
  var bar = $(".progress span"), nav = $(".nav");
  function onScroll() {
    var h = document.documentElement, max = h.scrollHeight - h.clientHeight;
    if (bar) bar.style.width = (max > 0 ? (h.scrollTop / max) * 100 : 0) + "%";
    if (nav) nav.classList.toggle("is-scrolled", h.scrollTop > 8);
  }
  window.addEventListener("scroll", onScroll, { passive: true });
  onScroll();

  // Mobile menu
  var toggle = $(".nav__toggle");
  if (toggle && nav) {
    toggle.addEventListener("click", function () {
      var open = nav.classList.toggle("is-open");
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
    });
    $$(".nav__links a").forEach(function (a) {
      a.addEventListener("click", function () { nav.classList.remove("is-open"); toggle.setAttribute("aria-expanded", "false"); });
    });
  }

  // Highlight the nav link of the section in view
  var links = $$('.nav__links a[href^="#"]');
  if ("IntersectionObserver" in window && links.length) {
    var spy = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (!e.isIntersecting) return;
        links.forEach(function (a) { a.classList.toggle("is-current", a.getAttribute("href") === "#" + e.target.id); });
      });
    }, { rootMargin: "-45% 0px -50% 0px" });
    links.forEach(function (a) { var s = $(a.getAttribute("href")); if (s) spy.observe(s); });
  }

  // Count-up numbers
  function countUp(el) {
    var end = parseFloat(el.getAttribute("data-count")), start = null, dur = 1200;
    if (reduced) { el.textContent = end; return; }
    function step(t) {
      if (start === null) start = t;
      var p = Math.min((t - start) / dur, 1);
      el.textContent = Math.round(end * (1 - Math.pow(1 - p, 3)));
      if (p < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }

  // Reveal on scroll (and start count-ups when visible)
  var revealEls = $$(".reveal"), counters = $$("[data-count]");
  if ("IntersectionObserver" in window && !reduced) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (!e.isIntersecting) return;
        if (e.target.hasAttribute("data-count")) countUp(e.target); else e.target.classList.add("is-in");
        io.unobserve(e.target);
      });
    }, { threshold: 0.12 });
    revealEls.concat(counters).forEach(function (el) { io.observe(el); });
  } else {
    revealEls.forEach(function (el) { el.classList.add("is-in"); });
    counters.forEach(function (el) { el.textContent = el.getAttribute("data-count"); });
  }

  // Generic tab group: buttons[attr] switch panels[panelAttr] with the same value
  function tabs(btnSel, attr, panelSels) {
    var btns = $$(btnSel);
    function show(v) {
      btns.forEach(function (b) {
        var on = b.getAttribute(attr) === v;
        b.classList.toggle("is-active", on);
        b.setAttribute("aria-selected", on ? "true" : "false");
      });
      panelSels.forEach(function (p) {
        $$("[" + p + "]").forEach(function (el) { el.classList.toggle("is-active", el.getAttribute(p) === v); });
      });
    }
    btns.forEach(function (b) {
      b.addEventListener("click", function () { show(b.getAttribute(attr)); b._touched = true; });
    });
    return { buttons: btns, show: show };
  }

  // How it works: steps advance automatically until the visitor clicks one
  var steps = tabs(".step", "data-step", ["data-stage"]);
  if (steps.buttons.length && !reduced) {
    var i = 0, auto = setInterval(function () {
      if (steps.buttons.some(function (b) { return b._touched; })) { clearInterval(auto); return; }
      i = (i + 1) % steps.buttons.length;
      steps.show(steps.buttons[i].getAttribute("data-step"));
    }, 4500);
  }

  // Device hotspots and app feature tabs
  tabs(".hot", "data-hot", ["data-info"]);
  tabs(".tab", "data-tab", ["data-screen", "data-copy"]);

  // Old way / new way switch
  var list = $(".compare__list");
  $$(".switch__btn").forEach(function (b) {
    b.addEventListener("click", function () {
      $$(".switch__btn").forEach(function (x) { x.classList.toggle("is-active", x === b); });
      if (list) list.setAttribute("data-mode", b.getAttribute("data-mode"));
    });
  });
})();
