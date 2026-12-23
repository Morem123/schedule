(() => {
  "use strict";

  // ── Настройки ─────────────────────────────────────────────────────────────
  // Остановки: id с табло Bustime + координаты для автоопределения по гео.
  // Показываем все маршруты, кто ближе.
  const STOPS = [
    {
      // 3202379 — платформа в сторону ТЦ Космос / колледжа (55, 2, 77, 103).
      // Старый id 3202272 — межгородская платформа, городских маршрутов там нет.
      id: 3202379,
      name: "пр-кт Героев Сталинграда",
      dir: "→ ТЦ Космос",
      lat: 48.513961,
      lon: 44.546632,
    },
    {
      id: 32785,
      name: "Колледж им. Вернадского",
      dir: "→ пр-кт Героев Сталинграда",
      lat: 48.6071148,
      lon: 44.4220952,
    },
    {
      // 3202296 — платформа у ТЦ Космос в сторону дома (55 идёт через
      // пр-кт Героев Сталинграда). 3202352 — противоположная сторона.
      id: 3202296,
      name: "ТЦ Космос",
      dir: "→ пр-кт Героев Сталинграда",
      lat: 48.604901,
      lon: 44.428209,
    },
  ];
  const MAX_ARRIVALS = 2;
  // если до остановки ближе этого радиуса — считаем, что ты на ней
  const GEO_RADIUS_M = 2000;
  // в этом радиусе показываем не одну ближайшую, а все остановки
  // (колледж и ТЦ Космос стоят в ~500 м друг от друга)
  const NEAR_LIST_M = 900;
  const GEO_KEY = "vpk-widget-geo-mode";
  const BUSTI_URL = "https://ru.busti.me";
  const REFRESH_MS = 30_000;
  const TICK_MS = 10_000;

  const DAY_ORDER = ["Понедельник", "Вторник", "Среда", "Четверг", "Пятница", "Суббота"];
  const DAY_SHORT = {
    Понедельник: "Пн",
    Вторник: "Вт",
    Среда: "Ср",
    Четверг: "Чт",
    Пятница: "Пт",
    Суббота: "Сб",
  };
  const WEEKDAY = [
    "Воскресенье",
    "Понедельник",
    "Вторник",
    "Среда",
    "Четверг",
    "Пятница",
    "Суббота",
  ];

  const data = window.SCHEDULE;
  // Группы: новый формат — data.groups[], старый — одна группа в data.days
  const groups = (() => {
    if (!data) return [];
    if (Array.isArray(data.groups) && data.groups.length) return data.groups;
    if (data.days) return [{ group: data.group || "Расписание", days: data.days }];
    return [];
  })();
  const GROUP_KEY = "vpk-widget-group";
  let groupIndex = 0;
  const $ = (id) => document.getElementById(id);

  const statusEl = $("status");
  const statusText = $("statusText");
  const statusRight = $("statusRight");
  const daysEl = $("days");
  const lessonsEl = $("lessons");
  const stopBlocksEl = $("stopBlocks");
  const geoBar = $("geoBar");
  const geoText = $("geoText");
  const geoToggle = $("geoToggle");
  const liveEl = $("live");
  const liveText = $("liveText");
  const updatedAt = $("updatedAt");
  const todayLabel = $("todayLabel");
  const groupName = $("groupName");
  const groupBtn = $("groupBtn");
  const groupMenu = $("groupMenu");
  const refreshBtn = $("refreshBtn");

  const widgetMode = document.body.classList.contains("widget");

  let selected = 0; // индекс в DAY_ORDER
  let manualDay = false;
  let arrivalsByStop = {};
  let transportState = "idle"; // idle | ok | err
  let socket = null;
  let pending = false;

  // ── Геопозиция ────────────────────────────────────────────────────────────
  let geoMode = "auto"; // auto — только остановка рядом, all — обе
  try {
    if (localStorage.getItem(GEO_KEY) === "all") geoMode = "all";
  } catch {
    /* localStorage может быть недоступен */
  }
  let geoState = "idle"; // idle | pending | ok | denied | error | unsupported
  let nearStopId = null;
  // остановки, которые показываем в авторежиме (все в радиусе NEAR_LIST_M)
  let nearStops = [];
  let geoWatchId = null;

  // ?now=11:30 или ?now=2026-12-07T11:30 — только для проверки вида
  const params = new URLSearchParams(location.search);
  const demoNow = params.get("now");
  function getNow() {
    if (!demoNow) return new Date();
    if (/^\d{1,2}:\d{2}$/.test(demoNow)) {
      const d = new Date();
      const [h, m] = demoNow.split(":").map(Number);
      d.setHours(h, m, 0, 0);
      return d;
    }
    return new Date(demoNow);
  }
  if (params.has("day")) {
    const idx = Number(params.get("day"));
    if (idx >= 0 && idx < DAY_ORDER.length) {
      selected = idx;
      manualDay = true;
    }
  }

  // ?group=2ЮРк-2 — выбрать группу с URL, иначе берём сохранённую
  const normGroup = (s) =>
    String(s || "")
      .toLowerCase()
      .replace(/ё/g, "е")
      .replace(/[\s-]+/g, "");
  if (params.get("group")) {
    const i = groups.findIndex((g) => normGroup(g.group) === normGroup(params.get("group")));
    if (i >= 0) groupIndex = i;
  } else {
    try {
      const saved = localStorage.getItem(GROUP_KEY);
      const i = groups.findIndex((g) => g.group === saved);
      if (i >= 0) groupIndex = i;
    } catch {
      /* localStorage может быть недоступен */
    }
  }
  function currentGroup() {
    return groups[groupIndex] || null;
  }

  // ?stop=home | college | <id> — жёстко выбрать остановку (для виджета)
  let forcedStopId = null;
  const forcedStop = params.get("stop");
  if (forcedStop) {
    const byName = { home: 0, college: 1, kosmos: 2 }[forcedStop];
    if (byName != null) forcedStopId = STOPS[byName].id;
    else {
      const match = STOPS.find((s) => String(s.id) === forcedStop);
      if (match) forcedStopId = match.id;
    }
  }

  // ── Утилиты ───────────────────────────────────────────────────────────────
  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function parseHM(value) {
    const [h, m] = String(value || "0:0").split(":").map(Number);
    return h * 60 + (m || 0);
  }

  function nowMinutes(date = new Date()) {
    return date.getHours() * 60 + date.getMinutes() + date.getSeconds() / 60;
  }

  function pad(n) {
    return String(n).padStart(2, "0");
  }

  function human(mins) {
    const total = Math.max(0, Math.round(mins));
    if (total < 1) return "меньше минуты";
    const h = Math.floor(total / 60);
    const m = total % 60;
    if (h && m) return `${h} ч ${m} мин`;
    if (h) return `${h} ч`;
    return `${m} мин`;
  }

  function lessonsFor(dayKey) {
    const g = currentGroup();
    return (g && g.days && g.days[dayKey]) || [];
  }

  function mondayOf(date) {
    const d = new Date(date);
    const day = d.getDay();
    const diff = day === 0 ? -6 : 1 - day;
    d.setDate(d.getDate() + diff);
    d.setHours(0, 0, 0, 0);
    return d;
  }

  function dateForDayIndex(index, base = new Date()) {
    const todayIdx = base.getDay() === 0 ? 6 : base.getDay() - 1;
    const d = mondayOf(base);
    d.setDate(d.getDate() + index);
    if (index < todayIdx) d.setDate(d.getDate() + 7);
    return d;
  }

  function sameDate(a, b) {
    return (
      a.getFullYear() === b.getFullYear() &&
      a.getMonth() === b.getMonth() &&
      a.getDate() === b.getDate()
    );
  }

  function shortDate(date) {
    const months = ["янв", "фев", "мар", "апр", "мая", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
    return `${date.getDate()} ${months[date.getMonth()]}`;
  }

  // ── Расписание ────────────────────────────────────────────────────────────
  function computeNext(now) {
    const nm = nowMinutes(now);
    const todayKey = WEEKDAY[now.getDay()];
    const today = lessonsFor(todayKey);

    for (const lesson of today) {
      if (nm >= parseHM(lesson.start) && nm < parseHM(lesson.end)) {
        return { kind: "current", lesson, day: todayKey };
      }
    }
    for (const lesson of today) {
      if (nm < parseHM(lesson.start)) {
        return { kind: "next", lesson, day: todayKey, minutes: parseHM(lesson.start) - nm };
      }
    }
    for (let offset = 1; offset <= 7; offset++) {
      const d = new Date(now);
      d.setDate(d.getDate() + offset);
      const key = WEEKDAY[d.getDay()];
      const list = lessonsFor(key);
      if (list.length) {
        return { kind: "future", lesson: list[0], day: key, offset };
      }
    }
    return { kind: "none" };
  }

  function defaultDayIndex(now) {
    const todayIdx = now.getDay() === 0 ? 6 : now.getDay() - 1; // 0=Пн … 6=Вс
    if (todayIdx <= 5) {
      const todayList = lessonsFor(DAY_ORDER[todayIdx]);
      const lastEnd = todayList.length ? parseHM(todayList[todayList.length - 1].end) : 0;
      // пока сегодняшние пары не закончились — показываем сегодня
      if (todayList.length && nowMinutes(now) < lastEnd) return todayIdx;
    }
    for (let step = 1; step <= 6; step++) {
      const idx = (todayIdx + step) % 7;
      if (idx > 5) continue; // воскресенья в расписании нет
      if (lessonsFor(DAY_ORDER[idx]).length) return idx;
    }
    return 0;
  }

  function renderStatus(now) {
    const next = computeNext(now);
    statusEl.classList.remove("idle");
    statusRight.textContent = "";

    if (next.kind === "current") {
      statusText.textContent = "Сейчас идёт";
      statusRight.textContent = `до ${next.lesson.end}`;
    } else if (next.kind === "next") {
      statusText.textContent = `Следующая через ${human(next.minutes)}`;
      statusRight.textContent = `в ${next.lesson.start}`;
    } else if (next.kind === "future") {
      if (next.offset === 1) statusText.textContent = "Следующая завтра";
      else statusText.textContent = `Следующая в ${DAY_SHORT[next.day] || next.day}`;
      statusRight.textContent = `в ${next.lesson.start}`;
    } else {
      statusText.textContent = "Пар нет";
      statusEl.classList.add("idle");
    }
  }

  function renderDays(now) {
    daysEl.innerHTML = "";
    const todayKey = WEEKDAY[now.getDay()];
    DAY_ORDER.forEach((key, index) => {
      const btn = el("button", "day", DAY_SHORT[key]);
      btn.type = "button";
      if (key === todayKey) btn.classList.add("today");
      if (index === selected) btn.classList.add("active");
      btn.addEventListener("click", () => {
        selected = index;
        manualDay = true;
        renderAll();
      });
      daysEl.append(btn);
    });
  }

  function renderLessons(now) {
    const key = DAY_ORDER[selected];
    const list = lessonsFor(key);
    const nm = nowMinutes(now);
    const todayKey = WEEKDAY[now.getDay()];
    const isToday = key === todayKey;

    let nextIndex = -1;
    if (isToday) {
      const hasCurrent = list.some(
        (l) => nm >= parseHM(l.start) && nm < parseHM(l.end)
      );
      if (!hasCurrent) nextIndex = list.findIndex((l) => nm < parseHM(l.start));
    }

    lessonsEl.innerHTML = "";
    if (!list.length) {
      lessonsEl.append(el("div", "empty", "Пар нет — отдыхай"));
      return;
    }

    list.forEach((lesson, index) => {
      const row = el("div", "lesson");
      if (isToday && nm >= parseHM(lesson.start) && nm < parseHM(lesson.end)) {
        row.classList.add("current");
      } else if (isToday && index === nextIndex) {
        row.classList.add("next");
      }

      const num = el("div", "num", String(lesson.pair));

      const time = el("div", "time");
      time.append(document.createTextNode(lesson.start));
      time.append(document.createElement("br"));
      time.append(document.createTextNode(lesson.end));

      const subject = el("div", "subject");
      subject.append(document.createTextNode(lesson.subject || "—"));
      if (lesson.teacher) subject.append(el("span", "teacher", lesson.teacher));

      const room = el("div", "room", lesson.room || "");

      row.append(num, time, subject, room);
      lessonsEl.append(row);
    });
  }

  // ── Выбор группы ──────────────────────────────────────────────────────────
  function renderGroupMenu() {
    if (!groupMenu) return;
    groupMenu.innerHTML = "";
    groups.forEach((g, index) => {
      const item = el("button", "group-item");
      item.type = "button";
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", index === groupIndex ? "true" : "false");
      if (index === groupIndex) item.classList.add("active");
      item.append(el("span", "group-item-name", g.group));
      if (index === groupIndex) item.append(el("span", "group-item-check", "✓"));
      item.addEventListener("click", () => selectGroup(index));
      groupMenu.append(item);
    });
  }

  function openGroupMenu(open) {
    if (!groupMenu || !groupBtn) return;
    const next = open == null ? groupMenu.hidden : open;
    if (next) renderGroupMenu();
    groupMenu.hidden = !next;
    groupBtn.setAttribute("aria-expanded", next ? "true" : "false");
    groupBtn.classList.toggle("open", next);
  }

  function selectGroup(index) {
    if (index < 0 || index >= groups.length) return;
    groupIndex = index;
    try {
      localStorage.setItem(GROUP_KEY, groups[index].group);
    } catch {
      /* localStorage может быть недоступен */
    }
    // для новой группы показываем её ближайший учебный день
    manualDay = false;
    openGroupMenu(false);
    renderAll();
  }

  function renderTopline(now) {
    const group = currentGroup();
    if (!group) {
      groupName.textContent = "нет данных";
      return;
    }
    groupName.textContent = group.group;
    const title = `Расписание · ${group.group}`;
    if (document.title !== title) document.title = title;
    const today = new Date(now);
    const selectedDate = dateForDayIndex(selected, now);
    if (sameDate(selectedDate, today)) {
      todayLabel.textContent = "сегодня";
    } else {
      todayLabel.textContent = `${DAY_SHORT[DAY_ORDER[selected]].toLowerCase()}, ${shortDate(selectedDate)}`;
    }
  }

  function renderAll() {
    if (!data) {
      statusText.textContent = "Нет расписания";
      statusEl.classList.add("idle");
      lessonsEl.innerHTML = "";
      lessonsEl.append(el("div", "empty", "Не загрузился data/schedule.js"));
      return;
    }
    const now = getNow();
    if (!manualDay) {
      const idx = defaultDayIndex(now);
      if (idx >= 0) selected = idx;
    }
    renderTopline(now);
    renderStatus(now);
    renderDays(now);
    renderLessons(now);
  }

  // ── Транспорт ─────────────────────────────────────────────────────────────
  function setLive(state, text) {
    transportState = state || "idle";
    liveEl.classList.remove("ok", "err");
    if (state) liveEl.classList.add(state);
    liveText.textContent = text;
  }

  // Что писать в пустой остановке: ночью автобусов просто нет,
  // а не «нет данных» — иначе выглядит как поломка.
  function emptyArrivalsText() {
    if (transportState === "idle") return "подключаюсь…";
    if (transportState === "err") return "нет данных";
    const hour = getNow().getHours();
    if (hour >= 22) return "автобусы уже не ходят";
    if (hour < 6) return "автобусы ещё не ходят";
    return widgetMode ? "нет данных" : "нет данных о прибытии";
  }

  function busIcon() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("width", "15");
    svg.setAttribute("height", "15");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.innerHTML =
      '<path d="M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><path d="M4 10h16"/><path d="M8 17v2"/><path d="M16 17v2"/>';
    return svg;
  }

  function clockIcon() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("width", "15");
    svg.setAttribute("height", "15");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.innerHTML = '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>';
    return svg;
  }

  // Bustime отдаёт время прибытия подписью «13:26», а unix-поле tt у него
  // врёт на 4 часа (у Волгограда в базе неправильный часовой пояс).
  // Поэтому считаем время по подписи, а tt берём только как запасной вариант.
  function arrivalTs(label, nowMs) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(label || "").trim());
    if (!m) return null;
    const d = new Date(nowMs);
    d.setHours(Number(m[1]), Number(m[2]), 0, 0);
    let ts = d.getTime();
    // «00:15» в половине первого ночи — это уже завтра
    if (ts < nowMs - 6 * 3600 * 1000) ts += 24 * 3600 * 1000;
    return ts;
  }

  function collectArrivals(stop) {
    const nowMs = Date.now();
    const found = [];
    for (const item of stop.data || []) {
      const route = String(item.n || "").trim();
      if (!route) continue;
      for (const [label, unix] of [
        [item.t, item.tt],
        [item.t2, item.t2t],
      ]) {
        if (!label && !unix) continue;
        const ts = arrivalTs(label, nowMs) ?? (unix ? unix * 1000 : null);
        if (ts == null || ts <= nowMs - 60_000) continue;
        const d = new Date(ts);
        found.push({ route, ts, label: label || `${pad(d.getHours())}:${pad(d.getMinutes())}` });
      }
    }
    found.sort((a, b) => a.ts - b.ts);
    return found.filter(
      (x, i) => i === 0 || x.ts !== found[i - 1].ts || x.route !== found[i - 1].route
    );
  }

  // ── Геопозиция ────────────────────────────────────────────────────────────
  function distanceMeters(lat1, lon1, lat2, lon2) {
    const R = 6371000;
    const rad = (x) => (x * Math.PI) / 180;
    const dLat = rad(lat2 - lat1);
    const dLon = rad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
  }

  function updateGeoBar() {
    const near = STOPS.find((s) => s.id === nearStopId) || null;
    geoBar.classList.toggle("near", geoMode === "auto" && !!near);
    geoToggle.hidden = false;

    if (forcedStopId != null) {
      const stop = STOPS.find((s) => s.id === forcedStopId);
      geoText.textContent = `остановка: ${stop ? stop.name : "выбрана вручную"}`;
      geoToggle.hidden = true;
      return;
    }

    if (geoMode === "all") {
      geoText.textContent = "показаны все остановки";
      geoToggle.textContent = "только рядом";
      return;
    }

    if (geoState === "unsupported") {
      geoText.textContent = "гео работает только по HTTPS";
      geoToggle.hidden = true;
    } else if (geoState === "denied") {
      geoText.textContent = "нет доступа к геопозиции";
      geoToggle.hidden = true;
    } else if (geoState === "error") {
      geoText.textContent = "не удалось определить геопозицию";
      geoToggle.textContent = "показать все";
    } else if (near) {
      geoText.textContent =
        nearStops.length > 1
          ? `рядом ${nearStops.length} остановки`
          : `вы у остановки «${near.name}»`;
      geoToggle.textContent = "показать все";
    } else if (geoState === "ok") {
      geoText.textContent = "вы далеко от остановок — показываю все";
      geoToggle.textContent = "показать все";
    } else {
      geoText.textContent = "определяю геопозицию…";
      geoToggle.textContent = "показать все";
    }
  }

  function onGeoPosition(pos) {
    geoState = "ok";
    const { latitude, longitude } = pos.coords;
    const scored = STOPS.map((stop) => ({
      stop,
      dist: distanceMeters(latitude, longitude, stop.lat, stop.lon),
    })).sort((a, b) => a.dist - b.dist);

    const best = scored[0] || null;
    const inZone = best && best.dist <= GEO_RADIUS_M;
    // рядом может быть несколько остановок (колледж и ТЦ Космос) — показываем все
    nearStops = inZone ? scored.filter((x) => x.dist <= NEAR_LIST_M) : [];
    if (inZone && !nearStops.length) nearStops = [best];

    const next = inZone ? best.stop.id : null;
    if (next !== nearStopId) {
      nearStopId = next;
      renderStopBlocks();
    }
    updateGeoBar();
  }

  function onGeoError(err) {
    if (err && err.code === 1) {
      geoState = "denied"; // пользователь запретил доступ
    } else {
      geoState = "error"; // нет сигнала / таймаут
    }
    if (geoState === "denied" && geoWatchId != null) {
      navigator.geolocation.clearWatch(geoWatchId);
      geoWatchId = null;
    }
    nearStopId = null;
    nearStops = [];
    renderStopBlocks();
    updateGeoBar();
  }

  function startGeoWatch() {
    if (!window.isSecureContext || !("geolocation" in navigator)) {
      geoState = "unsupported";
      nearStopId = null;
      nearStops = [];
      renderStopBlocks();
      updateGeoBar();
      return;
    }
    if (geoWatchId != null) navigator.geolocation.clearWatch(geoWatchId);
    geoState = "pending";
    updateGeoBar();
    geoWatchId = navigator.geolocation.watchPosition(onGeoPosition, onGeoError, {
      enableHighAccuracy: false,
      maximumAge: 60_000,
      timeout: 20_000,
    });
  }

  function setGeoMode(mode) {
    geoMode = mode;
    try {
      localStorage.setItem(GEO_KEY, mode);
    } catch {
      /* ignore */
    }
    if (
      mode === "auto" &&
      forcedStopId == null &&
      geoState !== "ok" &&
      geoState !== "denied"
    ) {
      startGeoWatch();
    } else {
      if (mode === "all" && geoWatchId != null) {
        navigator.geolocation.clearWatch(geoWatchId);
        geoWatchId = null;
      }
      renderStopBlocks();
      updateGeoBar();
    }
  }

  function renderStopBlocks() {
    const now = Date.now();
    stopBlocksEl.innerHTML = "";

    let visible = STOPS;
    if (forcedStopId != null) {
      visible = STOPS.filter((s) => s.id === forcedStopId);
    } else if (geoMode === "auto" && nearStops.length) {
      // порядок — от ближайшей остановки к дальней
      const order = nearStops.map((x) => x.stop.id);
      visible = STOPS.filter((s) => order.includes(s.id)).sort(
        (a, b) => order.indexOf(a.id) - order.indexOf(b.id)
      );
    }
    // в виджете на высоком слоте влезает два автобуса, на низком — один
    const limit = widgetMode ? (window.innerHeight >= 300 ? 2 : 1) : MAX_ARRIVALS;

    for (const stop of visible) {
      const block = el("div", "stop-block");

      const head = el("div", "stop-head");
      const headIcon = el("span", "busico");
      headIcon.append(busIcon());
      const headText = el("div", "stop-text");
      headText.append(el("span", "stop-name", stop.name));
      if (stop.dir) {
        // у второй остановки рядом показываем, сколько до неё идти
        const info = nearStops.find((x) => x.stop.id === stop.id);
        const far =
          info && nearStops.length > 1 && stop.id !== nearStopId
            ? ` · ≈${Math.round(info.dist / 50) * 50} м`
            : "";
        headText.append(el("span", "stop-dir", stop.dir + far));
      }
      head.append(headIcon, headText);
      if (forcedStopId == null && geoMode === "auto" && nearStopId === stop.id) {
        head.append(el("span", "stop-here", "вы здесь"));
      }
      block.append(head);

      const list = (arrivalsByStop[stop.id] || [])
        .filter((a) => a.ts > now - 30_000)
        .sort((a, b) => a.ts - b.ts)
        .slice(0, limit);

      const rows = el("div", "arrivals");
      if (!list.length) {
        const row = el("div", "arrival secondary");
        row.append(el("span", "eta muted", emptyArrivalsText()));
        rows.append(row);
      } else {
        list.forEach((a, index) => {
          const row = el("div", index === 0 ? "arrival" : "arrival secondary");
          const mins = Math.max(0, Math.round((a.ts - now) / 60_000));

          const ico = el("span", "busico");
          ico.append(index === 0 ? busIcon() : clockIcon());
          if (index === 0) row.append(el("span", "busdot"));
          row.append(ico);

          row.append(el("span", "route", a.route));
          if (widgetMode) {
            // виджет — это снимок экрана, он обновляется раз в 15–30 минут.
            // Поэтому показываем точное время прибытия, а не «через N мин».
            row.append(el("span", "eta", a.label));
          } else {
            row.append(
              el(
                "span",
                "eta",
                index === 0
                  ? mins <= 0
                    ? "сейчас"
                    : `через ${mins} мин.`
                  : `${mins} мин.`
              )
            );
            row.append(el("span", "at", `(${a.label})`));
          }
          rows.append(row);
        });
      }

      block.append(rows);
      stopBlocksEl.append(block);
    }
  }

  function handleResponse(resp) {
    const stops = resp && Array.isArray(resp.stops) ? resp.stops : [];
    if (!stops.length) {
      setLive("err", "нет ответа");
      return;
    }

    const byId = new Map(stops.map((s) => [String(s.nbid), s]));
    let answered = 0;
    for (const stop of STOPS) {
      const found = byId.get(String(stop.id));
      arrivalsByStop[stop.id] = found ? collectArrivals(found) : [];
      if (found) answered++;
    }

    setLive(answered ? "ok" : "err", answered ? "онлайн-табло" : "нет ответа");
    updatedAt.textContent = `обновлено ${pad(new Date().getHours())}:${pad(
      new Date().getMinutes()
    )}:${pad(new Date().getSeconds())}`;
    renderStopBlocks();
  }

  function requestArrivals() {
    if (!socket || !socket.connected || pending) return;
    pending = true;
    refreshBtn.classList.add("spin");

    const guard = setTimeout(() => {
      pending = false;
      refreshBtn.classList.remove("spin");
      setLive("err", "нет ответа");
    }, 9000);

    socket.emit(
      "rpc_stop_ids",
      { ids: STOPS.map((s) => s.id), mobile: 0 },
      (resp) => {
        clearTimeout(guard);
        pending = false;
        refreshBtn.classList.remove("spin");
        handleResponse(resp);
      }
    );
  }

  function connectTransport() {
    if (typeof window.io !== "function") {
      setLive("err", "нет socket.io");
      return;
    }

    socket = window.io(BUSTI_URL, {
      transports: ["websocket"],
      reconnection: true,
      reconnectionDelay: 2000,
      reconnectionDelayMax: 15000,
      timeout: 15000,
      forceNew: true,
    });

    socket.on("connect", () => {
      setLive("ok", "онлайн-табло");
      requestArrivals();
    });
    socket.on("disconnect", () => setLive("err", "нет связи"));
    socket.on("connect_error", () => setLive("err", "нет связи"));

    setInterval(requestArrivals, REFRESH_MS);
  }

  // ── Старт ─────────────────────────────────────────────────────────────────
  renderAll();
  renderStopBlocks();
  updateGeoBar();
  if (geoMode === "auto" && forcedStopId == null && !widgetMode) startGeoWatch();
  setInterval(() => {
    renderAll();
    renderStopBlocks();
  }, TICK_MS);

  refreshBtn.addEventListener("click", () => {
    requestArrivals();
  });

  if (groupBtn && groupMenu) {
    if (groups.length < 2) {
      groupBtn.disabled = true;
      groupBtn.classList.add("single");
    }
    groupBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      openGroupMenu(groupMenu.hidden);
    });
    document.addEventListener("click", (event) => {
      if (groupMenu.hidden) return;
      if (groupBtn.contains(event.target) || groupMenu.contains(event.target)) return;
      openGroupMenu(false);
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") openGroupMenu(false);
    });
  }

  geoToggle.addEventListener("click", () => {
    setGeoMode(geoMode === "auto" ? "all" : "auto");
  });

  document.addEventListener("visibilitychange", () => {
    if (
      !document.hidden &&
      geoMode === "auto" &&
      geoState !== "denied" &&
      forcedStopId == null &&
      !widgetMode
    ) {
      startGeoWatch();
    }
  });

  connectTransport();

  // отладочный хук: __widget.setArrivals(stopId, [{route, ts, label}, ...])
  // __widget.setPosition(lat, lon) — притвориться, что ты в другой точке
  window.__widget = {
    setArrivals(stopId, list) {
      arrivalsByStop[stopId] = list;
      renderStopBlocks();
    },
    setPosition(lat, lon) {
      onGeoPosition({ coords: { latitude: lat, longitude: lon } });
    },
    setGroup(name) {
      const i = groups.findIndex((g) => normGroup(g.group) === normGroup(name));
      if (i >= 0) selectGroup(i);
      return currentGroup() ? currentGroup().group : null;
    },
    getGeo() {
      return { mode: geoMode, state: geoState, nearStopId, forcedStopId };
    },
  };

  // виджету service worker не нужен: он всегда должен тянуть свежие данные
  if ("serviceWorker" in navigator && location.protocol.startsWith("http") && !widgetMode) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    });
  }
})();
