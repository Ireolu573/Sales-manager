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
  function flashDone(btn, doneText) {
    if (!btn || btn.dataset.moBusy) return;
    var orig = btn.textContent;
    btn.dataset.moBusy = '1';
    btn.textContent = doneText;
    btn.classList.add('mo-done');
    bump(btn);
    later(function () {
      btn.textContent = orig;
      btn.classList.remove('mo-done');
      delete btn.dataset.moBusy;
    }, 1500);
  }

  function animateSwap(container) {
    if (!container) return;
    container.classList.remove('mo-swap-in');
    void container.offsetWidth;
    container.classList.add('mo-swap-in');
  }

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
    // --- Platform phone mockups ---
    [].slice.call(document.querySelectorAll('.vis .ph')).forEach(function (ph) {
      addTilt(ph, 6, 5);
    });

    // Bottom nav tabs inside the phones jump to the matching platform tab
    var tabMap = { Home: 't1', Sale: 't1', Stock: 't2', Credit: 't3', Reports: 't4' };
    [].slice.call(document.querySelectorAll('.vis .tabsb')).forEach(function (bar) {
      bar.addEventListener('click', function (e) {
        var tab = e.target.closest('div');
        if (!tab || tab.parentElement !== bar) return;
        var label = (tab.textContent || '').trim();
        var targetId = tabMap[label];
        var targetBtn = targetId && document.getElementById(targetId);
        if (targetBtn) {
          targetBtn.click();
          return;
        }
        [].slice.call(bar.children).forEach(function (t) { t.classList.remove('on'); });
        tab.classList.add('on');
      });
    });

    // Panel 1: New sale (unit chips swap sample line items & totals)
    var p1 = document.getElementById('p1');
    if (p1) {
      var saleData = {
        Bag: {
          rows: [
            ['Layers mash, 50kg', '₦21,000 per bag', '2 bags'],
            ['Day-old chicks', '₦18,500 per crate', '2 crates']
          ],
          customer: 'Mama Tunde',
          total: '₦79,000',
          paid: 'Paid ₦50,000',
          owes: 'Owes ₦29,000',
          chip: '₦79,000 for Mama Tunde'
        },
        Crate: {
          rows: [
            ['Day-old chicks', '₦18,500 per crate', '3 crates'],
            ['Broiler eggs', '₦4,800 per crate', '4 crates']
          ],
          customer: 'Chidi Poultry Farm',
          total: '₦74,700',
          paid: 'Paid ₦40,000',
          owes: 'Owes ₦34,700',
          chip: '₦74,700 for Chidi Poultry'
        },
        Kg: {
          rows: [
            ['Layers mash (loose)', '₦450 per kg', '25 kg'],
            ['Fish feed pellets', '₦1,650 per kg', '10 kg']
          ],
          customer: 'Walk-in customer',
          total: '₦27,750',
          paid: 'Paid ₦27,750',
          owes: 'Settled',
          chip: '₦27,750 walk-in sale'
        },
        Head: {
          rows: [
            ['Broiler birds', '₦6,500 per head', '5 heads'],
            ['Point-of-lay hens', '₦8,200 per head', '2 heads']
          ],
          customer: 'Madam Ngozi',
          total: '₦48,900',
          paid: 'Paid ₦30,000',
          owes: 'Owes ₦18,900',
          chip: '₦48,900 for Madam Ngozi'
        }
      };
      var p1Chips = p1.querySelector('.chips');
      var p1Btn = p1.querySelector('.pbtn');
      var p1Chip = p1.querySelector('.vis .chip.c1');
      if (p1Chips) {
        p1Chips.addEventListener('click', function (e) {
          var chip = e.target.closest('span');
          if (!chip) return;
          var key = (chip.textContent || '').trim();
          var data = saleData[key];
          if (!data) return;
          [].slice.call(p1Chips.children).forEach(function (c) { c.classList.remove('on'); });
          chip.classList.add('on');
          var pcs = p1.querySelectorAll('.pad > .pc');
          if (pcs[0]) {
            pcs[0].innerHTML = data.rows.map(function (r) {
              return '<div class="li"><div><b>' + r[0] + '</b><span>' + r[1] + '</span></div><b>' + r[2] + '</b></div>';
            }).join('');
            animateSwap(pcs[0]);
          }
          if (pcs[1]) {
            pcs[1].querySelector('b').textContent = data.customer;
          }
          if (pcs[2]) {
            var st = pcs[2].querySelector('strong');
            st.textContent = data.total;
            bump(st);
          }
          var two = p1.querySelectorAll('.two .pc b');
          if (two[0]) two[0].textContent = data.paid;
          if (two[1]) {
            two[1].textContent = data.owes;
            two[1].parentElement.style.background = data.owes === 'Settled' ? 'var(--ok-bg)' : 'var(--warn-bg)';
            two[1].parentElement.style.color = data.owes === 'Settled' ? 'var(--ok)' : 'var(--warn)';
          }
          if (p1Chip) {
            p1Chip.querySelector('span').textContent = data.chip;
          }
        });
      }
      if (p1Btn) {
        p1Btn.addEventListener('click', function () {
          flashDone(p1Btn, 'Sale saved');
          if (p1Chip) bump(p1Chip);
        });
      }
    }

    // Panel 2: Stock (filter chips actually filter the stock list)
    var p2 = document.getElementById('p2');
    if (p2) {
      var stockRows = [
        { name: 'Layers mash, 50kg', sub: '₦21,000', badge: '4 left', cls: 'r', cat: 'Feed', low: true },
        { name: 'Broiler starter, 25kg', sub: '₦19,500', badge: '2 left', cls: 'r', cat: 'Feed', low: true },
        { name: 'Growers mash, 50kg', sub: '₦20,500', badge: '38 in stock', cls: 'g', cat: 'Feed', low: false },
        { name: 'Day-old chicks', sub: '₦18,500 per crate', badge: '12 crates', cls: 'g', cat: 'Chicks', low: false },
        { name: 'Newcastle vaccine', sub: 'Batch 24B', badge: 'Expires soon', cls: 'a', cat: 'Vet', low: true }
      ];
      var p2Chips = p2.querySelector('.chips');
      var p2List = p2.querySelector('.pad > .pc');
      var p2Btn = p2.querySelector('.pbtn');
      var p2Alert = p2.querySelector('.vis .chip.c2');
      if (p2Chips && p2List) {
        p2Chips.addEventListener('click', function (e) {
          var chip = e.target.closest('span');
          if (!chip) return;
          var key = (chip.textContent || '').trim();
          [].slice.call(p2Chips.children).forEach(function (c) { c.classList.remove('on'); });
          chip.classList.add('on');
          var filtered = stockRows.filter(function (r) {
            if (key === 'All') return true;
            if (key === 'Low') return r.low;
            return r.cat === key;
          });
          p2List.innerHTML = filtered.map(function (r) {
            return '<div class="li"><div><b>' + r.name + '</b><span>' + r.sub + '</span></div><span class="pill ' + r.cls + '">' + r.badge + '</span></div>';
          }).join('');
          animateSwap(p2List);
        });
      }
      if (p2Btn) {
        p2Btn.addEventListener('click', function () {
          flashDone(p2Btn, 'Restock logged');
          if (p2Alert) bump(p2Alert);
        });
      }
    }

    // Panel 3: Credit (clicking Send reminder pulses the WhatsApp bubble)
    var p3 = document.getElementById('p3');
    if (p3) {
      var p3Btn = p3.querySelector('.pbtn');
      var wa = p3.querySelector('.wa');
      if (p3Btn) {
        p3Btn.addEventListener('click', function () {
          flashDone(p3Btn, 'Reminder sent');
          if (wa) bump(wa);
        });
      }
    }

    // Panel 4: Reports (Today / Week / Month swap totals, bar heights, and top products)
    var p4 = document.getElementById('p4');
    if (p4) {
      var repData = {
        Today: {
          label: 'Sales today',
          total: '₦184,500',
          delta: '+12% vs yesterday',
          bars: [22, 40, 35, 58, 44, 68, 86],
          items: [
            ['Layers mash, 50kg', '5 bags', '₦105,000'],
            ['Day-old chicks', '3 crates', '₦55,500'],
            ['Fish feed, 15kg', '1 bag', '₦24,000']
          ]
        },
        Week: {
          label: 'Sales this week',
          total: '₦1,204,500',
          delta: '+8% vs last week',
          bars: [38, 52, 32, 70, 60, 92, 48],
          items: [
            ['Layers mash, 50kg', '41 bags', '₦861,000'],
            ['Day-old chicks', '14 crates', '₦259,000'],
            ['Broiler starter', '4 bags', '₦78,000']
          ]
        },
        Month: {
          label: 'Sales this month',
          total: '₦4,892,000',
          delta: '+19% vs last month',
          bars: [54, 66, 62, 78, 84, 96, 72],
          items: [
            ['Layers mash, 50kg', '162 bags', '₦3,402,000'],
            ['Day-old chicks', '51 crates', '₦943,500'],
            ['Growers mash, 50kg', '26 bags', '₦533,000']
          ]
        }
      };
      var p4Chips = p4.querySelector('.chips');
      if (p4Chips) {
        p4Chips.addEventListener('click', function (e) {
          var chip = e.target.closest('span');
          if (!chip) return;
          var key = (chip.textContent || '').trim();
          var data = repData[key];
          if (!data) return;
          [].slice.call(p4Chips.children).forEach(function (c) { c.classList.remove('on'); });
          chip.classList.add('on');
          var pn = p4.querySelector('.pn');
          if (pn) {
            pn.querySelector('small').textContent = data.label;
            var st = pn.querySelector('strong');
            st.textContent = data.total;
            pn.querySelector('span').textContent = data.delta;
            bump(st);
          }
          var bars = p4.querySelectorAll('.bars i');
          data.bars.forEach(function (h, idx) {
            if (bars[idx]) bars[idx].style.height = h + '%';
          });
          var pcs = p4.querySelectorAll('.pad > .pc');
          if (pcs[1]) {
            pcs[1].innerHTML = data.items.map(function (r) {
              return '<div class="li"><div><b>' + r[0] + '</b><span>' + r[1] + '</span></div><b>' + r[2] + '</b></div>';
            }).join('');
            animateSwap(pcs[1]);
          }
        });
      }
    }

    // --- Desktop counter mockup (.big .browser) ---
    var bigBrowser = document.querySelector('.big .browser');
    if (bigBrowser) {
      addTilt(bigBrowser, 4, 3);
      var urlSpan = bigBrowser.querySelector('.bchrome span');
      var titleEl = bigBrowser.querySelector('.dtop h4');
      var actBtn = bigBrowser.querySelector('.dtop .b');
      var dkEl = bigBrowser.querySelector('.dk');
      var cardEl = bigBrowser.querySelector('.dcard');
      var dsb = bigBrowser.querySelector('.dsb');

      var screens = {
        Dashboard: {
          url: 'app.agriledger.ng/dashboard',
          title: 'Dashboard',
          btn: 'Record sale',
          done: 'Sale opened',
          kpis: [
            ['Today\'s sales', '₦184,500', true],
            ['Sales this week', '₦1,204,500'],
            ['Owed to you', '₦96,200'],
            ['Low stock', '3 items']
          ],
          headers: ['Customer', 'Items', 'Status', 'Amount'],
          rows: [
            ['Mama Tunde', '2 bags layers mash, 2 crates chicks', '<span class="pill a">Part paid</span>', '₦79,000'],
            ['Walk-in customer', '1 bag layers mash', '<span class="pill g">Paid</span>', '₦21,000'],
            ['Alhaji Bello', '1 crate day-old chicks', '<span class="pill a">On credit</span>', '₦18,500'],
            ['Chidi Poultry Farm', '2 crates day-old chicks', '<span class="pill g">Paid</span>', '₦37,000']
          ]
        },
        'New sale': {
          url: 'app.agriledger.ng/sales/new',
          title: 'New sale',
          btn: 'Save sale',
          done: 'Sale saved',
          kpis: [
            ['Current cart', '₦79,000', true],
            ['Items', '4 units'],
            ['Paid now', '₦50,000'],
            ['Balance due', '₦29,000']
          ],
          headers: ['Product', 'Qty', 'Unit price', 'Line total'],
          rows: [
            ['Layers mash, 50kg', '2 bags', '₦21,000', '₦42,000'],
            ['Day-old chicks', '2 crates', '₦18,500', '₦37,000']
          ]
        },
        'Sales history': {
          url: 'app.agriledger.ng/sales',
          title: 'Sales history',
          btn: 'Export CSV',
          done: 'CSV ready',
          kpis: [
            ['Today', '12 sales', true],
            ['This week', '74 sales'],
            ['Paid', '₦1,108,300'],
            ['On credit', '₦96,200']
          ],
          headers: ['Date', 'Customer', 'Status', 'Total'],
          rows: [
            ['Today, 10:15', 'Mama Tunde', '<span class="pill a">Part paid</span>', '₦79,000'],
            ['Today, 09:42', 'Walk-in customer', '<span class="pill g">Paid</span>', '₦21,000'],
            ['Yesterday', 'Alhaji Bello', '<span class="pill r">Overdue</span>', '₦18,500'],
            ['Yesterday', 'Chidi Poultry Farm', '<span class="pill g">Paid</span>', '₦37,000']
          ]
        },
        Inventory: {
          url: 'app.agriledger.ng/inventory',
          title: 'Inventory',
          btn: 'Add product',
          done: 'Product added',
          kpis: [
            ['Products', '48'],
            ['Stock value', '₦3,480,000'],
            ['Low stock', '3 items'],
            ['Expiring soon', '1 batch']
          ],
          headers: ['Product', 'Unit', 'Price', 'Stock'],
          rows: [
            ['Layers mash, 50kg', 'Bag', '₦21,000', '<span class="pill r">4 left</span>'],
            ['Broiler starter, 25kg', 'Bag', '₦19,500', '<span class="pill r">2 left</span>'],
            ['Growers mash, 50kg', 'Bag', '₦20,500', '<span class="pill g">38 in stock</span>'],
            ['Day-old chicks', 'Crate', '₦18,500', '<span class="pill g">12 in stock</span>'],
            ['Fish feed, 15kg', 'Bag', '₦24,000', '<span class="pill g">21 in stock</span>'],
            ['Newcastle vaccine', 'Vial', '₦3,200', '<span class="pill a">Expires soon</span>']
          ]
        },
        Customers: {
          url: 'app.agriledger.ng/customers',
          title: 'Customers',
          btn: 'Send reminder',
          done: 'Reminder sent',
          kpis: [
            ['Total owed', '₦96,200', true],
            ['Customers', '5 owing'],
            ['Overdue', '1 account'],
            ['Collected', '₦245,000']
          ],
          headers: ['Customer', 'Phone', 'Due', 'Balance'],
          rows: [
            ['Alhaji Bello', '0803 ••• 4812', '<span class="pill r">9 days late</span>', '₦18,500'],
            ['Mama Tunde', '0805 ••• 2190', '<span class="pill a">Due Friday</span>', '₦29,000'],
            ['Chidi Poultry Farm', '0812 ••• 7741', '<span class="pill a">Due Friday</span>', '₦32,700'],
            ['Madam Ngozi', '0809 ••• 1158', '<span class="pill g">Next week</span>', '₦16,000']
          ]
        },
        Reports: {
          url: 'app.agriledger.ng/reports',
          title: 'Reports',
          btn: 'Download PDF',
          done: 'PDF ready',
          kpis: [
            ['This week', '₦1,204,500', true],
            ['This month', '₦4,892,000'],
            ['Top item', 'Layers mash'],
            ['Growth', '+8% wk']
          ],
          headers: ['Top product', 'Sold', 'Share', 'Revenue'],
          rows: [
            ['Layers mash, 50kg', '41 bags', '71%', '₦861,000'],
            ['Day-old chicks', '14 crates', '21%', '₦259,000'],
            ['Broiler starter', '4 bags', '6%', '₦78,000']
          ]
        },
        Settings: {
          url: 'app.agriledger.ng/settings',
          title: 'Settings',
          btn: 'Save changes',
          done: 'Saved',
          kpis: [
            ['Shop name', 'Green Valley'],
            ['Currency', 'NGN (₦)'],
            ['Staff', '3 active'],
            ['Default unit', 'Bag']
          ],
          headers: ['Setting', 'Scope', 'Status', 'Value'],
          rows: [
            ['Low-stock alert', 'Inventory', '<span class="pill g">Enabled</span>', '5 units'],
            ['WhatsApp reminders', 'Credit', '<span class="pill g">Ready</span>', 'Template on'],
            ['Receipt footer', 'Sales', '<span class="pill g">Custom</span>', 'Thank you'],
            ['Staff permissions', 'Team', '<span class="pill a">Owner</span>', '2 cashiers']
          ]
        }
      };

      var currentScreen = 'Inventory';

      function bindTableClicks() {
        var dtab = bigBrowser.querySelector('.dtab');
        if (!dtab) return;
        dtab.addEventListener('click', function (e) {
          var row = e.target.closest('tr');
          if (!row || row.rowIndex === 0) return;
          [].slice.call(dtab.querySelectorAll('tr')).forEach(function (r) { r.classList.remove('mo-row-on'); });
          row.classList.add('mo-row-on');
        });
      }

      function renderScreen(name) {
        var s = screens[name];
        if (!s) return;
        currentScreen = name;
        if (urlSpan) urlSpan.textContent = s.url;
        if (titleEl) titleEl.textContent = s.title;
        if (actBtn) {
          delete actBtn.dataset.moBusy;
          actBtn.classList.remove('mo-done');
          actBtn.textContent = s.btn;
        }
        if (dkEl) {
          dkEl.innerHTML = s.kpis.map(function (k) {
            return '<div' + (k[2] ? ' class="nv"' : '') + '><small>' + k[0] + '</small><strong>' + k[1] + '</strong></div>';
          }).join('');
          animateSwap(dkEl);
        }
        if (cardEl) {
          var h = '<tr>' +
            '<td style="font-weight:700;color:var(--muted)">' + s.headers[0] + '</td>' +
            '<td class="mu">' + s.headers[1] + '</td>' +
            '<td class="mu">' + s.headers[2] + '</td>' +
            '<td style="text-align:right;color:var(--muted)">' + s.headers[3] + '</td>' +
            '</tr>';
          var body = s.rows.map(function (r) {
            return '<tr><td><b>' + r[0] + '</b></td><td class="mu">' + r[1] + '</td><td class="mu">' + r[2] + '</td><td>' + r[3] + '</td></tr>';
          }).join('');
          cardEl.innerHTML = '<table class="dtab">' + h + body + '</table>';
          animateSwap(cardEl);
          bindTableClicks();
        }
      }

      if (dsb) {
        dsb.addEventListener('click', function (e) {
          var item = e.target.closest('.n');
          if (!item) return;
          var label = (item.textContent || '').trim();
          [].slice.call(dsb.querySelectorAll('.n')).forEach(function (n) { n.classList.remove('on'); });
          item.classList.add('on');
          renderScreen(label);
        });
      }
      if (actBtn) {
        actBtn.addEventListener('click', function () {
          var s = screens[currentScreen];
          flashDone(actBtn, s ? s.done : 'Saved');
        });
      }
      bindTableClicks();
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