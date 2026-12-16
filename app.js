/* =========================================================
   app.js — تطبيق «مواد شرعية»
   متابعة خطة الكتب + الملخصات + هل أنا ماشي بوتيرة كويسة ولا متأخر
   التخزين: localStorage دايمًا + مزامنة البناء المنهجي (firebase-sync-manhaj.js → ManhajCloud)
   ========================================================= */
(function () {
  "use strict";

  var STORE_KEY = "moad_state_v1";
  var TREE_KEY = "moad_tree_cache_v1";
  var TREE_TTL = 10 * 60 * 1000; // 10 دقايق
  var DAY = 86400000;

  var BOOKS = PLAN.books;                       // الخطة العامة (الرئيسية) — عليها الوتيرة بالساعات
  var CBOOKS = PLAN.courseBooks || [];          // مواد المعاهد (الفقه واللغة) — الوتيرة بالفصول
  var COURSES = PLAN.courses || {};
  var BOOK_BY_KEY = {};
  BOOKS.concat(CBOOKS).forEach(function (b) { BOOK_BY_KEY[b.key] = b; });
  var COL = { h: "الحفظ", a: "أساسي", t: "تكميلي", x: "إثرائي" };
  var YEAR_NAMES = ["", "الأولى", "الثانية", "الثالثة", "الرابعة", "الخامسة", "السادسة"];
  var SEM_NAMES = ["", "الأول", "الثاني"];
  var LEVEL_BY_ID = {};
  PLAN.levels.forEach(function (l) { LEVEL_BY_ID[l.id] = l; });
  var STAGE_BY_ID = {};
  PLAN.stages.forEach(function (st) { STAGE_BY_ID[st.id] = st; });

  var STATUS = {
    todo:  { label: "لم يبدأ", cls: "st-todo" },
    doing: { label: "جارٍ",    cls: "st-doing" },
    done:  { label: "تم",      cls: "st-done" }
  };

  /* ---------------- أدوات ---------------- */
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function pad(n) { return String(n).padStart(2, "0"); }
  function dateStr(d) { return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
  function todayStr() { return dateStr(new Date()); }
  function parseDate(s) {
    var p = String(s || "").split("-");
    if (p.length !== 3) return null;
    var d = new Date(+p[0], +p[1] - 1, +p[2]);
    return isNaN(d.getTime()) ? null : d;
  }
  function daysBetween(a, b) { return Math.round((b - a) / DAY); }
  function addDays(d, n) { var x = new Date(d.getTime()); x.setDate(x.getDate() + n); return x; }
  function fmtDate(d) {
    if (!d) return "—";
    if (typeof d === "string") d = parseDate(d);
    if (!d) return "—";
    return d.toLocaleDateString("ar-EG-u-nu-latn", { day: "numeric", month: "long", year: "numeric" });
  }
  function fmtNum(n, digits) {
    var f = Math.pow(10, digits == null ? 1 : digits);
    var v = Math.round(n * f) / f;
    return String(v);
  }
  function fmtHours(h) {
    if (h == null) return "مستمر";
    if (h < 1 && h > 0) return Math.round(h * 60) + " دقيقة";
    return fmtNum(h) + " ساعة";
  }
  function fmtMinutes(m) {
    if (!m) return "0 دقيقة";
    var h = Math.floor(m / 60), r = m % 60;
    if (!h) return r + " دقيقة";
    return h + " س" + (r ? " و" + r + " د" : "");
  }
  // عدد بصيغة عامية: يوم/يومين/3 أيام، شهر/شهرين/3 شهور، سنة/سنتين/3 سنين
  function plural(n, one, two, few, many) {
    if (n === 1) return one;
    if (n === 2) return two;
    if (Number.isInteger(n) && n >= 3 && n <= 10) return n + " " + few;
    return fmtNum(n) + " " + many;
  }
  function fmtSpan(days) {
    days = Math.round(Math.abs(days));
    if (days < 31) return plural(Math.max(days, 1), "يوم", "يومين", "أيام", "يوم");
    var months = Math.round(days / 30.4);
    if (months < 12) return plural(months, "شهر", "شهرين", "شهور", "شهر");
    var years = Math.round(days / 365 * 10) / 10;
    return plural(years, "سنة", "سنتين", "سنين", "سنة");
  }
  function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }

  /* ---------------- الحالة والتخزين ---------------- */
  function freshState() {
    return {
      v: 1, ts: 0,
      settings: {
        startDate: PLAN.defaults.startDate,
        hoursPerDay: PLAN.defaults.hoursPerDay,
        realism: PLAN.defaults.realism,
        courses: {}   // { fiqh: { startDate, semMonths }, lugha: {...} } — الفاضي = افتراضي المعهد من data.js
      },
      books: {},
      side: {},
      tests: {},
      log: []
    };
  }

  function normalize(s) {
    var base = freshState();
    if (!s || typeof s !== "object") return base;
    base.ts = +s.ts || 0;
    if (s.settings) {
      if (parseDate(s.settings.startDate)) base.settings.startDate = s.settings.startDate;
      var h = parseFloat(s.settings.hoursPerDay);
      if (h > 0 && h <= 16) base.settings.hoursPerDay = h;
      var r = parseFloat(s.settings.realism);
      if (r >= 1 && r <= 3) base.settings.realism = r;
      if (s.settings.courses && typeof s.settings.courses === "object") {
        Object.keys(COURSES).forEach(function (ck) {
          var c = s.settings.courses[ck];
          if (!c) return;
          var o = {};
          if (parseDate(c.startDate)) o.startDate = c.startDate;
          var m = parseFloat(c.semMonths);
          if (m >= 1 && m <= 12) o.semMonths = m;
          base.settings.courses[ck] = o;
        });
      }
    }
    if (s.books && typeof s.books === "object") {
      Object.keys(s.books).forEach(function (k) {
        var b = s.books[k] || {};
        base.books[k] = {
          status: STATUS[b.status] ? b.status : "todo",
          pct: clamp(parseInt(b.pct, 10) || 0, 0, 100),
          start: parseDate(b.start) ? b.start : null,
          end: parseDate(b.end) ? b.end : null,
          notes: typeof b.notes === "string" ? b.notes : ""
        };
      });
    }
    if (s.side && typeof s.side === "object") {
      Object.keys(s.side).forEach(function (k) { if (STATUS[s.side[k]]) base.side[k] = s.side[k]; });
    }
    if (s.tests && typeof s.tests === "object") {
      Object.keys(s.tests).forEach(function (k) {
        var t = s.tests[k] || {}, n = parseInt(t.n, 10) || 0;
        if (n > 0) base.tests[k] = { best: clamp(parseInt(t.best, 10) || 0, 0, n), last: clamp(parseInt(t.last, 10) || 0, 0, n), n: n, tries: parseInt(t.tries, 10) || 1, at: t.at || null };
      });
    }
    if (Array.isArray(s.log)) {
      base.log = s.log.filter(function (e) {
        return e && parseDate(e.d) && +e.m > 0;
      }).map(function (e) {
        return { d: e.d, m: Math.round(+e.m), b: BOOK_BY_KEY[e.b] ? e.b : null };
      });
    }
    return base;
  }

  function loadLocal() {
    try { return normalize(JSON.parse(localStorage.getItem(STORE_KEY))); }
    catch (e) { return freshState(); }
  }

  var state = loadLocal();

  function persist(opts) {
    state.ts = Date.now();
    try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (e) {}
    if (cloud()) cloud().saveApp(state, state.ts);
    if (!opts || opts.render !== false) render();
  }

  function bookState(key) {
    if (!state.books[key]) state.books[key] = { status: "todo", pct: 0, start: null, end: null, notes: "" };
    return state.books[key];
  }
  function peekBook(key) {
    var st = state.books[key] || { status: "todo", pct: 0, start: null, end: null, notes: "" };
    var b = BOOK_BY_KEY[key];
    if (!b || !b.lectures || !b.lectures.length) return st;
    // كتاب له قائمة محاضرات: التقدم = المحاضرات اللي خلصت ÷ الإجمالي (مش السلايدر)
    var lp = lectureProgress(b);
    var v = {}; for (var k in st) v[k] = st[k];
    v.pct = lp.total ? Math.round(lp.done / lp.total * 100) : 0;
    v.status = lp.done >= lp.total ? "done" : (lp.done > 0 ? "doing" : st.status === "doing" ? "doing" : "todo");
    v.lecDone = lp.done; v.lecTotal = lp.total;
    return v;
  }

  // إنجاز محاضرات الكتاب من مفاتيح ilm_moad_{key}_{NN} (نفس مفاتيح ilm-track.js)
  function lectureProgress(b) {
    var total = b.lectures.length, done = 0;
    b.lectures.forEach(function (l) {
      // محاضرات البناء المنهجي ليها معرّفها الخاص (stage1_riyad-al-saliheen_01)، والباقي moad_{key}_{NN}
      if (localStorage.getItem("ilm_" + (l.id || "moad_" + b.key + "_" + pad(l.n))) === "1") done++;
    });
    return { total: total, done: done };
  }

  function setLectureDone(id, val) {
    if (window.IlmTrack) window.IlmTrack.setDone(id, val);
    else {
      try {
        localStorage.setItem("ilm_" + id, val ? "1" : "0");
        localStorage.setItem("ilm_sync_ts", String(Date.now()));
      } catch (e) {}
    }
    render();
  }

  /* ---------------- الحسابات ---------------- */
  function totals() {
    var total = 0, done = 0;
    var levels = {}, stages = {};
    PLAN.levels.forEach(function (l) { levels[l.id] = { total: 0, done: 0, count: 0, finished: 0 }; });
    PLAN.stages.forEach(function (st) { stages[st.id] = { total: 0, done: 0, count: 0, finished: 0 }; });
    BOOKS.forEach(function (b) {
      var st = peekBook(b.key);
      [levels[b.level], stages[b.stage]].forEach(function (lv) {
        lv.count++;
        if (st.status === "done") lv.finished++;
        if (b.hours == null) return;
        var d = b.hours * st.pct / 100;
        lv.total += b.hours; lv.done += d;
      });
      if (b.hours == null) return;
      total += b.hours; done += b.hours * st.pct / 100;
    });
    return { total: total, done: done, levels: levels, stages: stages };
  }

  function bookMinutes(key) {
    var m = 0;
    state.log.forEach(function (e) { if (e.b === key) m += e.m; });
    return m;
  }

  function computePace() {
    var s = state.settings;
    var t = totals();
    var start = parseDate(s.startDate);
    var today = parseDate(todayStr());
    var eff = s.hoursPerDay / s.realism;       // ساعات «إنجاز» في اليوم
    var plannedDays = Math.ceil(t.total / eff);
    var plannedEnd = addDays(start, plannedDays);
    var out = {
      total: t.total, done: t.done, eff: eff, start: start, today: today,
      plannedEnd: plannedEnd, plannedDays: plannedDays
    };

    if (t.done >= t.total - 0.01) { out.phase = "finished"; return out; }
    if (today < start) {
      out.phase = "before";
      out.daysToStart = daysBetween(today, start);
      out.expectedBook = BOOKS[0];
      return out;
    }

    var elapsed = daysBetween(start, today) + 1;
    var expected = Math.min(t.total, elapsed * eff);
    var diff = t.done - expected;
    out.elapsed = elapsed;
    out.expected = expected;
    out.diff = diff;
    out.daysDiff = diff / eff;
    var margin = eff * 3; // سماحية 3 أيام
    out.phase = diff > margin ? "ahead" : (diff >= -margin ? "ontrack" : "behind");

    // الكتاب اللي المفروض تكون فيه حسب الترتيب
    var cum = 0;
    out.expectedBook = BOOKS[BOOKS.length - 1];
    for (var i = 0; i < BOOKS.length; i++) {
      if (BOOKS[i].hours == null) continue;
      cum += BOOKS[i].hours;
      if (cum >= expected) { out.expectedBook = BOOKS[i]; break; }
    }

    // تاريخ الانتهاء المتوقع بمعدلك الفعلي
    if (elapsed >= 7 && t.done > 0) {
      var rate = t.done / elapsed;
      out.projectedEnd = addDays(today, Math.ceil((t.total - t.done) / rate));
    }

    // المطلوب يوميًا عشان تخلص في الميعاد المخطط
    var daysLeft = daysBetween(today, plannedEnd);
    out.daysLeft = daysLeft;
    if (daysLeft > 0) out.neededPerDay = (t.total - t.done) * s.realism / daysLeft;
    return out;
  }

  function logStats() {
    var byDay = {};
    state.log.forEach(function (e) { byDay[e.d] = (byDay[e.d] || 0) + e.m; });
    var today = parseDate(todayStr());
    var week = 0, days = [];
    for (var i = 13; i >= 0; i--) {
      var d = dateStr(addDays(today, -i));
      var m = byDay[d] || 0;
      days.push({ d: d, m: m });
      if (i < 7) week += m;
    }
    var streak = 0;
    var cursor = byDay[dateStr(today)] ? today : addDays(today, -1);
    while (byDay[dateStr(cursor)]) { streak++; cursor = addDays(cursor, -1); }
    var target = Math.round(state.settings.hoursPerDay * 60 * 7);
    return { today: byDay[dateStr(today)] || 0, week: week, target: target, days: days, streak: streak };
  }

  /* ---------------- المعاهد: الوتيرة بالفصول ---------------- */
  var SEM_DAYS_PER_MONTH = 30.44;

  function courseSettings(ck) {
    var c = COURSES[ck], s = (state.settings.courses || {})[ck] || {};
    return {
      startDate: parseDate(s.startDate) ? s.startDate : c.defaults.startDate,
      semMonths: s.semMonths > 0 ? s.semMonths : c.defaults.semMonths,
      custom: !!(s.startDate || s.semMonths)
    };
  }

  // اسم العمود: من سنة معيّنة المعهد بيسمّي «أساسي» «الدراسة»
  function colName(c, col, year) {
    return col === "a" && c.colA2From && year >= c.colA2From ? "الدراسة" : COL[col];
  }
  function semLabel(p) { return "السنة " + YEAR_NAMES[p.year] + " · الفصل " + SEM_NAMES[p.sem]; }
  function semShort(p) { return "س" + p.year + " ف" + p.sem; }

  // نسبة المادة جوه مكان معيّن: لو المادة متقسمة على أكتر من فصل في نفس المعهد (زي قطر الندى في البهوتي)
  // كل فصل بياخد جزءه من النسبة: الجزء الأول = أول 50%، والتاني = الباقي
  function placePct(key, pl) {
    var b = BOOK_BY_KEY[key], pct = peekBook(key).pct;
    var same = b.places.filter(function (p) { return p.course === pl.course; });
    if (same.length < 2) return pct;
    var i = same.indexOf(pl), n = same.length;
    return clamp(pct * n - i * 100, 0, 100);
  }

  // الفصول مفرودة بالترتيب: [{ year, sem, idx, rows: [{ subject, items: [{ key, place }] }] }]
  var SEMS_CACHE = {};
  function courseSems(ck) {
    if (SEMS_CACHE[ck]) return SEMS_CACHE[ck];
    var c = COURSES[ck], out = [], byOrder = {};
    c.items.forEach(function (it) { byOrder[it.place.order] = it; });
    var order = 0;
    c.years.forEach(function (yr, yi) {
      yr.forEach(function (sem, si) {
        var S = { year: yi + 1, sem: si + 1, idx: out.length, rows: [] };
        sem.forEach(function (row) {
          var R = { subject: row[0], items: [] };
          ["h", "a", "t", "x"].forEach(function (col) {
            (row[1][col] || []).forEach(function () { R.items.push(byOrder[order++]); });
          });
          S.rows.push(R);
        });
        out.push(S);
      });
    });
    return (SEMS_CACHE[ck] = out);
  }

  // تقدم الفصل = متوسط نسب مواد الحفظ والأساسي والتكميلي (الإثرائي اختياري ومش داخل في الوتيرة)
  function semStats(S) {
    var core = 0, sum = 0, all = 0, done = 0, extra = 0, extraDone = 0;
    S.rows.forEach(function (R) {
      R.items.forEach(function (it) {
        var p = placePct(it.key, it.place);
        all++;
        if (it.place.col === "x") { extra++; if (p >= 100) extraDone++; return; }
        core++; sum += p; if (p >= 100) done++;
      });
    });
    return { core: core, pct: core ? sum / core : 0, done: done, all: all, extra: extra, extraDone: extraDone };
  }

  function coursePace(ck) {
    var cs = courseSettings(ck), sems = courseSems(ck), N = sems.length;
    var semDays = cs.semMonths * SEM_DAYS_PER_MONTH;
    var start = parseDate(cs.startDate), today = parseDate(todayStr());
    var stats = sems.map(semStats);
    var actual = stats.reduce(function (a, s) { return a + s.pct / 100; }, 0); // بالفصول
    var cur = 0; while (cur < N && stats[cur].pct >= 99.5) cur++;
    var out = { N: N, semDays: semDays, start: start, today: today, stats: stats, actual: actual, current: cur,
      plannedEnd: addDays(start, Math.round(N * semDays)), settings: cs };
    if (cur >= N) { out.phase = "finished"; return out; }
    if (today < start) { out.phase = "before"; out.daysToStart = daysBetween(today, start); out.expectedIdx = 0; return out; }
    var elapsedDays = daysBetween(start, today) + 1;
    var expected = Math.min(N, elapsedDays / semDays);
    out.elapsedDays = elapsedDays;
    out.expected = expected;
    out.expectedIdx = Math.min(N - 1, Math.floor(expected));
    out.semDay = Math.min(Math.round(semDays), Math.round((expected - out.expectedIdx) * semDays) + 1); // اليوم كام في الفصل المفروض
    out.diff = actual - expected;
    out.daysDiff = out.diff * semDays;
    out.phase = out.daysDiff > 14 ? "ahead" : (out.daysDiff >= -14 ? "ontrack" : "behind");
    if (elapsedDays >= 30 && actual > 0) out.projectedEnd = addDays(today, Math.ceil((N - actual) * elapsedDays / actual));
    return out;
  }

  // المعهد اللي المادة جاية منه في السياق الحالي (للرجوع والتنقل)
  function ctxCourse(b) {
    if (!b.places) return null;
    var hit = b.places.filter(function (p) { return p.course === ui.course; })[0];
    return hit ? hit.course : b.home;
  }

  /* ---------------- البناء المنهجي (تطبيق «منهجي في طلب العلم») ----------------
     نفس الدومين ونفس حساب المزامنة: بنقرا data.js بتاعه، ونبني منه محاضرات كل كتاب فيه albinaa،
     والإنجاز من نفس مفاتيح ilm_<id> اللي ilm-track.js بيزامنها للتطبيقين. */
  var ALB_KEY = "moad_albinaa_cache_v1";
  var ALB = { stages: null, at: 0, loading: false, error: null };
  try { var ac = JSON.parse(localStorage.getItem(ALB_KEY)); if (ac && ac.stages) { ALB.stages = ac.stages; ALB.at = ac.at || 0; } } catch (e) {}
  var ALB_BOOKS = BOOKS.filter(function (b) { return b.albinaa; });

  function albStageNum(sk) { return String(sk).replace(/\D/g, ""); }
  function albHref(path) { return (PLAN.albinaa && PLAN.albinaa.url || "") + path; }

  // محاضرات كتاب من البناء المنهجي، مرتبة بترتيب المراجع في data.js
  function applyAlbinaa() {
    ALB_BOOKS.forEach(function (b) {
      var list = [], n = 0;
      b.albGroups = [];
      (b.albinaa || []).forEach(function (ref) {
        var st = ALB.stages && ALB.stages[ref[0]];
        var sub = st && (st.subjects || []).filter(function (x) { return x.key === ref[1]; })[0];
        if (!sub) { b.albGroups.push({ stage: st ? st.name : ref[0], name: ref[1], missing: !!ALB.stages, items: [] }); return; }
        var folder = "stage-" + albStageNum(ref[0]) + "/" + sub.key + "/";
        var g = { stage: st.name, name: sub.name, sheikh: sub.sheikh, href: albHref(folder), items: [] };
        (sub.lectures || []).forEach(function (l) {
          var it = { n: ++n, id: l.id, title: l.title || ("محاضرة " + l.n), href: l.file ? albHref(folder + l.file) : null };
          g.items.push(it); list.push(it);
        });
        b.albGroups.push(g);
      });
      b.lectures = list.length ? list : null;
    });
  }
  applyAlbinaa();

  function loadAlbinaa(force) {
    if (!ALB_BOOKS.length || ALB.loading || !PLAN.albinaa) return;
    if (!force && ALB.stages && Date.now() - ALB.at < TREE_TTL) return;
    if (!force && ALB.error && Date.now() - (ALB.errAt || 0) < 60000) return;
    ALB.loading = true;
    fetch(albHref("data.js") + "?t=" + Math.floor(Date.now() / 60000), { cache: "no-store" })
      .then(function (r) { if (!r.ok) throw new Error("http" + r.status); return r.text(); })
      .then(function (txt) {
        // data.js بتاع البناء بيعرّف const SITE_DATA — بنقيّمه في دالة منفصلة عشان ما يتعارضش مع SITE_DATA بتاعنا
        var sd = new Function(txt + "\n;return SITE_DATA;")();
        var stages = {};
        Object.keys(sd.stages || {}).forEach(function (k) {
          var st = sd.stages[k];
          stages[k] = { name: st.name, subjects: (st.subjects || []).map(function (x) {
            return { key: x.key, name: x.name, sheikh: x.sheikh, lectures: (x.lectures || []).map(function (l) { return { id: l.id, n: l.n, title: l.title, file: l.file }; }) };
          }) };
        });
        ALB.stages = stages; ALB.at = Date.now(); ALB.error = null;
        try { localStorage.setItem(ALB_KEY, JSON.stringify({ stages: stages, at: ALB.at })); } catch (e) {}
        applyAlbinaa();
      })
      .catch(function (e) { ALB.error = e.message || "net"; ALB.errAt = Date.now(); })
      .then(function () { ALB.loading = false; render(); });
  }

  /* ---------------- الملخصات ---------------- */
  var tree = { files: null, error: null, loading: false, at: 0 };

  function loadTreeCache() {
    try {
      var c = JSON.parse(localStorage.getItem(TREE_KEY));
      if (c && Array.isArray(c.files)) { tree.files = c.files; tree.at = c.at || 0; }
    } catch (e) {}
  }
  loadTreeCache();

  // الفولدرات اللي التطبيق بيدوّر فيها على الملخصات: books + فولدر كل قسم في PLAN.sections
  var TREE_RE = new RegExp("^(books|" + Object.keys(PLAN.sections || {}).map(function (k) { return PLAN.sections[k].folder; }).join("|") + ")/");

  function discover(force) {
    if (tree.loading) return;
    if (!force && tree.files && Date.now() - tree.at < TREE_TTL) return;
    // بعد فشل (نت أو حد طلبات GitHub) ما نعيدش المحاولة مع كل رسم للصفحة: استنى دقيقة
    if (!force && tree.error && Date.now() - (tree.errAt || 0) < 60000) return;
    if (location.protocol === "file:") { tree.error = "local"; return; }
    tree.loading = true;
    var r = PLAN.repo;
    var url = "https://api.github.com/repos/" + r.owner + "/" + r.name + "/git/trees/" + r.branch + "?recursive=1";
    fetch(url, { headers: { Accept: "application/vnd.github+json" } })
      .then(function (res) {
        if (!res.ok) throw new Error(res.status === 403 ? "rate" : "http" + res.status);
        return res.json();
      })
      .then(function (json) {
        tree.files = (json.tree || []).filter(function (t) {
          return t.type === "blob" && TREE_RE.test(t.path);
        }).map(function (t) { return t.path; });
        tree.at = Date.now();
        tree.error = null;
        try { localStorage.setItem(TREE_KEY, JSON.stringify({ files: tree.files, at: tree.at })); } catch (e) {}
      })
      .catch(function (e) { tree.error = e.message || "net"; tree.errAt = Date.now(); })
      .then(function () { tree.loading = false; render(); });
  }

  var SUMMARY_EXT = /\.(html?|pdf|md|png|jpe?g|webp|txt|apkg|tsv)$/i;

  function parseSummaryName(path) {
    var name = path.split("/").pop();
    var base = name.replace(/\.[^.]+$/, "");
    var m = base.match(/^(\d+)[\s._-]*(.*)$/);
    var n = m ? parseInt(m[1], 10) : null;
    var rest = (m ? m[2] : base).replace(/[-_]+/g, " ").trim();
    var title = rest || (n != null ? "الدرس " + n : base);
    return { n: n, title: title, ext: (name.match(/\.([^.]+)$/) || [])[1] || "" };
  }

  function summariesFor(book) {
    var list = [];
    var seen = {};
    (PLAN.summaries[book.key] || []).forEach(function (s) {
      var info = parseSummaryName(s.file);
      list.push({ n: s.n != null ? s.n : info.n, title: s.title || info.title, file: s.file, ext: info.ext.toLowerCase() });
      seen[s.file] = true;
    });
    (tree.files || []).forEach(function (p) {
      if (p.indexOf(book.folder + "/") !== 0 || seen[p]) return;
      if (p.slice(book.folder.length + 1).indexOf("/") !== -1) return; // ملفات الفولدرات الفرعية (السلاسل) ليها صفحتها
      var name = p.split("/").pop();
      if (/^readme/i.test(name) || name.charAt(0) === "." || !SUMMARY_EXT.test(name)) return;
      var info = parseSummaryName(p);
      list.push({ n: info.n, title: info.title, file: p, ext: info.ext.toLowerCase() });
    });
    if (book.lectures) {
      var byN = {};
      list.forEach(function (s) { if (s.n != null && !byN[s.n]) byN[s.n] = s; });
      book.lectures.forEach(function (l) {
        var s = byN[l.n];
        if (s) { s.fileTitle = s.title; s.title = l.title; s.dur = l.dur; }
        else list.push({ n: l.n, title: l.title, dur: l.dur, file: null, ext: "", pending: true });
      });
    }
    list.sort(function (a, b) {
      var an = a.n == null ? 9999 : a.n, bn = b.n == null ? 9999 : b.n;
      return an - bn || (a.file || "").localeCompare(b.file || "", "ar");
    });
    list.forEach(function (s) {
      s.id = lectureIdOf(book, s);
      s.done = s.id ? localStorage.getItem("ilm_" + s.id) === "1" : false;
      s.hl = s.id ? hlStats(s.id) : { marks: 0, notes: 0 };
    });
    return list;
  }

  // معرّف صفحة الملخص (data-lecture-id): moad_{key}_{NN} — نفس اللي لازم يتكتب جوه الملف
  function lectureIdOf(book, s) {
    return s.n != null ? "moad_" + book.key + "_" + pad(s.n) : null;
  }

  // عدد التظليلات والتعليقات من تخزين ilm-highlight.js (ilm_hl_<id>)
  function hlStats(id) {
    try {
      var raw = JSON.parse(localStorage.getItem("ilm_hl_" + id));
      if (!raw) return { marks: 0, notes: 0 };
      var groups = {};
      Object.keys(raw.blocks || {}).forEach(function (k) {
        var html = String(raw.blocks[k] || "");
        var re = /data-hl-group="([^"]+)"/g, m;
        while ((m = re.exec(html))) groups[m[1]] = 1;
      });
      var notes = Object.keys(raw.notes || {}).filter(function (k) { return raw.notes[k]; }).length;
      return { marks: Object.keys(groups).length, notes: notes };
    } catch (e) { return { marks: 0, notes: 0 }; }
  }

  function summaryHref(s) {
    var r = PLAN.repo;
    if (/^(html?|pdf|png|jpe?g|webp|txt)$/.test(s.ext)) {
      return s.file.split("/").map(encodeURIComponent).join("/");
    }
    return "https://github.com/" + r.owner + "/" + r.name + "/blob/" + r.branch + "/" + s.file.split("/").map(encodeURIComponent).join("/");
  }

  function uploadHref(book) {
    var r = PLAN.repo;
    return "https://github.com/" + r.owner + "/" + r.name + "/upload/" + r.branch + "/" + book.folder;
  }
  function folderHref(book) {
    var r = PLAN.repo;
    return "https://github.com/" + r.owner + "/" + r.name + "/tree/" + r.branch + "/" + book.folder;
  }

  /* ---------------- مكوّنات العرض ---------------- */
  function bar(pct, cls) {
    pct = clamp(pct, 0, 100);
    return '<div class="bar ' + (cls || "") + '"><span style="width:' + pct.toFixed(1) + '%"></span></div>';
  }

  function statusPill(st) {
    var s = STATUS[st] || STATUS.todo;
    return '<span class="pill ' + s.cls + '">' + s.label + "</span>";
  }

  function levelPill(id) {
    var l = LEVEL_BY_ID[id];
    if (!l) return '<span class="pill">' + esc(id) + "</span>";
    return '<span class="pill lv-' + l.stage + '">' + esc(l.label) + "</span>" +
      '<span class="pill lv-sub">' + esc(l.name) + "</span>";
  }

  function optLabel(b) { return b.course ? esc(b.title) : b.n + ". " + esc(b.title); }
  function bookOptions(selected) {
    var doing = BOOKS.concat(CBOOKS).filter(function (b) { return peekBook(b.key).status === "doing"; });
    var html = '<option value="">بدون كتاب محدد</option>';
    if (doing.length) {
      html += '<optgroup label="الجارية">';
      doing.forEach(function (b) {
        html += '<option value="' + b.key + '"' + (b.key === selected ? " selected" : "") + ">" + optLabel(b) + "</option>";
      });
      html += "</optgroup>";
    }
    // مواد الفصل الحالي في كل معهد
    Object.keys(COURSES).forEach(function (ck) {
      var c = COURSES[ck], p = coursePace(ck), S = courseSems(ck)[Math.min(p.current, p.N - 1)], seen = {};
      html += '<optgroup label="' + esc(c.icon + " " + c.title + " — " + semLabel(S)) + '">';
      S.rows.forEach(function (R) {
        R.items.forEach(function (it) {
          var b = BOOK_BY_KEY[it.key];
          if (seen[b.key] || peekBook(b.key).status === "doing") return;
          seen[b.key] = 1;
          html += '<option value="' + b.key + '"' + (b.key === selected ? " selected" : "") + ">" + optLabel(b) + "</option>";
        });
      });
      html += "</optgroup>";
    });
    if (selected && BOOK_BY_KEY[selected] && BOOK_BY_KEY[selected].course && html.indexOf('value="' + selected + '" selected') === -1) {
      html += '<option value="' + selected + '" selected>' + optLabel(BOOK_BY_KEY[selected]) + "</option>";
    }
    PLAN.stages.forEach(function (l) {
      html += '<optgroup label="' + esc(l.name) + '">';
      BOOKS.forEach(function (b) {
        if (b.stage !== l.id || b.hours == null || peekBook(b.key).status === "doing") return;
        html += '<option value="' + b.key + '"' + (b.key === selected ? " selected" : "") + ">" + b.n + ". " + esc(b.title) + "</option>";
      });
      html += "</optgroup>";
    });
    return html;
  }

  function defaultLogBook() {
    var all = BOOKS.concat(CBOOKS);
    for (var i = 0; i < all.length; i++) if (peekBook(all[i].key).status === "doing") return all[i].key;
    for (var j = 0; j < BOOKS.length; j++) if (peekBook(BOOKS[j].key).status !== "done") return BOOKS[j].key;
    return "";
  }

  /* ---------------- الصفحة الرئيسية ---------------- */
  var ui = { filter: "all", q: "", logBook: null, course: null, openYears: {} };

  function paceCard() {
    var p = computePace();
    var s = state.settings;
    var badge, head, cls;

    if (p.phase === "finished") {
      return '<section class="card pace pace-ahead"><div class="pace-top"><span class="badge">🎉 خلصت الخطة</span></div>' +
        "<h2>الحمد لله، خلصت كل كتب الخطة العامة</h2><p>دلوقتي وقت التطبيق المستمر والمراجعة، وكمّل خطتي الفقه واللغة.</p></section>";
    }

    if (p.phase === "before") {
      return '<section class="card pace pace-before">' +
        '<div class="pace-top"><span class="badge">⏳ لسه ما بدأتش</span></div>' +
        "<h2>الخطة تبدأ " + (p.daysToStart === 1 ? "بكرة" : "بعد " + fmtSpan(p.daysToStart)) + " — " + esc(fmtDate(p.start)) + "</h2>" +
        "<p>أول كتاب: <a href=\"#/book/" + p.expectedBook.key + "\">" + esc(p.expectedBook.title) + "</a></p>" +
        '<div class="stats3">' +
          stat("إجمالي الخطة", fmtNum(p.total, 0) + " ساعة") +
          stat("بمعدل يومي", fmtNum(s.hoursPerDay) + " ساعة") +
          stat("الانتهاء المخطط", fmtDate(p.plannedEnd)) +
        "</div></section>";
    }

    if (p.phase === "ahead") {
      cls = "pace-ahead"; badge = "🚀 سابق الخطة";
      head = "إنت سابق الخطة بحوالي " + fmtSpan(p.daysDiff) + " — ما شاء الله، كمّل";
    } else if (p.phase === "ontrack") {
      cls = "pace-ontrack"; badge = "✅ ماشي على الوتيرة";
      head = "وتيرتك كويسة ومطابقة للخطة تقريبًا";
    } else {
      cls = "pace-behind"; badge = "⚠️ متأخر";
      head = "إنت متأخر عن الخطة بحوالي " + fmtSpan(p.daysDiff) + " (" + fmtNum(-p.diff) + " ساعة إنجاز)";
    }

    var html = '<section class="card pace ' + cls + '">' +
      '<div class="pace-top"><span class="badge">' + badge + '</span><span class="muted">اليوم ' + p.elapsed + " من الخطة</span></div>" +
      "<h2>" + esc(head) + "</h2>" +
      '<div class="stats3">' +
        stat("أنجزت", fmtNum(p.done) + " ساعة") +
        stat("المفروض لحد النهارده", fmtNum(p.expected) + " ساعة") +
        stat(p.diff >= 0 ? "الفرق (لصالحك)" : "الفرق (عليك)", fmtNum(Math.abs(p.diff)) + " ساعة", p.diff >= 0 ? "pos" : "neg") +
      "</div>" +
      '<ul class="pace-lines">' +
        "<li>المفروض تكون دلوقتي في: <a href=\"#/book/" + p.expectedBook.key + "\">" + p.expectedBook.n + ". " + esc(p.expectedBook.title) + "</a>" +
          ' <span class="muted small">(' + esc(LEVEL_BY_ID[p.expectedBook.level].label) + ")</span></li>" +
        "<li>الانتهاء المخطط: <strong>" + esc(fmtDate(p.plannedEnd)) + "</strong>" +
          (p.projectedEnd ? " — بمعدلك الحالي: <strong>" + esc(fmtDate(p.projectedEnd)) + "</strong>" : ' — <span class="muted">التوقع بمعدلك بيظهر بعد أسبوع من البداية</span>') + "</li>";
    if (p.phase === "behind" && p.neededPerDay) {
      var extraMin = Math.ceil((p.neededPerDay - s.hoursPerDay) * 60);
      html += "<li class=\"hint\">عشان تلحق ميعادك: " + (extraMin < 60
          ? "زوّد حوالي <strong>" + Math.max(extraMin, 1) + " دقيقة</strong> على مذاكرتك اليومية"
          : "محتاج حوالي <strong>" + fmtNum(p.neededPerDay) + " ساعة دراسة يوميًا</strong> بدل " + fmtNum(s.hoursPerDay)) +
        "، أو عدّل الخطة من <a href=\"#/settings\">الإعدادات</a>.</li>";
    }
    html += "</ul></section>";
    return html;
  }

  function stat(label, value, cls) {
    return '<div class="stat ' + (cls || "") + '"><span>' + esc(label) + "</span><strong>" + esc(value) + "</strong></div>";
  }

  function logCard() {
    var L = logStats();
    var max = 0;
    L.days.forEach(function (d) { if (d.m > max) max = d.m; });
    var dayTarget = state.settings.hoursPerDay * 60;
    var scale = Math.max(max, dayTarget) || 1;
    var bars = L.days.map(function (d) {
      var h = d.m ? Math.max(6, d.m / scale * 100) : 0;
      var dd = parseDate(d.d);
      return '<div class="col' + (d.d === todayStr() ? " is-today" : "") + '" title="' + esc(fmtDate(dd) + ": " + fmtMinutes(d.m)) + '">' +
        '<span class="fill' + (d.m >= dayTarget ? " ok" : "") + '" style="height:' + h.toFixed(0) + '%"></span>' +
        "<em>" + dd.getDate() + "</em></div>";
    }).join("");
    var targetLine = (dayTarget / scale * 100).toFixed(0);
    var weekPct = L.target ? L.week / L.target * 100 : 0;
    var book = ui.logBook != null ? ui.logBook : defaultLogBook();

    return '<section class="card log">' +
      '<div class="card-head"><h3>سجل الدراسة</h3>' +
        (L.streak ? '<span class="streak">🔥 ' + L.streak + " يوم ورا بعض</span>" : "") + "</div>" +
      '<div class="log-today"><div><span class="muted">النهارده</span><strong>' + fmtMinutes(L.today) + "</strong>" +
        '<span class="muted"> من ' + fmtMinutes(dayTarget) + "</span></div>" +
        bar(L.today / dayTarget * 100, "thin") + "</div>" +
      '<label class="field-inline">ذاكرت إيه؟<select id="log-book">' + bookOptions(book) + "</select></label>" +
      '<div class="quick">' +
        '<button class="btn chip" data-log="15">+15 د</button>' +
        '<button class="btn chip" data-log="30">+30 د</button>' +
        '<button class="btn chip" data-log="60">+1 ساعة</button>' +
        '<button class="btn chip" data-log="120">+2 ساعة</button>' +
        '<button class="btn chip ghost" data-log-undo>تراجع</button>' +
      "</div>" +
      '<div class="week"><span>آخر 7 أيام: <strong>' + fmtMinutes(L.week) + "</strong> من " + fmtMinutes(L.target) + "</span>" + bar(weekPct, "thin") + "</div>" +
      '<div class="spark" aria-label="آخر 14 يوم"><i class="target" style="bottom:' + targetLine + '%"></i>' + bars + "</div>" +
      '<p class="muted small">السجل بيقيس وقتك، ونسبة الإنجاز في كل كتاب بتقيس تقدمك. الوتيرة فوق بتتحسب من نسبة الإنجاز.</p>' +
      "</section>";
  }

  function overviewCard() {
    var t = totals();
    var pct = t.total ? t.done / t.total * 100 : 0;
    var html = '<section class="card overview"><div class="card-head"><h3>الإنجاز الكلي</h3><strong class="big">' + fmtNum(pct) + "%</strong></div>" +
      bar(pct) + '<div class="levels">';
    var eff = state.settings.hoursPerDay / state.settings.realism;
    PLAN.stages.forEach(function (l) {
      var lv = t.stages[l.id];
      var lp = lv.total ? lv.done / lv.total * 100 : 0;
      html += '<a class="lvl lv-' + l.id + '" href="#stage-' + l.id + '" data-jump="stage-' + l.id + '">' +
        '<div class="lvl-head"><span>' + esc(l.name) + "</span><span>" + fmtNum(lp) + "%</span></div>" +
        bar(lp, "lv") + '<small class="muted">' + lv.finished + " من " + lv.count + " كتاب · " + fmtNum(lv.total, 0) + " ساعة · حوالي " + fmtSpan(lv.total / eff) + "</small></a>";
    });
    return html + "</div></section>";
  }

  function currentCard() {
    var doing = BOOKS.concat(CBOOKS).filter(function (b) { return peekBook(b.key).status === "doing"; });
    if (!doing.length) return "";
    return '<section class="card current"><div class="card-head"><h3>شغال فيه دلوقتي</h3></div><div class="current-list">' +
      doing.map(function (b) {
        var st = peekBook(b.key);
        return '<a class="current-item" href="#/book/' + b.key + '"><span class="num">' + (b.course ? COURSES[b.home].icon : b.n) + "</span>" +
          '<span class="t">' + esc(b.title) + "</span>" + bar(st.pct, "thin") + '<span class="p">' + st.pct + "%</span></a>";
      }).join("") + "</div></section>";
  }

  function bookCard(b) {
    var st = peekBook(b.key);
    var sumList = b.albinaa ? [] : summariesFor(b);
    var sums = sumList.length;
    var sumsDone = sumList.filter(function (x) { return x.done; }).length;
    return '<a class="book ' + STATUS[st.status].cls + '" href="#/book/' + b.key + '">' +
      '<span class="num">' + b.n + "</span>" +
      '<div class="book-body">' +
        '<div class="book-title">' + esc(b.title) + (b.finish ? ' <span class="finish" title="خط النهاية للعلم ده">✅</span>' : "") +
          (b.albinaa ? ' <span class="alb-tag" title="من تطبيق منهجي في طلب العلم">🧭 البناء</span>' : "") + "</div>" +
        '<div class="book-meta">' + esc(b.science) + " · " + fmtHours(b.hours) +
          (b.lectures ? ' · <span class="sums">🎧 ' + st.lecDone + "/" + st.lecTotal + " محاضرة</span>"
            : sums ? ' · <span class="sums">📄 ' + sumsDone + "/" + sums + " ملخص</span>" : "") + "</div>" +
        (st.pct > 0 && st.pct < 100 ? bar(st.pct, "thin") : "") +
      "</div>" +
      '<div class="book-side">' + statusPill(st.status) + (st.pct > 0 && st.pct < 100 ? "<small>" + st.pct + "%</small>" : "") + "</div>" +
      "</a>";
  }

  function booksSection() {
    var q = ui.q.trim();
    var html = '<section class="books-section">' +
      '<div class="filters">' +
        '<input type="search" id="q" placeholder="دوّر على كتاب أو علم…" value="' + esc(ui.q) + '">' +
        '<div class="seg" role="group">' +
          segBtn("all", "الكل") + segBtn("doing", "جارٍ") + segBtn("todo", "لم يبدأ") + segBtn("done", "تم") +
        "</div></div>";
    var any = false;
    PLAN.stages.forEach(function (stg) {
      var inner = "";
      stg.levels.forEach(function (l, li) {
        var list = BOOKS.filter(function (b) {
          if (b.level !== l.id) return false;
          var st = peekBook(b.key).status;
          if (ui.filter !== "all" && st !== ui.filter) return false;
          if (q && (b.title + " " + b.science + " " + b.track).indexOf(q) === -1) return false;
          return true;
        });
        if (!list.length) return;
        inner += '<h4 class="sublevel-title lv-' + stg.id + '">المستوى ' + (li + 1) + " <small>" + esc(l.name) + "</small></h4>" +
          list.map(bookCard).join("");
      });
      if (!inner) return;
      any = true;
      html += '<div class="level-block" id="stage-' + stg.id + '"><h3 class="level-title lv-' + stg.id + '">' + esc(stg.name) +
        ' <small>' + esc(stg.desc) + "</small></h3>" + inner + "</div>";
    });
    if (!any) html += '<p class="empty">مفيش كتب بالفلتر ده.</p>';
    return html + "</section>";
  }

  function segBtn(id, label) {
    return '<button type="button" class="' + (ui.filter === id ? "active" : "") + '" data-filter="' + id + '">' + label + "</button>";
  }

  // كروت المعاهد في الرئيسية: الفصل الحالي والوتيرة باختصار
  function coursesStrip() {
    return '<div class="course-strip">' + Object.keys(COURSES).map(function (ck) {
      var c = COURSES[ck], p = coursePace(ck);
      var S = courseSems(ck)[Math.min(p.current, p.N - 1)];
      var all = p.actual / p.N * 100;
      var b = paceBadge(p);
      return '<a class="course-mini" href="#/' + ck + '">' +
        '<span class="cm-top"><strong>' + esc(c.icon + " " + c.title) + '</strong><span class="badge sm ' + b.cls + '">' + b.badge + "</span></span>" +
        '<span class="muted small">' + esc(c.inst) + "</span>" +
        '<span class="cm-sem">' + (p.phase === "finished" ? "خلصت المعهد 🎉" : "إنت في: " + esc(semLabel(S)) + " — " + fmtNum(p.stats[S.idx].pct, 0) + "%") + "</span>" +
        bar(all, "thin") + '<small class="muted">الإنجاز الكلي ' + fmtNum(all, 0) + "%</small></a>";
    }).join("") + "</div>";
  }

  function renderHome() {
    discover(false);
    loadAlbinaa(false);
    return paceCard() + coursesStrip() + '<div class="grid2">' + logCard() + overviewCard() + "</div>" + currentCard() + booksSection();
  }

  /* ---------------- صفحة المعهد (الفقه / اللغة) ---------------- */
  function paceBadge(p) {
    if (p.phase === "finished") return { cls: "pace-ahead", badge: "🎉 خلصت" };
    if (p.phase === "before") return { cls: "pace-before", badge: "⏳ لسه ما بدأش" };
    if (p.phase === "ahead") return { cls: "pace-ahead", badge: "🚀 سابق" };
    if (p.phase === "ontrack") return { cls: "pace-ontrack", badge: "✅ على الوتيرة" };
    return { cls: "pace-behind", badge: "⚠️ متأخر" };
  }

  function coursePaceCard(ck) {
    var c = COURSES[ck], p = coursePace(ck), sems = courseSems(ck), b = paceBadge(p);
    var cur = sems[Math.min(p.current, p.N - 1)];
    if (p.phase === "finished") {
      return '<section class="card pace pace-ahead"><div class="pace-top"><span class="badge">' + b.badge + "</span></div><h2>الحمد لله، خلصت خطة " + esc(c.inst) + "</h2></section>";
    }
    if (p.phase === "before") {
      return '<section class="card pace pace-before"><div class="pace-top"><span class="badge">' + b.badge + "</span></div>" +
        "<h2>المعهد يبدأ " + (p.daysToStart === 1 ? "بكرة" : "بعد " + fmtSpan(p.daysToStart)) + " — " + esc(fmtDate(p.start)) + "</h2>" +
        '<div class="stats3">' + stat("عدد الفصول", p.N + " فصل") + stat("مدة الفصل", fmtNum(p.settings.semMonths) + " شهور") + stat("الانتهاء المخطط", fmtDate(p.plannedEnd)) + "</div>" +
        '<p class="muted small">تاريخ البداية ومدة الفصل بيتعدّلوا من <a href="#/settings">الإعدادات</a>' + (p.settings.custom ? "" : " (دلوقتي على الافتراضي)") + ".</p></section>";
    }
    var exp = sems[p.expectedIdx];
    var head = p.phase === "ahead" ? "إنت سابق المعهد بحوالي " + fmtSpan(p.daysDiff) + " — ما شاء الله"
      : p.phase === "ontrack" ? "ماشي مع المعهد على الوتيرة 👌"
      : "إنت متأخر عن المعهد بحوالي " + fmtSpan(p.daysDiff);
    var html = '<section class="card pace ' + b.cls + '">' +
      '<div class="pace-top"><span class="badge">' + b.badge + '</span><span class="muted">اليوم ' + p.semDay + " من " + Math.round(p.semDays) + " في الفصل</span></div>" +
      "<h2>" + esc(head) + "</h2>" +
      '<div class="stats3">' +
        stat("إنت فعليًا في", semShort(cur) + " — " + fmtNum(p.stats[cur.idx].pct, 0) + "%") +
        stat("المفروض تكون في", semShort(exp)) +
        stat(p.diff >= 0 ? "الفرق (لصالحك)" : "الفرق (عليك)", fmtNum(Math.abs(p.diff), 1) + " فصل", p.diff >= 0 ? "pos" : "neg") +
      "</div>" +
      '<ul class="pace-lines">' +
        "<li>الفصل اللي شغال فيه: <a href=\"#sem-" + cur.idx + '" data-jump="sem-' + cur.idx + '">' + esc(semLabel(cur)) + "</a></li>" +
        "<li>الانتهاء المخطط: <strong>" + esc(fmtDate(p.plannedEnd)) + "</strong>" +
          (p.projectedEnd ? " — بمعدلك الحالي: <strong>" + esc(fmtDate(p.projectedEnd)) + "</strong>" : ' — <span class="muted">التوقع بمعدلك بيظهر بعد شهر من البداية</span>') + "</li>";
    if (p.phase === "behind") {
      var left = Math.max(0, Math.round((exp.idx + 1) * p.semDays) - p.elapsedDays);
      html += '<li class="hint">عشان تلحق: خلّص «' + esc(semLabel(cur)) + "»" + (cur.idx < exp.idx ? " والفصول اللي بعده لحد «" + esc(semLabel(exp)) + "»" : "") +
        (left ? " في الـ" + fmtSpan(left) + " الجايين" : "") + "، أو عدّل البداية من <a href=\"#/settings\">الإعدادات</a>.</li>";
    }
    return html + "</ul>" +
      '<p class="muted small">الوتيرة بتتحسب من مواد الحفظ والأساسي والتكميلي. الإثرائي اختياري ومش داخل فيها.</p></section>';
  }

  function courseItemHtml(ck, it) {
    var c = COURSES[ck], b = BOOK_BY_KEY[it.key], pl = it.place, st = peekBook(b.key);
    var pct = placePct(b.key, pl);
    var s = pct >= 100 ? "done" : pct > 0 ? "doing" : (st.status === "doing" ? "doing" : "todo");
    var others = b.places.filter(function (p) { return p.course !== ck; });
    var shared = others.length ? '<span class="shared" title="مادة مشتركة: نفس التقدم والملخصات">🔗 ' +
      esc(others.map(function (p) { return COURSES[p.course].title + " " + semShort(p); }).join("، ")) + "</span>" : "";
    var lec = st.lecTotal ? ' · 🎧 ' + st.lecDone + "/" + st.lecTotal : "";
    if (b.alsoAlbinaa) shared += '<span class="alb-also" title="موجودة كمان في البناء المنهجي — المعهد هو المقدَّم">🧭 كمان في البناء</span>';
    return '<li class="citem ' + STATUS[s].cls + '">' +
      '<span class="colb col-' + pl.col + '">' + esc(colName(c, pl.col, pl.year)) + "</span>" +
      '<a class="ci-body" href="#/book/' + esc(b.key) + '">' +
        '<span class="ci-title">' + esc(b.title) + (pl.part ? ' <small class="part">' + esc(pl.part) + "</small>" : "") + "</span>" +
        (b.by ? '<span class="ci-by">' + esc(b.by) + "</span>" : "") +
        (shared || lec ? '<span class="ci-meta">' + shared + (lec ? '<span>' + lec + "</span>" : "") + "</span>" : "") +
        (pct > 0 && pct < 100 ? bar(pct, "thin") : "") +
      "</a>" +
      '<button type="button" class="pill ' + STATUS[s].cls + '" data-cycle="' + esc(b.key) + '" title="اضغط لتغيير الحالة">' +
        (pct > 0 && pct < 100 ? fmtNum(pct, 0) + "%" : STATUS[s].label) + "</button></li>";
  }

  function renderCourse(ck) {
    var c = COURSES[ck];
    discover(false);
    ui.course = ck;
    var p = coursePace(ck), sems = courseSems(ck);
    var total = p.actual / p.N * 100;
    var html = '<section class="card book-head section-head course-head">' +
        '<div class="row"><span class="pill sec-pill">🏫 ' + esc(c.inst) + "</span>" +
          (c.url ? '<a class="muted small" href="' + esc(c.url) + '" target="_blank" rel="noopener">خطة المعهد ↗</a>' : "") + "</div>" +
        "<h1>" + esc(c.icon + " " + c.title) + "</h1>" +
        "<p>" + esc(c.desc) + "</p>" +
        (c.tip ? '<p class="note">💡 ' + esc(c.tip) + "</p>" : "") +
        '<div class="lec-progress"><strong>' + fmtNum(p.actual, 1) + '</strong><span>من ' + p.N + " فصل</span><em>" + fmtNum(total, 0) + "%</em></div>" + bar(total) +
      "</section>";
    html += coursePaceCard(ck);

    // السنين: السنة اللي فيها الفصل الحالي (أو المفروض) مفتوحة، والباقي مقفول (وبيفتكر اختيارك)
    var curYear = sems[Math.min(p.current, p.N - 1)].year, expYear = p.expectedIdx != null ? sems[p.expectedIdx].year : curYear;
    c.years.forEach(function (yr, yi) {
      var y = yi + 1, k = ck + y;
      var open = ui.openYears[k] != null ? ui.openYears[k] : (y === curYear || y === expYear);
      var ySems = sems.filter(function (S) { return S.year === y; });
      var yPct = ySems.reduce(function (a, S) { return a + p.stats[S.idx].pct; }, 0) / ySems.length;
      html += '<details class="card course-year" data-year="' + k + '"' + (open ? " open" : "") + ">" +
        '<summary><span class="cy-title">السنة ' + YEAR_NAMES[y] + "</span>" +
          '<span class="cy-meta">' + fmtNum(yPct, 0) + "%</span>" + bar(yPct, "thin") + "</summary>";
      ySems.forEach(function (S) {
        var ss = p.stats[S.idx];
        var tags = (S.idx === Math.min(p.current, p.N - 1) && p.phase !== "finished" ? '<span class="here">📍 إنت هنا</span>' : "") +
          (p.expectedIdx === S.idx && p.phase !== "before" && p.phase !== "finished" && p.expectedIdx !== p.current ? '<span class="here exp">⏱ المفروض هنا</span>' : "");
        html += '<div class="sem-block" id="sem-' + S.idx + '">' +
          '<div class="sem-head"><h3>الفصل ' + SEM_NAMES[S.sem] + "</h3>" + tags +
            '<span class="muted small">' + ss.done + " من " + ss.core + " مادة" + (ss.extra ? " · إثرائي " + ss.extraDone + "/" + ss.extra : "") + "</span>" +
            "<strong>" + fmtNum(ss.pct, 0) + "%</strong></div>" + bar(ss.pct, "thin") +
          S.rows.map(function (R) {
            return '<div class="crow"><div class="crow-subj">' + esc(R.subject) + "</div>" +
              '<ul class="citems">' + R.items.map(function (it) { return courseItemHtml(ck, it); }).join("") + "</ul></div>";
          }).join("") + "</div>";
      });
      html += "</details>";
    });
    html += '<p class="muted small center">الأعمدة: <span class="colb col-h">الحفظ</span> <span class="colb col-a">أساسي</span> <span class="colb col-t">تكميلي</span> <span class="colb col-x">إثرائي</span> — والمادة اللي عليها 🔗 موجودة في المعهدين بنفس التقدم والملخصات. اضغط على الحالة عشان تغيّرها بسرعة.</p>';
    return html;
  }

  /* ---------------- صفحة الكتاب ---------------- */
  // قايمة محاضرات (كتاب له lectures أو سلسلة في قسم): ✓ + العنوان + المدة + خريطة/اختبار
  function lecListHtml(sums) {
    return '<ol class="sum-list lec-list">' + sums.map(function (s) {
        var extra = (s.hl.marks ? '<span class="sh" title="تظليلات">🖍 ' + s.hl.marks + "</span>" : "") +
          (s.hl.notes ? '<span class="sh" title="تعليقات">💬 ' + s.hl.notes + "</span>" : "");
        var check = s.id ? '<button type="button" class="lec-check' + (s.done ? " on" : "") + '" data-lec-toggle="' + esc(s.id) + '" aria-pressed="' + (s.done ? "true" : "false") +
          '" title="' + (s.done ? "شيل علامة خلصت" : "علّم إنك خلصت المحاضرة") + '">' + (s.done ? "✓" : pad(s.n)) + "</button>" : "";
        var body = '<span class="st">' + esc(s.title) +
          (s.fileTitle && s.fileTitle !== s.title ? '<small class="sf">الملخص: ' + esc(s.fileTitle) + "</small>" : "") +
          (extra ? '<span class="sx">' + extra + "</span>" : "") + "</span>" +
          '<span class="se">' + (s.pending ? "لسه" : "ملخص") + (s.dur ? " · " + esc(s.dur) : "") + "</span>";
        var T = s.id && window.MOAD_TESTS && window.MOAD_TESTS[s.id], tr = T && state.tests[s.id];
        var testBtn = T ? '<button type="button" class="lec-test' + (tr ? (tr.best === tr.n ? " full" : " tried") : "") + '" data-test="' + esc(s.id) + '" title="اختبار ' + T.questions.length + ' سؤال">' +
          '<b>📝 اختبار</b><small>' + (tr ? "أفضل " + tr.best + "/" + tr.n : T.questions.length + " سؤال") + "</small></button>" : "";
        var MP = s.id && window.MOAD_MAPS && window.MOAD_MAPS[s.id];
        var mapBtn = MP ? '<a class="lec-test lec-map" href="mindmap.html?id=' + encodeURIComponent(s.id) + '" title="الخريطة الذهنية بملء الشاشة"><b>🧠 خريطة</b><small>ذهنية</small></a>' : "";
        var tools = (mapBtn || testBtn) ? '<span class="lec-tools">' + mapBtn + testBtn + "</span>" : "";
        return '<li class="' + (s.done ? "is-done" : "") + (s.pending ? " is-pending" : "") + (tools ? " has-test" : "") + '">' + check +
          (s.pending ? '<span class="lec-body">' + body + "</span>"
                     : '<a class="lec-body" href="' + esc(summaryHref(s)) + '" target="_blank" rel="noopener">' + body + "</a>") +
          tools + "</li>";
      }).join("") + "</ol>";
  }

  function renderBook(key) {
    var b = BOOK_BY_KEY[key];
    if (!b) return '<p class="empty">الكتاب ده مش موجود. <a href="#/">ارجع للرئيسية</a></p>';
    discover(false);
    var st = peekBook(key);
    var minutes = bookMinutes(key);
    var days = b.hours != null ? Math.ceil(b.hours * state.settings.realism / state.settings.hoursPerDay) : null;
    var sums = b.albinaa ? [] : summariesFor(b);
    if (b.albinaa) loadAlbinaa(false);
    var html, prev, next, pagerLabel = function (x) { return x.n + ". " + esc(x.title); };

    if (b.course) {
      // مادة معهد: الرجوع والتنقل جوه المعهد اللي جاي منه، ومكانها في المعهدين
      var ck = ctxCourse(b), C = COURSES[ck];
      var order = [], seenK = {};
      C.items.forEach(function (it) { if (!seenK[it.key]) { seenK[it.key] = 1; order.push(BOOK_BY_KEY[it.key]); } });
      var oi = order.indexOf(b);
      prev = order[oi - 1]; next = order[oi + 1];
      pagerLabel = function (x) { return esc(x.title); };
      var placesHtml = b.places.map(function (p) {
        var c = COURSES[p.course];
        return '<span class="pill cpl-' + p.course + '">' + esc(c.icon + " " + c.title + " · " + semShort(p) + " · " + p.subject + " · " + colName(c, p.col, p.year) + (p.part ? " · " + p.part : "")) + "</span>";
      }).join("");
      html = '<a class="back" href="#/' + ck + '">→ رجوع لـ«' + esc(C.title) + "»</a>" +
        '<section class="card book-head">' +
          '<div class="row">' + placesHtml + (b.places.some(function (p) { return p.course !== b.places[0].course; }) ? '<span class="pill shared-pill">🔗 مادة مشتركة</span>' : "") + "</div>" +
          "<h1>" + esc(b.title) + "</h1>" +
          '<div class="meta-grid">' +
            meta("العلم", b.science) +
            meta("الطبعة / المؤلف", b.by || "—") +
            meta("المعهد", b.places.map(function (p) { return COURSES[p.course].inst; }).filter(function (v, i, a) { return a.indexOf(v) === i; }).join(" + ")) +
            meta("مكانها", b.places.map(function (p) { return COURSES[p.course].title + " " + semShort(p); }).join("، ")) +
          "</div>" +
          (b.places.some(function (p) { return p.course !== b.places[0].course; }) ? '<p class="note">🔗 المادة دي في المعهدين: التقدم والملخصات واحدة، وأي تغيير هنا بيظهر في التبويبين.</p>' : "") +
          (b.note ? '<p class="note">💡 ' + esc(b.note) + "</p>" : "") +
          (b.alsoAlbinaa ? '<p class="note">🧭 موجودة كمان في البناء المنهجي (' + esc(b.alsoAlbinaa) + ")، بس " + esc(COURSES[b.home].inst) + " هو المقدَّم في العلم ده، فتقدمها هنا.</p>" : "") +
        "</section>";
    } else {
    var idx = BOOKS.indexOf(b);
    prev = BOOKS[idx - 1]; next = BOOKS[idx + 1];
    html = '<a class="back" href="#/">→ رجوع للخطة</a>' +
      '<section class="card book-head">' +
        '<div class="row">' + levelPill(b.level) + '<span class="muted">كتاب ' + b.n + " من " + BOOKS.length + "</span>" +
          (b.finish ? '<span class="pill finish-pill">✅ خط النهاية لعلم ' + esc(b.science) + "</span>" : "") + "</div>" +
        "<h1>" + esc(b.title) + "</h1>" +
        '<div class="meta-grid">' +
          meta("العلم", b.science) + meta("المسار", b.track) +
          meta("الساعات التقديرية", fmtHours(b.hours)) +
          meta("المدة بمعدلك", days != null ? "حوالي " + days + " يوم" : "مرجع مستمر") +
        "</div>" +
        (b.note ? '<p class="note">💡 ' + esc(b.note) + "</p>" : "") +
        (b.alt ? '<p class="alt"><span>البديل / المرحلة الأعلى:</span> ' + esc(b.alt) + "</p>" : "") +
      "</section>";
    }

    // التقدم
    if (b.lectures) {
      var lpct = st.lecTotal ? st.lecDone / st.lecTotal * 100 : 0;
      html += '<section class="card progress-card"><div class="card-head"><h3>تقدمك في الكتاب</h3>' + statusPill(st.status) + "</div>" +
        '<div class="lec-progress"><strong>' + st.lecDone + '</strong><span>من ' + st.lecTotal + " محاضرة</span><em>" + fmtNum(lpct, 0) + "%</em></div>" +
        bar(lpct) +
        '<p class="muted small">' + (b.albinaa ? "النسبة بتتحسب لوحدها من المحاضرات اللي علّمتها «خلصت» في تطبيق «منهجي في طلب العلم» — أو من زرار ✓ تحت، وبيتزامن مع التطبيقين."
          : "النسبة بتتحسب لوحدها من المحاضرات اللي علّمت عليها «خلصت» — من صفحة الملخص، أو من زرار ✓ جنب المحاضرة في القايمة تحت.") + "</p>" +
        "</section>";
    } else
    html += '<section class="card progress-card"><div class="card-head"><h3>تقدمك في الكتاب</h3>' + statusPill(st.status) + "</div>" +
      '<div class="seg big" role="group">' +
        ["todo", "doing", "done"].map(function (s) {
          return '<button type="button" data-status="' + s + '" class="' + (st.status === s ? "active" : "") + '">' + STATUS[s].label + "</button>";
        }).join("") + "</div>" +
      '<div class="pct-row"><input type="range" id="pct" min="0" max="100" step="5" value="' + st.pct + '" aria-label="نسبة الإنجاز">' +
        '<output id="pct-out">' + st.pct + "%</output></div>" +
      '<div class="dates"><span>البداية: <strong>' + esc(fmtDate(st.start)) + "</strong></span><span>الانتهاء: <strong>" + esc(fmtDate(st.end)) + "</strong></span></div>" +
      "</section>";

    // الوقت
    var est = b.hours != null ? b.hours * st.pct / 100 * state.settings.realism : null;
    html += '<section class="card"><div class="card-head"><h3>وقتك على الكتاب</h3><strong>' + fmtMinutes(minutes) + "</strong></div>" +
      '<div class="quick">' +
        '<button class="btn chip" data-log="15" data-book="' + key + '">+15 د</button>' +
        '<button class="btn chip" data-log="30" data-book="' + key + '">+30 د</button>' +
        '<button class="btn chip" data-log="60" data-book="' + key + '">+1 ساعة</button>' +
        '<button class="btn chip" data-log="120" data-book="' + key + '">+2 ساعة</button>' +
        '<button class="btn chip ghost" data-log-undo data-book="' + key + '">تراجع</button>' +
      "</div>" +
      (est && minutes ? '<p class="muted small">' + timeVerdict(minutes / 60, est) + "</p>" : "") +
      "</section>";

    // الملخصات — أو محاضرات البناء المنهجي
    if (b.albinaa) {
      html += albinaaSection(b);
    } else {
    var doneSums = sums.filter(function (x) { return x.done; }).length;
    html += '<section class="card summaries"><div class="card-head"><h3>' + (b.lectures ? "المحاضرات" : "الملخصات") +
      (sums.length ? ' <small class="muted">خلصت ' + doneSums + " من " + sums.length + "</small>" : "") + "</h3>" +
      '<button class="btn chip ghost" data-refresh>' + (tree.loading ? "بيحدّث…" : "↻ تحديث") + "</button></div>";
    if (b.lectures) {
      html += lecListHtml(sums);
    } else if (sums.length) {
      html += '<ol class="sum-list">' + sums.map(function (s) {
        var extra = (s.hl.marks ? '<span class="sh" title="تظليلات">🖍 ' + s.hl.marks + "</span>" : "") +
          (s.hl.notes ? '<span class="sh" title="تعليقات">💬 ' + s.hl.notes + "</span>" : "");
        return '<li><a class="' + (s.done ? "is-done" : "") + '" href="' + esc(summaryHref(s)) + '" target="_blank" rel="noopener">' +
          '<span class="sn">' + (s.done ? "✓" : (s.n != null ? pad(s.n) : "•")) + "</span>" +
          '<span class="st">' + esc(s.title) + (extra ? '<span class="sx">' + extra + "</span>" : "") + "</span>" +
          '<span class="se">' + esc(s.ext.toUpperCase()) + "</span></a></li>";
      }).join("") + "</ol>";
    } else {
      html += '<div class="empty-sum"><p>لسه مفيش ملخصات للكتاب ده.</p>' +
        "<p class=\"muted small\">الملخص بيتعمل بآلية عمل المحاضرات (ملف HTML لكل درس)، ويترفع في فولدر الكتاب باسم رقم الدرس، زي <code>01.html</code> أو <code>01-باب-الكلام.html</code>، وهيظهر هنا لوحده.</p></div>";
    }
    if (tree.error && tree.error !== "local") {
      html += '<p class="muted small">⚠️ ماقدرتش أقرا الفولدر من GitHub دلوقتي (' + (tree.error === "rate" ? "تخطيت حد الطلبات، جرب بعد شوية" : "مشكلة اتصال") + ").</p>";
    }
    html += '<div class="row gap">' +
      '<a class="btn" href="' + esc(uploadHref(b)) + '" target="_blank" rel="noopener">⬆️ ارفع ملخص</a>' +
      '<a class="btn ghost" href="' + esc(folderHref(b)) + '" target="_blank" rel="noopener">افتح الفولدر</a>' +
      '<code class="path">' + esc(b.folder) + "/</code></div></section>";
    }

    // ملاحظاتي
    html += '<section class="card"><div class="card-head"><h3>ملاحظاتي</h3><span class="muted small" id="notes-saved"></span></div>' +
      '<textarea id="notes" rows="5" placeholder="الشرح اللي بتسمعه، الشيخ، صفحات وقفت عندها، أسئلة…">' + esc(st.notes) + "</textarea></section>";

    // التنقل
    html += '<nav class="pager">' +
      (prev ? '<a href="#/book/' + prev.key + '">→ ' + pagerLabel(prev) + "</a>" : "<span></span>") +
      (next ? '<a href="#/book/' + next.key + '">' + pagerLabel(next) + " ←</a>" : "<span></span>") +
      "</nav>";
    return html;
  }

  function albinaaSection(b) {
    var A = PLAN.albinaa;
    var all = b.lectures || [];
    var done = all.filter(function (l) { return localStorage.getItem("ilm_" + l.id) === "1"; }).length;
    var html = '<section class="card summaries alb-sec"><div class="card-head"><h3>🧭 من ' + esc(A.name) +
      (all.length ? ' <small class="muted">خلصت ' + done + " من " + all.length + "</small>" : "") + "</h3>" +
      '<button class="btn chip ghost" data-alb-refresh>' + (ALB.loading ? "بيحدّث…" : "↻ تحديث") + "</button></div>";
    (b.albGroups || []).forEach(function (g) {
      html += '<div class="alb-group"><div class="alb-head"><strong>' + esc(g.name) + "</strong>" +
        '<span class="muted small">' + esc(g.stage) + (g.sheikh && !/غير محدد/.test(g.sheikh) ? " · " + esc(g.sheikh) : "") + "</span>" +
        (g.href ? '<a class="small" href="' + esc(g.href) + '" target="_blank" rel="noopener">افتح المادة ↗</a>' : "") + "</div>";
      if (g.missing) html += '<p class="muted small">المادة دي لسه مش ظاهرة في بيانات البناء المنهجي.</p>';
      else if (!g.items.length) html += '<p class="muted small">بيحمّل محاضرات البناء المنهجي…</p>';
      else html += '<ol class="sum-list lec-list">' + g.items.map(function (l) {
        var d = localStorage.getItem("ilm_" + l.id) === "1";
        return '<li class="' + (d ? "is-done" : "") + '"><button type="button" class="lec-check' + (d ? " on" : "") + '" data-lec-toggle="' + esc(l.id) +
          '" aria-pressed="' + d + '" title="' + (d ? "شيل علامة خلصت" : "علّم إنك خلصت المحاضرة") + '">' + (d ? "✓" : pad(l.n)) + "</button>" +
          (l.href ? '<a class="lec-body" href="' + esc(l.href) + '" target="_blank" rel="noopener"><span class="st">' + esc(l.title) + '</span><span class="se">البناء ↗</span></a>'
                  : '<span class="lec-body"><span class="st">' + esc(l.title) + "</span></span>") + "</li>";
      }).join("") + "</ol>";
      html += "</div>";
    });
    if (b.albinaaLater && b.albinaaLater.length) {
      html += '<div class="alb-later"><strong>⏳ هيتضاف لما صفحاته تنزل في البناء المنهجي:</strong><ul>' +
        b.albinaaLater.map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + "</ul>" +
        (all.length ? "" : '<p class="muted small">لحد ما ده يحصل، غيّر حالة الكتاب ونسبته بإيدك من فوق.</p>') + "</div>";
    }
    if (!ALB.stages && ALB.error) html += '<p class="muted small">⚠️ ماقدرتش أقرا بيانات البناء المنهجي دلوقتي (مشكلة اتصال) — جرّب ↻ تحديث.</p>';
    html += '<div class="row gap"><a class="btn" href="' + esc(A.url) + '" target="_blank" rel="noopener">🧭 افتح «' + esc(A.app) + '»</a></div></section>';
    return html;
  }

  function meta(label, value) {
    return '<div><span>' + esc(label) + "</span><strong>" + esc(value) + "</strong></div>";
  }

  function timeVerdict(spentH, estH) {
    var r = spentH / estH;
    if (r > 1.3) return "الكتاب واخد منك وقت أكتر من التقدير بحوالي " + Math.round((r - 1) * 100) + "% — طبيعي في الكتب الصعبة، بس راجع طريقة المذاكرة لو الفرق كبير.";
    if (r < 0.7) return "بتنجز الكتاب أسرع من التقدير — تأكد إن الفهم والمراجعة مش على حساب السرعة.";
    return "وقتك على الكتاب قريب من التقدير. 👌";
  }

  /* ---------------- الأقسام المستقلة: تفسير، تزكية، سيرة، مختصرات ---------------- */
  /* شجرة الأقسام: قسم ← (علوم groups) ← سلاسل series ← محاضرات، + دروس متفرقة في كل فولدر */
  function nodeLessons(node) {
    var all = summariesFor(node);
    (node.series || []).forEach(function (sr) { all = all.concat(summariesFor(sr)); });
    (node.groups || []).forEach(function (g) { all = all.concat(nodeLessons(g)); });
    return all;
  }
  function progressLine(all, unit) {
    var d = all.filter(function (x) { return x.done; }).length;
    var p = all.length ? d / all.length * 100 : 0;
    return '<div class="lec-progress"><strong>' + d + '</strong><span>من ' + all.length + " " + unit + "</span><em>" + fmtNum(p, 0) + "%</em></div>" + bar(p);
  }
  function treeErrorNote() {
    return (tree.error && tree.error !== "local")
      ? '<p class="muted small">⚠️ ماقدرتش أقرا الفولدر من GitHub دلوقتي (' + (tree.error === "rate" ? "تخطيت حد الطلبات، جرب بعد شوية" : "مشكلة اتصال") + ").</p>" : "";
  }
  function folderButtons(node, label) {
    return '<div class="row gap">' +
      '<a class="btn" href="' + esc(uploadHref(node)) + '" target="_blank" rel="noopener">⬆️ ' + label + "</a>" +
      '<a class="btn ghost" href="' + esc(folderHref(node)) + '" target="_blank" rel="noopener">افتح الفولدر</a>' +
      '<code class="path">' + esc(node.folder) + "/</code></div>";
  }

  function seriesCards(base, series) {
    return '<div class="series-list">' + series.map(function (sr) {
      var ss = summariesFor(sr);
      var d = ss.filter(function (x) { return x.done; }).length;
      var p = ss.length ? d / ss.length * 100 : 0;
      var mins = seriesMinutes(sr);
      return '<a class="series-card" href="' + base + "/" + encodeURIComponent(sr.key) + '">' +
        '<span class="sr-top"><strong>' + esc(sr.title) + "</strong><em>" + fmtNum(p, 0) + "%</em></span>" +
        (sr.by ? '<span class="sr-by">' + esc(sr.by) + "</span>" : "") +
        '<span class="sr-meta">🎧 ' + d + " من " + ss.length + " محاضرة" + (mins ? " · حوالي " + fmtNum(mins / 60, 0) + " ساعة" : "") + "</span>" +
        bar(p) + "</a>";
    }).join("") + "</div>";
  }

  function groupCards(base, groups) {
    return '<div class="group-grid">' + groups.map(function (g) {
      var all = nodeLessons(g);
      var d = all.filter(function (x) { return x.done; }).length;
      var p = all.length ? d / all.length * 100 : 0;
      var ns = (g.series || []).length;
      var meta = ns ? ns + (ns === 1 ? " سلسلة" : ns === 2 ? " سلسلتين" : " سلاسل") + " · " + d + " من " + all.length + " درس"
                    : (all.length ? d + " من " + all.length + " درس" : "لسه مفيش دروس");
      return '<a class="series-card group-card" href="' + base + "/" + encodeURIComponent(g.key) + '">' +
        '<span class="sr-top"><strong>' + esc(g.icon + " " + g.title) + "</strong>" + (all.length ? "<em>" + fmtNum(p, 0) + "%</em>" : "") + "</span>" +
        '<span class="sr-meta">' + esc(g.desc) + "</span>" +
        '<span class="sr-by">' + esc(meta) + "</span>" +
        (all.length ? bar(p) : "") + "</a>";
    }).join("") + "</div>";
  }

  function looseLessons(node, title, emptyMsg) {
    var sums = summariesFor(node);
    var done = sums.filter(function (x) { return x.done; }).length;
    var html = '<section class="card summaries"><div class="card-head"><h3>' + title +
      (sums.length ? ' <small class="muted">خلصت ' + done + " من " + sums.length + "</small>" : "") + "</h3>" +
      '<button class="btn chip ghost" data-refresh>' + (tree.loading ? "بيحدّث…" : "↻ تحديث") + "</button></div>";
    if (sums.length) {
      html += '<ol class="sum-list lec-list">' + sums.map(function (s) {
        var extra = (s.hl.marks ? '<span class="sh" title="تظليلات">🖍 ' + s.hl.marks + "</span>" : "") +
          (s.hl.notes ? '<span class="sh" title="تعليقات">💬 ' + s.hl.notes + "</span>" : "");
        var check = s.id ? '<button type="button" class="lec-check' + (s.done ? " on" : "") + '" data-lec-toggle="' + esc(s.id) + '" aria-pressed="' + (s.done ? "true" : "false") +
          '" title="' + (s.done ? "شيل علامة خلصت" : "علّم إنك خلصت الدرس") + '">' + (s.done ? "✓" : pad(s.n)) + "</button>"
          : '<span class="lec-check" aria-hidden="true">•</span>';
        var body = '<span class="st">' + esc(s.title) + (extra ? '<span class="sx">' + extra + "</span>" : "") + "</span>" +
          '<span class="se">' + esc(s.ext.toUpperCase()) + "</span>";
        return '<li class="' + (s.done ? "is-done" : "") + '">' + check +
          '<a class="lec-body" href="' + esc(summaryHref(s)) + '" target="_blank" rel="noopener">' + body + "</a></li>";
      }).join("") + "</ol>";
    } else {
      html += '<div class="empty-sum"><p>' + emptyMsg + "</p>" +
        '<p class="muted small">' + (node.howto ||
        ("الملخص بيتعمل بآلية عمل المحاضرات (ملف HTML لكل درس)، ويترفع في فولدر <code>" + esc(node.folder) + "/</code> باسم رقم الدرس، زي <code>01.html</code> أو <code>01-الإخلاص.html</code>، وهيظهر هنا لوحده. معرّف الصفحة: <code>moad_" + esc(node.key) + "_01</code>." +
        (node.section && node.group == null && node !== PLAN.sections[node.section] ? " ولو عندك سلسلة محاضرات كاملة (زي سلسلة السيرة)، ابعتلي قايمتها وتتضاف هنا كسلسلة." : ""))) + "</p></div>";
    }
    return html + treeErrorNote() + folderButtons(node, "ارفع درس") + "</section>";
  }

  // كتب المنهج داخل علم أو قسم (ورد جانبي): الضغط على الحالة بيلفّ لم يبدأ ← جارٍ ← تم
  function sideBooksCard(list) {
    if (!list || !list.length) return "";
    var d = list.filter(function (x) { return state.side[x.key] === "done"; }).length;
    return '<section class="card side-books"><div class="card-head"><h3>كتب المنهج <small class="muted">خلصت ' + d + " من " + list.length + "</small></h3></div>" +
      '<ol class="side-list">' + list.map(function (x, i) {
        var st = state.side[x.key] || "todo";
        return '<li class="' + STATUS[st].cls + '"><span class="num">' + (i + 1) + "</span>" +
          '<span class="t">' + esc(x.title) + (x.alt ? '<small class="muted">أو ' + esc(x.alt) + "</small>" : "") + "</span>" +
          '<button type="button" class="pill ' + STATUS[st].cls + '" data-side="' + esc(x.key) + '" title="اضغط لتغيير الحالة">' + STATUS[st].label + "</button></li>";
      }).join("") + "</ol>" +
      '<p class="muted small">ورد جانبي بالترتيب ده، ومش داخل في حساب الوتيرة.</p></section>';
  }

  function renderSection(key) {
    var sec = (PLAN.sections || {})[key];
    if (!sec) return '<p class="empty">القسم ده مش موجود. <a href="#/">ارجع للرئيسية</a></p>';
    discover(false);
    var all = nodeLessons(sec);
    var base = "#/" + key;
    var html = '<section class="card book-head section-head">' +
        '<div class="row"><span class="pill sec-pill">' + sec.icon + " قسم مستقل</span>" +
          '<span class="muted small">مش داخل في حساب وتيرة الخطة</span></div>' +
        "<h1>" + esc(sec.icon + " " + sec.title) + "</h1>" +
        "<p>" + esc(sec.desc) + "</p>" +
        (sec.tip ? '<p class="note">💡 ' + esc(sec.tip) + "</p>" : "") +
        (all.length ? progressLine(all, "درس") : "") +
      "</section>";
    var groups = sec.groups || [], series = sec.series || [];
    html += sideBooksCard(sec.books);
    if (groups.length) html += '<section class="card"><div class="card-head"><h3>العلوم <small class="muted">' + groups.length + " علوم</small></h3></div>" + groupCards(base, groups) + "</section>";
    if (series.length) html += '<section class="card"><div class="card-head"><h3>السلاسل <small class="muted">اختار الشرح اللي ماشي عليه</small></h3></div>' + seriesCards(base, series) + "</section>";
    if (summariesFor(sec).length || (!groups.length && !series.length))
      html += looseLessons(sec, (groups.length || series.length) ? "دروس متفرقة" : "الدروس", "لسه مفيش دروس في قسم «" + esc(sec.title) + "».");
    return html;
  }

  function renderGroup(secKey, gKey) {
    var sec = PLAN.sections[secKey];
    var g = (sec.groups || []).filter(function (x) { return x.key === gKey; })[0];
    discover(false);
    var all = nodeLessons(g);
    var base = "#/" + secKey + "/" + encodeURIComponent(g.key);
    var series = g.series || [];
    var html = '<a class="back" href="#/' + esc(secKey) + '">→ رجوع لقسم «' + esc(sec.title) + "»</a>" +
      '<section class="card book-head section-head">' +
        '<div class="row"><span class="pill sec-pill">' + sec.icon + " " + esc(sec.title) + "</span>" +
          '<span class="muted small">علم ' + g.n + " من " + sec.groups.length + "</span></div>" +
        "<h1>" + esc(g.icon + " " + g.title) + "</h1>" +
        "<p>" + esc(g.desc) + "</p>" +
        (all.length ? progressLine(all, "درس") : "") +
      "</section>";
    html += sideBooksCard(g.books);
    if (series.length) html += '<section class="card"><div class="card-head"><h3>السلاسل <small class="muted">اختار الشرح اللي ماشي عليه</small></h3></div>' + seriesCards(base, series) + "</section>";
    if (summariesFor(g).length || !series.length)
      html += looseLessons(g, series.length ? "دروس متفرقة" : "الدروس", "لسه مفيش دروس في «" + esc(g.title) + "».");
    // تنقل بين العلوم
    var i = sec.groups.indexOf(g), prev = sec.groups[i - 1], next = sec.groups[i + 1];
    html += '<nav class="pager">' +
      (prev ? '<a href="#/' + secKey + "/" + prev.key + '">→ ' + esc(prev.icon + " " + prev.title) + "</a>" : "<span></span>") +
      (next ? '<a href="#/' + secKey + "/" + next.key + '">' + esc(next.icon + " " + next.title) + " ←</a>" : "<span></span>") +
      "</nav>";
    return html;
  }

  // مسار جوه قسم: #/sec/x  (x علم أو سلسلة) أو #/sec/group/series
  function renderSub(secKey, parts) {
    var sec = (PLAN.sections || {})[secKey];
    var notFound = '<p class="empty">الصفحة دي مش موجودة. <a href="#/' + esc(secKey) + '">ارجع للقسم</a></p>';
    if (!sec) return notFound;
    var g = (sec.groups || []).filter(function (x) { return x.key === parts[0]; })[0];
    if (g && parts.length === 1) return renderGroup(secKey, g.key);
    var pool = g ? (g.series || []) : (sec.series || []);
    var sr = pool.filter(function (x) { return x.key === parts[g ? 1 : 0]; })[0];
    if (!sr || parts.length > (g ? 2 : 1)) return notFound;
    return renderSeries(sec, sr, g);
  }

  function durMinutes(d) {
    var p = String(d || "").split(":").map(Number);
    if (!d || p.some(isNaN)) return 0;
    return p.length === 3 ? p[0] * 60 + p[1] + p[2] / 60 : p[0] + p[1] / 60;
  }
  function seriesMinutes(sr) {
    return (sr.lectures || []).reduce(function (a, l) { return a + durMinutes(l.dur); }, 0);
  }

  function renderSeries(sec, sr, g) {
    var secKey = sec.key;
    discover(false);
    var sums = summariesFor(sr);
    var done = sums.filter(function (x) { return x.done; }).length;
    var pct = sums.length ? done / sums.length * 100 : 0;
    var mins = seriesMinutes(sr);
    var left = sums.reduce(function (a, x) { return a + (x.done ? 0 : durMinutes(x.dur)); }, 0);
    var next = sums.filter(function (x) { return !x.done; })[0];

    var html = (g ? '<a class="back" href="#/' + esc(secKey) + "/" + esc(g.key) + '">→ رجوع لـ«' + esc(g.title) + "»</a>"
                  : '<a class="back" href="#/' + esc(secKey) + '">→ رجوع لقسم «' + esc(sec.title) + "»</a>") +
      '<section class="card book-head section-head">' +
        '<div class="row"><span class="pill sec-pill">' + (g ? esc(g.icon + " " + g.title) : sec.icon + " " + esc(sec.title)) + "</span>" +
          '<span class="muted small">' + esc(sr.channel || "") + "</span></div>" +
        "<h1>" + esc(sr.title) + " — " + esc(sr.by) + "</h1>" +
        '<div class="meta-grid">' +
          meta("عدد المحاضرات", sums.length + " محاضرة") +
          meta("المدة الكلية", mins ? "حوالي " + fmtNum(mins / 60, 0) + " ساعة" : "—") +
          meta("فاضل", left ? "حوالي " + fmtNum(left / 60, 1) + " ساعة" : (done ? "خلصت 🎉" : "—")) +
          meta("المحاضرة الجاية", next ? pad(next.n) + ". " + next.title : "خلصت السلسلة") +
        "</div>" +
        (sr.note ? '<p class="note">💡 ' + esc(sr.note) + "</p>" : "") +
        '<div class="lec-progress"><strong>' + done + '</strong><span>من ' + sums.length + " محاضرة</span><em>" + fmtNum(pct, 0) + "%</em></div>" + bar(pct) +
        '<p class="muted small">علّم ✓ جنب المحاضرة لما تخلصها — أو من صفحة الملخص لو رفعته.</p>' +
      "</section>";

    html += '<section class="card summaries"><div class="card-head"><h3>المحاضرات <small class="muted">خلصت ' + done + " من " + sums.length + "</small></h3>" +
      '<button class="btn chip ghost" data-refresh>' + (tree.loading ? "بيحدّث…" : "↻ تحديث") + "</button></div>" +
      lecListHtml(sums);
    if (tree.error && tree.error !== "local") {
      html += '<p class="muted small">⚠️ ماقدرتش أقرا الفولدر من GitHub دلوقتي (' + (tree.error === "rate" ? "تخطيت حد الطلبات، جرب بعد شوية" : "مشكلة اتصال") + ").</p>";
    }
    html += '<div class="row gap">' +
      '<a class="btn" href="' + esc(uploadHref(sr)) + '" target="_blank" rel="noopener">⬆️ ارفع ملخص</a>' +
      '<a class="btn ghost" href="' + esc(folderHref(sr)) + '" target="_blank" rel="noopener">افتح الفولدر</a>' +
      '<code class="path">' + esc(sr.folder) + "/</code></div></section>";
    return html;
  }

  /* ---------------- الإعدادات ---------------- */
  function renderSettings() {
    var s = state.settings;
    var p = computePace();
    var user = window.ManhajCloud && window.ManhajCloud.user;
    return '<a class="back" href="#/">→ رجوع للخطة</a>' +
      '<section class="card"><h2>إعدادات الخطة</h2>' +
      '<form id="settings-form" class="form">' +
        '<label>تاريخ بداية الخطة<input type="date" name="startDate" value="' + esc(s.startDate) + '" required></label>' +
        '<label>ساعات الدراسة يوميًا<input type="number" name="hoursPerDay" min="0.25" max="16" step="0.25" value="' + s.hoursPerDay + '" required></label>' +
        '<label>معامل الواقعية<input type="number" name="realism" min="1" max="3" step="0.05" value="' + s.realism + '" required>' +
          '<small class="muted">كل ساعة دراسة بتنجز 1 ÷ المعامل من ساعات الكتاب، لأن فيه مراجعة وتوقفات. 1.3 يعني أسبوع إجازة كل حوالي 4 أسابيع.</small></label>' +
        '<button class="btn primary" type="submit">حفظ</button>' +
      "</form>" +
      '<p class="muted">بالإعدادات دي: الخطة العامة ' + fmtNum(p.total, 0) + " ساعة، وتخلص في <strong>" + esc(fmtDate(p.plannedEnd)) + "</strong> (" + fmtSpan(p.plannedDays) + ").</p>" +
      "</section>" +
      '<section class="card"><h2>المعاهد (الفقه واللغة)</h2>' +
      '<form id="courses-form" class="form">' +
        Object.keys(COURSES).map(function (ck) {
          var c = COURSES[ck], cs = courseSettings(ck), cp = coursePace(ck);
          return '<fieldset class="cset"><legend>' + esc(c.icon + " " + c.title + " — " + c.inst) + "</legend>" +
            '<label>تاريخ بداية المعهد<input type="date" name="' + ck + '_startDate" value="' + esc(cs.startDate) + '" required></label>' +
            '<label>مدة الفصل الدراسي (بالشهور)<input type="number" name="' + ck + '_semMonths" min="1" max="12" step="0.5" value="' + cs.semMonths + '" required></label>' +
            '<small class="muted">' + cp.N + " فصل — الانتهاء المخطط: " + esc(fmtDate(cp.plannedEnd)) + (cs.custom ? "" : " (القيم الافتراضية — عدّلها على ميعادك الحقيقي)") + "</small></fieldset>";
        }).join("") +
        '<button class="btn primary" type="submit">حفظ</button>' +
      "</form>" +
      '<p class="muted small">6 شهور للفصل يعني فصلين في السنة بالظبط زي خطة المعهد. لو بتذاكر أسرع أو أبطأ، غيّر المدة والوتيرة هتتحسب عليها.</p>' +
      "</section>" +
      '<section class="card"><h2>المزامنة</h2>' +
        (user ? "<p>داخل باسم <strong>" + esc(user.email) + "</strong> — تقدمك وإنجاز الملخصات والهايلايت بيتزامنوا تلقائيًا.</p>"
              : "<p>المزامنة لسه ما اشتغلتش (مستني الدخول أو الإنترنت). التقدم محفوظ على الجهاز لحد ما تشتغل.</p>") +
        '<p class="muted small">نفس حساب ونظام مزامنة «البناء المنهجي». الخروج من شريحة الحساب تحت الشاشة.</p>' +
      "</section>" +
      '<section class="card"><h2>نسخة احتياطية</h2>' +
        '<div class="row gap"><button class="btn" type="button" data-export>⬇️ تصدير JSON</button>' +
        '<label class="btn ghost file-btn">⬆️ استيراد<input type="file" accept="application/json,.json" id="import-file" hidden></label></div>' +
        '<p class="muted small">التصدير بيحفظ التقدم والسجل والملاحظات في ملف تقدر ترجعه في أي وقت.</p>' +
        '<button class="btn danger" type="button" data-reset>مسح كل التقدم</button>' +
      "</section>";
  }

  /* ---------------- الراوتر ---------------- */
  var app = document.getElementById("app");
  var lastRoute = null;

  function route() {
    var h = location.hash.replace(/^#/, "");
    if (h.indexOf("/book/") === 0) return { name: "book", key: decodeURIComponent(h.slice(6)) };
    if (h === "/settings") return { name: "settings" };
    if (Object.prototype.hasOwnProperty.call(COURSES, h.slice(1))) return { name: "course", key: h.slice(1) };
    var isSec = function (k) { return Object.prototype.hasOwnProperty.call(PLAN.sections || {}, k); };
    if (isSec(h.slice(1))) return { name: "section", key: h.slice(1) };
    var sm = h.match(/^\/([^\/]+)\/(.+)$/);
    if (sm && isSec(sm[1])) return { name: "sub", sec: sm[1], key: sm[2], parts: sm[2].split("/").map(decodeURIComponent) };
    return { name: "home" };
  }

  function render() {
    var r = route();
    var key = r.name + (r.sec || "") + (r.key || "");
    var keepScroll = key === lastRoute;
    var y = window.scrollY;
    var focusId = document.activeElement && document.activeElement.id;
    var selStart = null;
    if (focusId === "q" && document.activeElement.selectionStart != null) selStart = document.activeElement.selectionStart;

    if (r.name === "book") app.innerHTML = renderBook(r.key);
    else if (r.name === "settings") app.innerHTML = renderSettings();
    else if (r.name === "section") app.innerHTML = renderSection(r.key);
    else if (r.name === "sub") app.innerHTML = renderSub(r.sec, r.parts);
    else if (r.name === "course") app.innerHTML = renderCourse(r.key);
    else { ui.course = null; app.innerHTML = renderHome(); }

    var navKey = r.name === "settings" ? "settings" : (r.name === "section" || r.name === "course") ? r.key : r.name === "sub" ? r.sec
      : r.name === "book" && BOOK_BY_KEY[r.key] && BOOK_BY_KEY[r.key].course ? ctxCourse(BOOK_BY_KEY[r.key]) : "home";
    document.querySelectorAll("[data-nav]").forEach(function (a) {
      a.classList.toggle("active", a.getAttribute("data-nav") === navKey);
    });
    if (keepScroll) window.scrollTo(0, y); else window.scrollTo(0, 0);
    if (focusId === "q") {
      var q = document.getElementById("q");
      if (q) { q.focus(); if (selStart != null) q.setSelectionRange(selStart, selStart); }
    }
    lastRoute = key;
  }

  window.addEventListener("hashchange", render);
  // فتح/قفل سنة في صفحة المعهد: بيتفتكر لحد ما تقفل التطبيق
  document.addEventListener("toggle", function (e) {
    var d = e.target;
    if (d && d.matches && d.matches("details[data-year]")) ui.openYears[d.getAttribute("data-year")] = d.open;
  }, true);

  /* ---------------- الأفعال ---------------- */
  function setStatus(key, s) {
    var st = bookState(key);
    st.status = s;
    if (s === "done") { st.pct = 100; st.end = st.end || todayStr(); st.start = st.start || todayStr(); }
    else if (s === "doing") { st.start = st.start || todayStr(); st.end = null; if (st.pct >= 100) st.pct = 95; }
    else { st.pct = 0; st.start = null; st.end = null; }
    persist();
  }

  function setPct(key, pct) {
    var st = bookState(key);
    st.pct = clamp(pct, 0, 100);
    if (st.pct >= 100) { st.status = "done"; st.end = st.end || todayStr(); st.start = st.start || todayStr(); }
    else if (st.pct > 0) { st.status = "doing"; st.start = st.start || todayStr(); st.end = null; }
    else if (st.status === "done") { st.status = "doing"; st.end = null; }
    persist();
  }

  function addLog(minutes, book) {
    state.log.push({ d: todayStr(), m: minutes, b: book || null });
    persist();
    toast("اتسجّل " + fmtMinutes(minutes) + (book ? " على «" + BOOK_BY_KEY[book].title + "»" : ""));
  }

  function undoLog(book) {
    var t = todayStr();
    for (var i = state.log.length - 1; i >= 0; i--) {
      var e = state.log[i];
      if (e.d === t && (!book || e.b === book)) {
        state.log.splice(i, 1);
        persist();
        toast("اتشال آخر تسجيل (" + fmtMinutes(e.m) + ")");
        return;
      }
    }
    toast("مفيش تسجيل النهارده تتراجع عنه");
  }

  var toastTimer;
  /* ===== اختبار المحاضرة (نافذة منبثقة) — البيانات في tests/*.js ===== */
  var TQ = null;
  function shuffle(a) { a = a.slice(); for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)), t = a[i]; a[i] = a[j]; a[j] = t; } return a; }
  function openTest(id) {
    var T = window.MOAD_TESTS && window.MOAD_TESTS[id]; if (!T) return;
    // «صح ولا خطأ» الأول ثم «اختر الإجابة»، والترتيب متلخبط جوه كل جزء
    var tfQs = T.questions.filter(function (q) { return typeof q.tf === "boolean"; });
    var mcQs = T.questions.filter(function (q) { return q.o; });
    TQ = { id: id, T: T, i: 0, score: 0, answered: false, wrong: [],
      qs: shuffle(tfQs).map(function (q) {
        return { kind: "tf", q: q.q, e: q.e, opts: [{ t: "✓ صح", ok: q.tf === true }, { t: "✗ خطأ", ok: q.tf === false }] };
      }).concat(shuffle(mcQs).map(function (q) {
        var opts = shuffle(q.o.map(function (o, k) { return { t: o, ok: k === q.c }; }));
        return { kind: "mc", q: q.q, e: q.e, opts: opts };
      })) };
    var m = document.getElementById("test-modal");
    if (!m) { m = document.createElement("div"); m.id = "test-modal"; m.className = "tm"; m.setAttribute("role", "dialog"); m.setAttribute("aria-modal", "true"); document.body.appendChild(m); }
    m.hidden = false; document.body.classList.add("tm-open");
    drawTest();
  }
  function closeTest() {
    var m = document.getElementById("test-modal"); if (m) m.hidden = true;
    document.body.classList.remove("tm-open"); TQ = null;
  }
  function drawTest() {
    var m = document.getElementById("test-modal"); if (!m || !TQ) return;
    var n = TQ.qs.length, head = '<div class="tm-head"><div><b>📝 ' + esc(TQ.T.title) + "</b>" +
      '<small>أسئلة من إعداد الذكاء الاصطناعي على الملخص، وقد تحتوي أخطاء؛ راجع الشرح عند أي شك.</small></div>' +
      '<button type="button" class="tm-x" data-tm="close" aria-label="اقفل">✕</button></div>';
    var html;
    if (TQ.i >= n) {
      var pct = Math.round(TQ.score / n * 100), msg = pct === 100 ? "ممتاز! الدرجة النهائية 🎉" : pct >= 85 ? "جميل جدًا، فاضل لمسات بسيطة 👏" : pct >= 60 ? "كويس، راجع الأسئلة اللي غلطت فيها وحاول تاني 💪" : "محتاج ترجع للملخص وتعيد المحاولة — ولا يهمك 🌱";
      var tr = state.tests[TQ.id];
      html = head + '<div class="tm-body tm-end"><div class="tm-score"><strong>' + TQ.score + "</strong><span>من " + n + "</span><em>" + pct + "%</em></div>" +
        '<div class="bar"><span style="width:' + pct + '%"></span></div>' + (function () {
          var tfN = TQ.qs.filter(function (q) { return q.kind === "tf"; }).length, mcN = n - tfN;
          var tfW = TQ.wrong.filter(function (w) { return w.kind === "tf"; }).length, mcW = TQ.wrong.length - tfW;
          return tfN && mcN ? '<p class="tm-split"><span class="tm-kind tf">صح ولا خطأ: ' + (tfN - tfW) + "/" + tfN + '</span><span class="tm-kind mc">اختر: ' + (mcN - mcW) + "/" + mcN + "</span></p>" : "";
        })() + '<p class="tm-msg">' + msg + "</p>" +
        (tr ? '<p class="muted small">أفضل نتيجة ليك: ' + tr.best + "/" + tr.n + " — عدد المحاولات: " + tr.tries + "</p>" : "") +
        (TQ.wrong.length ? '<h4>راجع دول:</h4><ol class="tm-wrong">' + TQ.wrong.map(function (w) {
          return "<li><b>" + esc(w.q) + "</b><span>✓ " + (w.kind === "tf" ? "العبارة " + esc(w.ok) : esc(w.ok)) + "</span><small>" + esc(w.e) + "</small></li>";
        }).join("") + "</ol>" : "") +
        '<div class="tm-actions"><button type="button" data-tm="again" class="btn primary">أعد الاختبار</button><button type="button" class="btn ghost" data-tm="close">اقفل</button></div></div>';
    } else {
      var q = TQ.qs[TQ.i];
      html = head + '<div class="tm-prog"><span>سؤال ' + (TQ.i + 1) + " من " + n + ' <em class="tm-kind ' + q.kind + '">' + (q.kind === "tf" ? "صح ولا خطأ؟" : "اختر الإجابة الصحيحة") + "</em></span><span>✓ " + TQ.score + "</span></div>" +
        '<div class="bar"><span style="width:' + (TQ.i / n * 100) + '%"></span></div>' +
        '<div class="tm-body"><p class="tm-q">' + esc(q.q) + '</p><div class="tm-opts' + (q.kind === "tf" ? " tf" : "") + '">' + q.opts.map(function (o, k) {
          return '<button type="button" class="tm-op" data-op="' + k + '">' + esc(o.t) + "</button>";
        }).join("") + '</div><div class="tm-fb" hidden></div>' +
        '<div class="tm-actions"><button type="button" class="btn primary" data-tm="next" hidden>' + (TQ.i + 1 < n ? "السؤال التالي ←" : "شوف النتيجة") + "</button></div></div>";
    }
    m.innerHTML = '<div class="tm-box">' + html + "</div>";
    var f = m.querySelector(".tm-op") || m.querySelector("[data-tm]"); if (f) f.focus();
  }
  function answerTest(k) {
    if (!TQ || TQ.answered) return;
    var q = TQ.qs[TQ.i], right = q.opts[k].ok, m = document.getElementById("test-modal");
    TQ.answered = true;
    if (right) TQ.score++;
    else TQ.wrong.push({ q: q.q, ok: q.opts.filter(function (o) { return o.ok; })[0].t.replace(/^[✓✗] /, ""), e: q.e, kind: q.kind });
    m.querySelectorAll(".tm-op").forEach(function (b, j) {
      b.disabled = true;
      if (q.opts[j].ok) b.classList.add("ok"); else if (j === k) b.classList.add("no");
    });
    var fb = m.querySelector(".tm-fb"); fb.hidden = false; fb.className = "tm-fb " + (right ? "ok" : "no");
    fb.innerHTML = "<b>" + (right ? "✓ أحسنت" : "✗ مش دي") + "</b> " + esc(q.e);
    var nx = m.querySelector('[data-tm="next"]'); nx.hidden = false; nx.focus();
  }
  function finishTest() {
    var n = TQ.qs.length, old = state.tests[TQ.id];
    state.tests[TQ.id] = { best: Math.max(old ? old.best : 0, TQ.score), last: TQ.score, n: n, tries: (old ? old.tries : 0) + 1, at: todayStr() };
    persist({ render: false });
    render();
  }
  document.addEventListener("click", function (e) {
    var m = document.getElementById("test-modal"); if (!m || m.hidden || !TQ) return;
    if (e.target === m) { closeTest(); return; }
    var op = e.target.closest(".tm-op"); if (op) { answerTest(+op.getAttribute("data-op")); return; }
    var a = e.target.closest("[data-tm]"); if (!a) return;
    var act = a.getAttribute("data-tm");
    if (act === "close") closeTest();
    else if (act === "again") openTest(TQ.id);
    else if (act === "next") { TQ.i++; TQ.answered = false; if (TQ.i >= TQ.qs.length) finishTest(); drawTest(); }
  });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && TQ) closeTest();
  });

  function toast(msg) {
    var t = document.getElementById("toast");
    t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, 2600);
  }

  document.addEventListener("click", function (e) {
    var tb = e.target.closest("[data-test]");
    if (tb) { openTest(tb.getAttribute("data-test")); return; }
    var lt = e.target.closest("[data-lec-toggle]");
    if (lt) {
      var lid = lt.getAttribute("data-lec-toggle");
      setLectureDone(lid, localStorage.getItem("ilm_" + lid) !== "1");
      return;
    }
    if (e.target.closest("[data-alb-refresh]")) { loadAlbinaa(true); render(); return; }
    var cy = e.target.closest("[data-cycle]");
    if (cy) {
      var ckey = cy.getAttribute("data-cycle"), cb = BOOK_BY_KEY[ckey];
      // كتاب بقايمة محاضرات: تقدمه من المحاضرات نفسها، فالحالة بتتغير من صفحته
      if (cb.lectures && cb.lectures.length) { location.hash = "#/book/" + encodeURIComponent(ckey); return; }
      var cs0 = peekBook(ckey).status;
      setStatus(ckey, cs0 === "todo" ? "doing" : cs0 === "doing" ? "done" : "todo");
      return;
    }
    var sb = e.target.closest("[data-side]");
    if (sb) {
      var sk = sb.getAttribute("data-side"), cur = state.side[sk] || "todo";
      state.side[sk] = cur === "todo" ? "doing" : cur === "doing" ? "done" : "todo";
      if (state.side[sk] === "todo") delete state.side[sk];
      persist();
      return;
    }
    var el = e.target.closest("[data-status],[data-filter],[data-log],[data-log-undo],[data-refresh],[data-export],[data-reset],[data-jump],#sync-chip,[data-close]");
    if (!el) return;
    var r = route();
    if (el.hasAttribute("data-status") && r.name === "book") setStatus(r.key, el.getAttribute("data-status"));
    else if (el.hasAttribute("data-filter")) { ui.filter = el.getAttribute("data-filter"); render(); }
    else if (el.hasAttribute("data-log")) {
      var bk = el.getAttribute("data-book");
      if (bk == null) { var sel = document.getElementById("log-book"); bk = sel ? sel.value : ""; ui.logBook = bk; }
      addLog(parseInt(el.getAttribute("data-log"), 10), bk || null);
    }
    else if (el.hasAttribute("data-log-undo")) undoLog(el.getAttribute("data-book"));
    else if (el.hasAttribute("data-refresh")) { discover(true); render(); }
    else if (el.hasAttribute("data-export")) exportData();
    else if (el.hasAttribute("data-reset")) {
      if (window.confirm("متأكد؟ هيتمسح كل التقدم والسجل والملاحظات (الإعدادات هتفضل).")) {
        var keep = state.settings; state = freshState(); state.settings = keep; persist(); toast("اتمسح التقدم");
      }
    }
    else if (el.hasAttribute("data-jump")) {
      e.preventDefault();
      var target = document.getElementById(el.getAttribute("data-jump"));
      if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  });

  document.addEventListener("input", function (e) {
    if (e.target.id === "q") { ui.q = e.target.value; render(); }
    else if (e.target.id === "pct") { document.getElementById("pct-out").textContent = e.target.value + "%"; }
    else if (e.target.id === "notes") {
      var r = route();
      if (r.name !== "book") return;
      bookState(r.key).notes = e.target.value;
      clearTimeout(notesTimer);
      notesTimer = setTimeout(function () {
        persist({ render: false });
        var s = document.getElementById("notes-saved");
        if (s) s.textContent = "اتحفظ ✓";
      }, 600);
    }
  });
  var notesTimer;

  document.addEventListener("change", function (e) {
    var r = route();
    if (e.target.id === "pct" && r.name === "book") setPct(r.key, parseInt(e.target.value, 10));
    else if (e.target.id === "log-book") ui.logBook = e.target.value;
    else if (e.target.id === "import-file") importData(e.target.files[0]);
  });

  document.addEventListener("submit", function (e) {
    if (e.target.id === "settings-form") {
      e.preventDefault();
      var f = new FormData(e.target);
      var h = parseFloat(f.get("hoursPerDay")), rr = parseFloat(f.get("realism"));
      if (!parseDate(f.get("startDate")) || !(h > 0) || !(rr >= 1)) { toast("راجع القيم"); return; }
      state.settings = { startDate: f.get("startDate"), hoursPerDay: h, realism: rr, courses: state.settings.courses || {} };
      persist(); toast("اتحفظت الإعدادات");
    }
    else if (e.target.id === "courses-form") {
      e.preventDefault();
      var fc = new FormData(e.target), next = {}, bad = false;
      Object.keys(COURSES).forEach(function (ck) {
        var sd = fc.get(ck + "_startDate"), sm = parseFloat(fc.get(ck + "_semMonths"));
        if (!parseDate(sd) || !(sm >= 1 && sm <= 12)) bad = true;
        next[ck] = { startDate: sd, semMonths: sm };
      });
      if (bad) { toast("راجع القيم"); return; }
      state.settings.courses = next;
      persist(); toast("اتحفظت إعدادات المعاهد");
    }
  });

  function exportData() {
    var blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "moad-shr3ia-" + todayStr() + ".json";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }

  function importData(file) {
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var data = JSON.parse(reader.result);
        if (!data || !data.books) throw new Error("bad");
        state = normalize(data);
        persist(); toast("اترجعت النسخة الاحتياطية");
      } catch (err) { toast("الملف ده مش نسخة احتياطية صالحة"); }
    };
    reader.readAsText(file);
  }

  /* ---------------- المزامنة (نفس نظام البناء المنهجي) ----------------
     firebase-sync-manhaj.js بيعمل شاشة الدخول وشريحة الحساب، وبيوفّر window.ManhajCloud.
     حالة الخطة: ManhajCloud.loadApp / saveApp (حقل moadState في manhaj_users/{uid}).
     إنجاز الملخصات: ilm-track.js (مفاتيح ilm_<id>)، والهايلايت: ilm-highlight.js جوه صفحة كل ملخص.
  -------------------------------------------------------------------------------- */
  function cloud() { return window.ManhajCloud && window.ManhajCloud.user && window.ManhajCloud.loadApp ? window.ManhajCloud : null; }

  function syncFromCloud() {
    var C = cloud();
    if (!C) return;
    C.loadApp().then(function (remote) {
      if (!remote || !remote.state) { if (state.ts) C.saveApp(state, state.ts); return; }
      var cloudTs = +remote.ts || 0;
      if (cloudTs > state.ts) {
        state = normalize(remote.state);
        state.ts = cloudTs;
        try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (e) {}
        render();
        toast("اتحدّث التقدم من السحابة");
      } else if (state.ts > cloudTs) {
        C.saveApp(state, state.ts);
      }
    }).catch(function () {});
  }

  // ilm-track.js بيتحمّل بعد ما ManhajCloud يجهز، عشان يسحب إنجاز الملخصات من السحابة
  // (لو اتحمّل قبله، syncOnce بتاعه بيلاقي ManhajCloud مش موجود فيرجع من غير مزامنة)
  function loadIlmTrack() {
    if (window.IlmTrack || document.getElementById("ilm-track-js")) return;
    var s = document.createElement("script");
    s.id = "ilm-track-js";
    s.src = "ilm-track.js";
    document.body.appendChild(s);
  }
  window.addEventListener("ilm-track-synced", render);

  function onCloudReady() {
    if (!window.ManhajCloud) return;
    window.ManhajCloud.ready.then(function () {
      syncFromCloud();
      loadIlmTrack();
      if (route().name === "settings") render();
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", onCloudReady);
  else onCloudReady();
  window.addEventListener("focus", syncFromCloud);

  render();
})();
