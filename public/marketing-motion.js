/* AgriLedger marketing page motion. See marketing-motion.css for the rules it switches on.
 *
 * Design rules:
 *  - Does nothing when the visitor prefers reduced motion.
 *  - Waits until the page is actually visible (index.html stays visibility:hidden until the
 *    session check in marketing-redirect.ts finishes), so entrance animations are never wasted.
 *  - Content can never get stuck hidden: any error, or a page that never reveals, restores
 *    the original text and removes the hidden start-states.
 *  - The "live" demo runs a few events and then stops. Nothing loops forever.
 */
(function () {
  'use strict';

  var root = document.documentElement;
  var reduce = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  if (!window.requestAnimationFrame || (reduce && reduce.matches)) return;

  var hero = document.querySelector('.hero');
  var stage = document.querySelector('.hs');
  if (!hero || !stage) return;

  var started = false;
  var originals = [];            // [element, original text] so everything can be restored
  var timers = [];

  function later(fn, ms) { var t = setTimeout(fn, ms); timers.push(t); return t; }

  function restoreAll() {
    timers.forEach(clearTimeout);
    originals.forEach(function (o) { o[0].textContent = o[1]; });
    root.classList.remove('mo');
    root.classList.remove('mo-go');
  }

  /* ---------- helpers ---------- */
  function group(n) { return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }

  // "₦184,500" -> { pre: "₦", n: 184500, post: "" }
  function parseNumber(text) {
    var m = /^(\D*?)(\d[\d,]*)(.*)$/.exec(text);
    return m ? { pre: m[1], n: parseInt(m[2].replace(/,/g, ''), 10), post: m[3] } : null;
  }

  function ease(t) { return 1 - Math.pow(1 - t, 3); }

  function countTo(el, from, to, pre, post, ms, done) {
    var t0 = null;
    function frame(now) {
      if (t0 === null) t0 = now;
      var p = Math.min(1, (now - t0) / ms);
      el.textContent = pre + group(from + (to - from) * ease(p)) + post;
      if (p < 1) requestAnimationFrame(frame); else if (done) done();
    }
    requestAnimationFrame(frame);
  }

  /* ---------- 1. start-states, applied while the page is still hidden ---------- */
  var counters = [];
  function prepare() {
    ['.eyebrow', 'h1', '.lead', '.cta', '.checks'].forEach(function (sel, i) {
      var el = hero.querySelector(sel);
      if (el) el.style.setProperty('--i', i);
    });

    [].slice.call(stage.querySelectorAll('.dbars, .bars')).forEach(function (box) {
      [].slice.call(box.children).forEach(function (bar, i) { bar.style.setProperty('--bi', i); });
    });

    [].slice.call(stage.querySelectorAll('.dk strong, .pn strong, .two .pc strong')).forEach(function (el) {
      var text = el.textContent;
      var p = parseNumber(text);
      if (!p) return;
      originals.push([el, text]);
      counters.push({ el: el, p: p });
      el.textContent = p.pre + '0' + p.post;       // zero until the count-up runs
    });

    root.classList.add('mo');
  }

  /* ---------- 2. count-ups ---------- */
  function runCounters() {
    counters.forEach(function (c, i) {
      later(function () {
        countTo(c.el, 0, c.p.n, c.p.pre, c.p.post, 1300, function () {
          c.el.textContent = c.p.pre + group(c.p.n) + c.p.post;
        });
      }, 700 + i * 90);
    });
  }

  /* ---------- 3. keep loops cheap: pause when off screen or tab hidden ---------- */
  var stageOnScreen = true;
  function syncPause() {
    var paused = !stageOnScreen || document.visibilityState === 'hidden';
    stage.classList.toggle('mo-paused', paused);
  }
  function watchStage() {
    if ('IntersectionObserver' in window) {
      new IntersectionObserver(function (entries) {
        stageOnScreen = entries[entries.length - 1].isIntersecting;
        syncPause();
      }, { threshold: 0.05 }).observe(stage);
    }
    document.addEventListener('visibilitychange', syncPause);
  }

  /* ---------- 4. "live" demo: cycles through events while visible ---------- */
  var events = [
    { icon: '#i-cart',  title: 'New sale recorded', text: 'Mama Tunde, \u20A621,000',      add: 21000 },
    { icon: '#i-check', title: 'Payment received',  text: 'Alhaji Bello, \u20A618,500' },
    { icon: '#i-cart',  title: 'New sale recorded', text: 'Walk-in customer, \u20A68,500', add: 8500 },
    { icon: '#i-alert', title: 'Low stock alert',   text: 'Broiler starter, 2 bags left' },
    { icon: '#i-bell',  title: 'Reminder sent',     text: 'Alhaji Bello, \u20A618,500' }
  ];

  function bump(el) {
    el.classList.remove('mo-bump');
    void el.offsetWidth;                            // restart the animation
    el.classList.add('mo-bump');
  }

  function applySale(add) {
    // every "Today's sales" figure: desktop KPI and the phone card
    var targets = [].slice.call(stage.querySelectorAll('.dk .nv strong, .pn strong'));
    targets.forEach(function (el) {
      var p = parseNumber(el.textContent);
      if (!p) return;
      var to = p.n + add;
      countTo(el, p.n, to, p.pre, p.post, 900);
      bump(el);
    });
    // "12 sales recorded" -> "13 sales recorded"
    var rec = stage.querySelector('.pn span');
    if (rec) {
      var m = /^(\d+)(.*)$/.exec(rec.textContent);
      if (m) rec.textContent = (parseInt(m[1], 10) + 1) + m[2];
    }
    [].slice.call(stage.querySelectorAll('.dbars i.t, .bars i.t')).forEach(function (bar) {
      bar.classList.remove('mo-flash'); void bar.offsetWidth; bar.classList.add('mo-flash');
    });
  }

  function showEvent(ev) {
    var chip = stage.querySelector('.chip.c1');
    if (!chip) return;
    chip.classList.add('mo-swap');
    later(function () {
      var use = chip.querySelector('use');
      var b = chip.querySelector('b');
      var s = chip.querySelector('span');
      if (use) use.setAttribute('href', ev.icon);
      if (b) b.textContent = ev.title;
      if (s) s.textContent = ev.text;
      chip.classList.remove('mo-swap');
      if (ev.add) applySale(ev.add);
    }, 240);
  }

  function runDemo() {
    if (!stage.querySelector('.chip.c1')) return;
    var i = 0;
    function tick() {
      if (!stageOnScreen || document.visibilityState === 'hidden') { later(tick, 1000); return; }
      showEvent(events[i]);
      i = (i + 1) % events.length;
      later(tick, 5200);
    }
    later(tick, 5000);
  }

  /* ---------- 4b. interactive 3D tilt & scroll parallax on hero stage ---------- */
  function heroInteractive() {
    if (!window.matchMedia || !window.matchMedia('(hover: hover)').matches) return;
    stage.style.transition = 'transform .35s cubic-bezier(.22, 1, .36, 1)';
    stage.addEventListener('mousemove', function (e) {
      var r = stage.getBoundingClientRect();
      var x = (e.clientX - r.left) / r.width - 0.5;
      var y = (e.clientY - r.top) / r.height - 0.5;
      stage.style.transform = 'perspective(1100px) rotateY(' + (x * 5).toFixed(2) + 'deg) rotateX(' + (-y * 4).toFixed(2) + 'deg)';
    });
    stage.addEventListener('mouseleave', function () {
      stage.style.transform = 'perspective(1100px) rotateY(0deg) rotateX(0deg)';
    });

    var ticking = false;
    window.addEventListener('scroll', function () {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(function () {
        var y = Math.min(window.scrollY, 600);
        stage.style.translate = '0 ' + (y * 0.04).toFixed(1) + 'px';
        ticking = false;
      });
    }, { passive: true });
  }

  /* ---------- 4c. interactive platform phones & desktop counter mockup ---------- */
  function addTilt(el, maxX, maxY) {
    if (!window.matchMedia || !window.matchMedia('(hover: hover)').matches) return;
    el.style.transition = 'transform .35s cubic-bezier(.22, 1, .36, 1)';
    el.addEventListener('mousemove', function (e) {
      var r = el.getBoundingClientRect();
      var x = (e.clientX - r.left) / r.width - 0.5;
      var y = (e.clientY - r.top) / r.height - 0.5;
      el.style.transform = 'perspective(1000px) rotateY(' + (x * maxX).toFixed(2) + 'deg) rotateX(' + (-y * maxY).toFixed(2) + 'deg)';
    });
    el.addEventListener('mouseleave', function () {
      el.style.transform = 'perspective(1000px) rotateY(0deg) rotateX(0deg)';
    });
  }

  function mockupInteractive() {
    // Platform phone mockups: unit chips, Save sale button, bottom nav tabs, and 3D tilt
    [].slice.call(document.querySelectorAll('.vis .ph')).forEach(function (ph) {
      addTilt(ph, 6, 5);
    });

    [].slice.call(document.querySelectorAll('.vis .chips')).forEach(function (group) {
      group.addEventListener('click', function (e) {
        var chip = e.target.closest('span');
        if (!chip) return;
        [].slice.call(group.children).forEach(function (c) { c.classList.remove('on'); });
        chip.classList.add('on');
      });
    });

    [].slice.call(document.querySelectorAll('.vis .tabsb')).forEach(function (bar) {
      bar.addEventListener('click', function (e) {
        var tab = e.target.closest('div');
        if (!tab || tab.parentElement !== bar) return;
        [].slice.call(bar.children).forEach(function (t) { t.classList.remove('on'); });
        tab.classList.add('on');
      });
    });

    [].slice.call(document.querySelectorAll('.vis .pbtn')).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var vis = btn.closest('.vis');
        var chip = vis && vis.querySelector('.chip.c1');
        if (chip) bump(chip);
        bump(btn);
      });
    });

    // Desktop counter mockup (.big .browser): sidebar nav, Add product button, table rows, 3D tilt
    var bigBrowser = document.querySelector('.big .browser');
    if (bigBrowser) {
      addTilt(bigBrowser, 4, 3);
      var dsb = bigBrowser.querySelector('.dsb');
      if (dsb) {
        dsb.addEventListener('click', function (e) {
          var item = e.target.closest('.n');
          if (!item) return;
          [].slice.call(dsb.querySelectorAll('.n')).forEach(function (n) { n.classList.remove('on'); });
          item.classList.add('on');
        });
      }
      var addBtn = bigBrowser.querySelector('.dtop .b');
      if (addBtn) {
        addBtn.addEventListener('click', function () { bump(addBtn); });
      }
      var dtab = bigBrowser.querySelector('.dtab');
      if (dtab) {
        dtab.addEventListener('click', function (e) {
          var row = e.target.closest('tr');
          if (!row || row.rowIndex === 0) return;
          [].slice.call(dtab.querySelectorAll('tr')).forEach(function (r) { r.classList.remove('mo-row-on'); });
          row.classList.add('mo-row-on');
        });
      }
    }
  }

  /* ---------- 5. scroll reveal for the rest of the page ---------- */
  var REVEAL = [
    '.band .sec-h', '.band .grid > *', '.band .list > *', '.band .cmp > *',
    '.band.faq details', '.band.final .wrap > *', '.big .pts > *', '.big .browser'
  ].join(',');

  function scrollReveal() {
    if (!('IntersectionObserver' in window)) return;
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (!e.isIntersecting) return;
        e.target.classList.add('rv-in');
        io.unobserve(e.target);
      });
    }, { threshold: 0.12, rootMargin: '0px 0px -8% 0px' });

    [].slice.call(document.querySelectorAll(REVEAL)).forEach(function (el) {
      if (hero.contains(el)) return;
      var sibs = el.parentElement ? [].slice.call(el.parentElement.children) : [el];
      el.style.setProperty('--rd', Math.min(sibs.indexOf(el), 4) * 70 + 'ms');
      el.classList.add('rv');
      io.observe(el);
    });
  }

  /* ---------- 6. header shadow ---------- */
  function headerShadow() {
    var header = document.querySelector('header.site');
    if (!header) return;
    var ticking = false;
    function update() { header.classList.toggle('is-stuck', window.scrollY > 8); ticking = false; }
    window.addEventListener('scroll', function () {
      if (!ticking) { ticking = true; requestAnimationFrame(update); }
    }, { passive: true });
    update();
  }

  /* ---------- boot ---------- */
  function visible() {
    try { return window.getComputedStyle(root).visibility !== 'hidden'; } catch (e) { return true; }
  }

  function start() {
    if (started) return;
    started = true;
    try {
      root.classList.add('mo-go');
      runCounters();
      watchStage();
      runDemo();
      heroInteractive();
      mockupInteractive();
      scrollReveal();
      headerShadow();
    } catch (err) {
      restoreAll();
      if (window.console) console.error('marketing-motion disabled:', err);
    }
  }

  try {
    prepare();
  } catch (err) {
    restoreAll();
    if (window.console) console.error('marketing-motion disabled:', err);
    return;
  }

  // Start the moment the page is revealed; give up after 10s (page stayed hidden, e.g. redirecting).
  var t0 = null;
  function waitForReveal(now) {
    if (started) return;
    if (t0 === null) t0 = now;
    if (visible()) { start(); return; }
    if (now - t0 > 10000) { start(); return; }
    requestAnimationFrame(waitForReveal);
  }
  requestAnimationFrame(waitForReveal);

  // Failsafe: if nothing started within 15s, show the page exactly as it was.
  later(function () { if (!started) restoreAll(); }, 15000);
})();