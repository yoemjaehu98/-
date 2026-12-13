// 여행 수첩 동작 코드
"use strict";

(function () {
  const app = document.getElementById("app");
  const sheet = document.getElementById("sheet");
  const viewer = document.getElementById("viewer");
  const toastBox = document.getElementById("toast");
  const addButton = document.getElementById("add");

  const STORE_KEY = "trip-data";     // 화면에 보이는 전체 내용 (오프라인에서도 사용)
  const QUEUE_KEY = "trip-queue";    // 아직 GitHub에 저장하지 못한 작업
  const UPLOAD_KEY = "trip-uploads"; // 아직 올리지 못한 사진
  const AUTH_KEY = "trip-auth";      // 토큰, 저장소, 내가 누구인지
  const STATUSES = ["확정", "미정", "예약 필요"];
  const STATUS_CLASS = { "확정": "status-ok", "미정": "status-maybe", "예약 필요": "status-book" };
  const CATEGORIES = ["숙소", "식당", "카페", "관광", "교통"];
  const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];
  const NEW_PLACE = "__new";

  /* ==================== 데이터 읽기·저장 ==================== */

  function loadData() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORE_KEY));
      if (saved && saved.trip && Array.isArray(saved.schedule)) return saved;
    } catch (e) { /* 저장된 내용이 없거나 깨졌으면 처음 일정 사용 */ }
    return window.INITIAL_DATA ? JSON.parse(JSON.stringify(window.INITIAL_DATA)) : null;
  }

  function readStored(key, fallback) {
    try {
      return JSON.parse(localStorage.getItem(key)) || fallback;
    } catch (e) {
      return fallback;
    }
  }

  // 여행 데이터가 맞는지 확인
  function isTripData(d) {
    const lists = ["people", "flights", "days", "places", "schedule", "expenses", "photos"];
    return Boolean(d && d.trip && d.settings && lists.every((k) => Array.isArray(d[k]))
      && d.days.length && d.people.length && d.baseline && BASE_KEYS.every((k) => d.baseline[k]));
  }

  const BASE_KEYS = ["trip", "flights", "days", "places", "schedule"]; // "처음 일정"에 들어가는 것 (지출·별명·설정 제외)
  const loaded = loadData();
  const hasData = Boolean(loaded); // 토큰을 넣기 전의 새 휴대폰에는 아무 데이터도 없음
  const data = loaded || {
    trip: { title: "여행 수첩", startDate: "2000-01-01", endDate: "2000-01-01" },
    people: [{ id: "p1", name: "나" }], flights: [], days: [{ date: "2000-01-01", title: "", stayPlaceId: "" }],
    places: [], schedule: [], expenses: [], photos: [], settings: { krwPer100Jpy: 830, budgetJpy: 0, cashJpy: 0 }
  };
  if (!Array.isArray(data.photos)) data.photos = []; // 사진 기능 전에 저장된 데이터
  if (!data.baseline) { // "처음 일정으로 되돌리기"의 기준
    const base = window.INITIAL_DATA || data;
    data.baseline = JSON.parse(JSON.stringify(Object.fromEntries(BASE_KEYS.map((k) => [k, base[k]]))));
  }

  // 화면 크기(%)는 휴대폰마다 따로 저장합니다. 화면 전체가 같은 비율로 커지거나 작아집니다.
  const SCALE_KEY = "trip-scale";
  const SCALES = [70, 80, 90, 100, 110, 120];
  const viewportTag = document.querySelector("meta[name=viewport]");
  const normalViewport = viewportTag.content;
  let scale = SCALES.includes(readStored(SCALE_KEY, 100)) ? readStored(SCALE_KEY, 100) : 100;
  function applyScale() {
    if (scale === 100) {
      viewportTag.content = normalViewport;
      return;
    }
    const ratio = scale / 100;
    // 아이폰은 작은 글씨 입력칸을 누르면 화면을 멋대로 확대하므로 막습니다. (두 손가락 확대는 그대로 됨)
    const iphone = /iPhone|iPad|iPod/.test(navigator.userAgent) ? `, maximum-scale=${ratio}` : "";
    // 너비를 적지 않으면 휴대폰이 방향에 맞춰 알아서 계산합니다.
    viewportTag.content = `initial-scale=${ratio}${iphone}, viewport-fit=cover`;
  }
  applyScale();

  const auth = readStored(AUTH_KEY, {});
  const queue = readStored(QUEUE_KEY, []);
  const uploads = readStored(UPLOAD_KEY, []);
  const me = auth.me || data.people[0].id;

  // 모든 수정은 아래 세 가지 작업으로만 합니다. 9단계에서 이 작업을 그대로 GitHub에 보냅니다.
  //   put: 통째로 넣기 / patch: 일부 칸만 바꾸기 / remove: 지우기
  const keyOf = (col) => (col === "days" ? "date" : "id");

  // 작업 1건을 적용하고, 되돌리는 작업을 돌려줍니다.
  function applyOp(target, op) {
    if (op.type === "replace") { // 되돌리기·백업 불러오기처럼 통째로 바꾸기
      const before = {};
      Object.keys(op.fields).forEach((k) => {
        before[k] = target[k];
        target[k] = JSON.parse(JSON.stringify(op.fields[k]));
      });
      return { type: "replace", fields: before };
    }
    if (op.type === "settings") { // 예산·현금·환율
      const before = {};
      Object.keys(op.fields).forEach((k) => { before[k] = target.settings[k] === undefined ? null : target.settings[k]; });
      Object.assign(target.settings, op.fields);
      return { type: "settings", fields: before };
    }
    const list = target[op.col];
    const key = keyOf(op.col);
    const index = list.findIndex((x) => x[key] === op.id);
    const old = index >= 0 ? list[index] : null;

    if (op.type === "put") {
      if (old) list[index] = { ...op.value };
      else list.splice(op.at === undefined ? list.length : op.at, 0, { ...op.value }); // at: 되돌릴 때 원래 자리
      return old ? { ...op, value: old } : { type: "remove", col: op.col, id: op.id };
    }
    if (!old) return null; // 이미 지워진 항목
    if (op.type === "remove") {
      list.splice(index, 1);
      return { type: "put", col: op.col, id: op.id, value: old, at: index };
    }
    const before = {};
    Object.keys(op.fields).forEach((k) => { before[k] = old[k] === undefined ? null : old[k]; });
    list[index] = { ...old, ...op.fields };
    return { type: "patch", col: op.col, id: op.id, fields: before };
  }

  function saveLocal() {
    try {
      localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
      localStorage.setItem(UPLOAD_KEY, JSON.stringify(uploads));
      localStorage.setItem(STORE_KEY, JSON.stringify(data));
      return true;
    } catch (e) {
      return false;
    }
  }

  function saveAuth() {
    try {
      localStorage.setItem(AUTH_KEY, JSON.stringify(auth));
      return true;
    } catch (e) {
      return false;
    }
  }

  // 작업 여러 건을 한 번에 저장. message를 주면 "되돌리기"가 있는 알림을 띄웁니다.
  function commit(ops, message) {
    const undo = ops.map((op) => applyOp(data, op)).filter(Boolean).reverse();
    if (auth.owner) {
      queue.push(...JSON.parse(JSON.stringify(ops)));
      syncSoon();
    }
    if (!saveLocal()) {
      toast("이 기기에 저장하지 못했어요. 새로고침하면 사라질 수 있어요.");
    } else if (message) {
      toast(message, () => { commit(undo); render(); });
    }
  }

  const stamp = () => ({ updatedBy: me, updatedAt: new Date().toISOString() });
  const newId = (prefix) => prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const findItem = (id) => data.schedule.find((s) => s.id === id);
  const findPlace = (id) => data.places.find((p) => p.id === id);
  const patchRecord = (col, id, fields) => ({ type: "patch", col, id, fields: { ...fields, ...stamp() } });
  // 수정 창에서 실제로 바뀐 칸만 보냅니다. (상대방이 그사이 고친 다른 칸을 덮어쓰지 않게)
  const changedOnly = (before, fields) => Object.fromEntries(Object.entries(fields).filter(([k, v]) => v !== before[k]));
  const patchItem = (id, fields) => patchRecord("schedule", id, fields);
  // 일정을 지우면 붙어 있던 사진도 함께 지웁니다. (되돌리기도 함께 됩니다)
  const removeItem = (id) => [
    ...photosOf("schedule", id).map((p) => ({ type: "remove", col: "photos", id: p.id })),
    { type: "remove", col: "schedule", id }
  ];
  // id 앞부분이 넣은 시각이라, id순으로 놓으면 넣은 순서가 됩니다.
  const photosOf = (col, id) => data.photos
    .filter((p) => p.ownerCol === col && p.ownerId === id)
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  function putItem(fields) {
    const id = newId("s");
    return {
      type: "put", col: "schedule", id,
      value: { date: "", time: "", title: "", placeId: "", status: "미정", memo: "", done: false, ...fields, id, ...stamp() }
    };
  }

  /* ==================== 날짜·시간 ==================== */

  const params = new URLSearchParams(location.search);
  const japanNow = () => new Date(Date.now() + 9 * 3600 * 1000).toISOString(); // 한국과 같은 시간대

  // 주소 끝에 ?today=2030-01-02&now=14:00 을 붙이면 그때인 것처럼 시험해 볼 수 있습니다.
  function today() {
    const test = params.get("today") || "";
    return /^\d{4}-\d{2}-\d{2}$/.test(test) ? test : japanNow().slice(0, 10);
  }
  function nowTime() {
    const test = params.get("now") || "";
    return /^\d{2}:\d{2}$/.test(test) ? test : japanNow().slice(11, 16);
  }

  const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000);

  function dayLabel(date) {
    const [, month, day] = date.split("-");
    return `${Number(month)}/${Number(day)}(${WEEKDAYS[new Date(date).getUTCDay()]})`;
  }

  function ddayText() {
    const { startDate, endDate } = data.trip;
    const now = today();
    if (now < startDate) return `D-${daysBetween(now, startDate)}`;
    if (now > endDate) return "여행 끝";
    return `Day ${daysBetween(startDate, now) + 1}`;
  }

  const toMinutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
  const toTime = (min) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

  function stampText(item) {
    if (!item.updatedAt) return "";
    const person = data.people.find((p) => p.id === item.updatedBy);
    const t = new Date(Date.parse(item.updatedAt) + 9 * 3600 * 1000).toISOString();
    return `${person ? person.name : "누군가"} · ${Number(t.slice(5, 7))}/${Number(t.slice(8, 10))} ${t.slice(11, 16)} 수정`;
  }

  /* ==================== 글자에서 시간·장소 알아내기 ==================== */

  // "18:30 라멘", "저녁 6시 반 라멘 / 메모" → { time, title, memo }
  function parseLine(text) {
    let rest = text.trim().replace(/^[-•*·]\s*/, "");
    let time = "";
    let memo = "";
    const m = rest.match(/^(오전|오후|새벽|아침|점심|저녁|밤)?\s*(\d{1,2})(?::(\d{2})(?!\d)|시(?!간)(?:\s*(\d{1,2})분|\s*(반)(?=\s|$))?)(?:에(?=\s))?\s*(.*)$/);
    if (m) {
      const part = m[1];
      const minute = m[5] ? 30 : Number(m[3] || m[4] || 0);
      let hour = Number(m[2]);
      if (hour === 12 && (part === "오전" || part === "새벽" || part === "밤")) hour = 0;
      else if (hour < 12 && (part === "오후" || part === "저녁" || part === "밤")) hour += 12;
      else if (hour <= 4 && part === "점심") hour += 12;
      if (hour <= 23 && minute <= 59) {
        time = toTime(hour * 60 + minute);
        rest = m[6];
        const until = rest.match(/^[~–-]\s*(\d{1,2}:\d{2})\s*(.*)$/);
        if (until) { memo = `${until[1]}까지`; rest = until[2]; }
      }
    }
    const slash = rest.indexOf(" / ");
    if (slash > 0) {
      memo = [memo, rest.slice(slash + 3).trim()].filter(Boolean).join(" / ");
      rest = rest.slice(0, slash);
    }
    return { time, title: rest.trim(), memo };
  }

  const shortName = (place) => place.name.split("(")[0].trim();

  // 제목에 등록된 장소 이름이 들어 있으면 그 장소 (가장 긴 이름 우선)
  function guessPlace(title) {
    return data.places
      .filter((p) => shortName(p).length >= 2 && title.includes(shortName(p)))
      .sort((a, b) => shortName(b).length - shortName(a).length)[0] || null;
  }

  /* ==================== 화면 만들기 도우미 ==================== */

  // el("p", { class: "memo" }, "내용") → <p class="memo">내용</p>
  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([key, value]) => {
      if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
      else if (value === true) node.setAttribute(key, "");
      else if (value !== false && value != null) node.setAttribute(key, value);
    });
    node.append(...children.flat().filter((c) => c != null && c !== false && c !== ""));
    return node;
  }

  function mapUrl(place) {
    if (/^https?:\/\//.test(place.mapUrl)) return place.mapUrl;
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place.nameJa || place.name)}`;
  }

  // 이 일정 직전에 있던 장소 (그날 첫 장소면 전날 묵은 숙소)
  function placeBefore(item) {
    const items = sortedItems(item.date);
    for (let i = items.findIndex((s) => s.id === item.id) - 1; i >= 0; i -= 1) {
      const place = findPlace(items[i].placeId);
      if (place) return place;
    }
    const day = data.days.findIndex((d) => d.date === item.date);
    return day > 0 ? findPlace(data.days[day - 1].stayPlaceId) : null;
  }

  function routeUrl(from, to) {
    const name = (p) => encodeURIComponent(p.nameJa || p.name);
    return `https://www.google.com/maps/dir/?api=1&origin=${name(from)}&destination=${name(to)}`;
  }

  let toastTimer = 0;
  function toast(message, onUndo) {
    clearTimeout(toastTimer);
    const hide = () => { toastBox.hidden = true; };
    toastBox.replaceChildren(
      el("span", {}, message),
      onUndo ? el("button", { type: "button", onclick: () => { flushMemo(); hide(); onUndo(); } }, "되돌리기") : "");
    toastBox.hidden = false;
    toastTimer = setTimeout(hide, 7000);
  }

  // 상태 고르기 버튼 3개
  function statusPicker(current, keyPrefix, onPick) {
    const buttons = STATUSES.map((s) => el("button", {
      type: "button", "data-key": `${keyPrefix}-${s}`, "aria-pressed": String(s === current),
      class: `pick ${STATUS_CLASS[s]}`,
      onclick: () => {
        buttons.forEach((b, i) => b.setAttribute("aria-pressed", String(STATUSES[i] === s)));
        onPick(s);
      }
    }, s));
    return el("div", { class: "picks", role: "group", "aria-label": "상태" }, buttons);
  }

  /* ==================== 사진 ==================== */

  // 사진 파일은 용량이 커서 localStorage 대신 IndexedDB(브라우저의 큰 저장 공간)에 둡니다.
  // data.photos에는 "어느 일정의 사진인지 + 메모"만 들어갑니다.
  const PHOTO_MAX = 2000; // 긴 쪽 픽셀. 메뉴판 글씨가 읽히는 정도
  const photoCache = new Map(); // id → { blob, url }
  let photoDb = null;

  function openPhotoDb() {
    if (!photoDb) {
      photoDb = new Promise((resolve, reject) => {
        const request = indexedDB.open("trip-photos", 1);
        request.onupgradeneeded = () => request.result.createObjectStore("files");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      photoDb.catch(() => { photoDb = null; });
    }
    return photoDb;
  }

  async function savePhotoFile(id, blob) {
    const db = await openPhotoDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction("files", "readwrite");
      tx.objectStore("files").put(blob, id);
      tx.oncomplete = resolve;
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  }

  async function loadLocalPhoto(id) {
    if (photoCache.has(id)) return photoCache.get(id);
    const db = await openPhotoDb();
    const blob = await new Promise((resolve, reject) => {
      const request = db.transaction("files").objectStore("files").get(id);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    if (!blob) return null;
    if (!photoCache.has(id)) photoCache.set(id, { blob, url: URL.createObjectURL(blob) });
    return photoCache.get(id);
  }

  // 이 기기에 없으면 저장소에서 받아 옵니다.
  const downloads = new Map();
  async function loadPhoto(id) {
    const local = await loadLocalPhoto(id);
    if (local || !auth.token) return local;
    if (!downloads.has(id)) {
      downloads.set(id, (async () => {
        try {
          const file = await api(contentsPath(auth, `photos/${id}.jpg`), { raw: true, timeout: 60000 });
          await savePhotoFile(id, new Blob([await file.arrayBuffer()], { type: "image/jpeg" }));
        } catch (e) {
          if (e.status !== 404) throw e; // 404: 상대방이 아직 올리는 중
        } finally {
          downloads.delete(id);
        }
      })());
    }
    await downloads.get(id);
    return loadLocalPhoto(id);
  }

  // 큰 사진을 줄여서 JPG로 바꿉니다.
  async function shrinkPhoto(file) {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = () => reject(new Error("열 수 없는 사진"));
        img.src = url;
      });
      const scale = Math.min(1, PHOTO_MAX / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.8));
      if (!blob) throw new Error("사진을 줄이지 못함");
      return blob;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function addPhotos(ownerCol, ownerId, files) {
    if (!files.length) return;
    toast(`사진 ${files.length}장 넣는 중…`);
    const ops = [];
    let failed = 0;
    for (const file of files) {
      try {
        const id = newId("f");
        await savePhotoFile(id, await shrinkPhoto(file));
        if (auth.owner) uploads.push(id);
        ops.push({ type: "put", col: "photos", id, value: { id, ownerCol, ownerId, note: "", ...stamp() } });
      } catch (e) {
        failed += 1;
      }
    }
    if (!data[ownerCol].some((x) => x.id === ownerId)) return; // 넣는 사이에 일정이 지워짐
    if (ops.length) {
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
      flushMemo();
      commit(ops, `사진 ${ops.length}장을 넣었어요${failed ? ` (${failed}장은 실패)` : ""}`);
      if (document.activeElement.tagName !== "TEXTAREA" && !viewer.open) render();
      else refreshPhotos(ownerCol, ownerId);
    } else {
      toast("사진을 넣지 못했어요. JPG나 PNG 사진인지 확인해 주세요.");
    }
  }

  function photoThumb(photo, index) {
    const img = el("img", { alt: photo.note || `사진 ${index + 1}` });
    const button = el("button", {
      type: "button", class: "thumb", "data-key": `photo-${photo.id}`, "aria-label": `${photo.note || `사진 ${index + 1}`} 크게 보기`,
      onclick: () => openViewer(photo.id)
    }, img);
    const missing = () => button.replaceChildren("아직 사진을 받지 못했어요");
    loadPhoto(photo.id).then((found) => { if (found) img.src = found.url; else missing(); }, missing);
    return button;
  }

  function photoSection(ownerCol, ownerId, title) {
    const input = el("input", {
      type: "file", accept: "image/*", multiple: true, class: "file-input", "aria-label": `${title} 사진 넣기`,
      onchange: () => {
        const files = [...input.files];
        input.value = "";
        addPhotos(ownerCol, ownerId, files);
      }
    });
    return el("div", { "data-photos": ownerId },
      el("div", { class: "label" }, "사진 (메뉴판, 예약 화면 등)"),
      el("div", { class: "photos" },
        photosOf(ownerCol, ownerId).map(photoThumb),
        el("label", { class: "thumb add-photo" }, input, el("span", {}, "＋"), "사진 넣기")));
  }

  // 메모를 쓰는 중이면 화면 전체 대신 사진 부분만 새로 그립니다.
  function refreshPhotos(ownerCol, ownerId) {
    const box = app.querySelector(`[data-photos="${CSS.escape(ownerId)}"]`);
    if (box) box.replaceWith(photoSection(ownerCol, ownerId, ""));
  }

  /* ---------- 사진 크게 보기 ---------- */

  let saveViewerNote = () => {};

  function openViewer(id) {
    flushMemo();
    const photo = data.photos.find((p) => p.id === id);
    if (!photo) return;
    const group = photosOf(photo.ownerCol, photo.ownerId);
    const index = group.findIndex((p) => p.id === id);
    const move = (step) => { saveViewerNote(); openViewer(group[(index + step + group.length) % group.length].id); };

    const img = el("img", { alt: photo.note || `사진 ${index + 1}` });
    const stage = el("div", { class: "stage" }, img);
    img.addEventListener("click", (e) => {
      // 누른 곳을 중심으로 확대
      const box = img.getBoundingClientRect();
      const x = (e.clientX - box.left) / box.width;
      const y = (e.clientY - box.top) / box.height;
      if (stage.classList.toggle("zoom")) {
        stage.scrollLeft = img.offsetWidth * x - stage.clientWidth / 2;
        stage.scrollTop = img.offsetHeight * y - stage.clientHeight / 2;
      }
    });

    const note = el("textarea", { rows: 2, "aria-label": "사진 메모", placeholder: "메뉴 번역, 먹고 싶은 것…" }, photo.note);
    saveViewerNote = () => {
      const now = data.photos.find((p) => p.id === id);
      if (now && now.note !== note.value) {
        commit([{ type: "patch", col: "photos", id, fields: { note: note.value, ...stamp() } }]);
      }
    };
    note.addEventListener("change", () => saveViewerNote());

    // 휴대폰이면 사진을 번역 앱으로 보내고, 공유가 안 되는 기기에서는 구글 번역의 이미지 화면을 엽니다.
    const translate = el("span", { class: "translate" });
    loadPhoto(id).then((found) => {
      if (!found) { stage.replaceChildren("아직 사진을 받지 못했어요"); return; }
      img.src = found.url;
      const file = new File([found.blob], "menu.jpg", { type: "image/jpeg" });
      const canShare = navigator.canShare && navigator.canShare({ files: [file] });
      translate.replaceChildren(canShare
        ? el("button", {
            type: "button", class: "btn",
            onclick: () => navigator.share({ files: [file] }).catch((e) => {
              if (e.name !== "AbortError") note.placeholder = "사진을 보내지 못했어요. 사진을 캡처해서 번역 앱에서 열어 주세요.";
            })
          }, "🌐 번역 앱으로 보내기")
        : el("a", {
            class: "btn", target: "_blank", rel: "noopener", href: "https://translate.google.com/?sl=ja&tl=ko&op=images"
          }, "🌐 구글 번역 열기"));
    }, () => stage.replaceChildren("사진을 불러오지 못했어요"));

    viewer.replaceChildren(
      el("div", { class: "viewer-head" },
        el("span", {}, `${index + 1} / ${group.length}`),
        group.length > 1 && el("button", { type: "button", class: "icon", "aria-label": "이전 사진", onclick: () => move(-1) }, "◀"),
        group.length > 1 && el("button", { type: "button", class: "icon", "aria-label": "다음 사진", onclick: () => move(1) }, "▶"),
        el("button", { type: "button", class: "icon", "aria-label": "닫기", onclick: () => viewer.close() }, "✕")),
      stage,
      el("div", { class: "viewer-foot" },
        note,
        el("div", { class: "actions" },
          translate,
          el("button", {
            type: "button", class: "btn danger",
            onclick: () => {
              if (!confirm("이 사진을 삭제할까요?")) return;
              commit([{ type: "remove", col: "photos", id }], "사진을 삭제했어요");
              viewer.close();
            }
          }, "삭제"))));
    if (!viewer.open) viewer.showModal();
  }

  viewer.addEventListener("close", () => {
    saveViewerNote();
    saveViewerNote = () => {};
    viewer.replaceChildren();
    render();
  });

  // PC에서는 일정을 펼친 뒤 Ctrl+V로 캡처한 사진을 바로 붙여 넣을 수 있습니다.
  document.addEventListener("paste", (e) => {
    const files = [...(e.clipboardData ? e.clipboardData.files : [])].filter((f) => f.type.startsWith("image/"));
    if (!files.length || !view.openId || sheet.open || viewer.open) return;
    e.preventDefault();
    addPhotos(view.tab === "places" ? "places" : "schedule", view.openId, files);
  });

  /* ==================== 일정 카드 ==================== */

  // 메모는 입력을 멈추면 자동 저장. 화면이 바뀌기 전에는 flushMemo로 바로 저장합니다.
  let pendingMemo = null;
  let memoTimer = 0;
  function flushMemo() {
    clearTimeout(memoTimer);
    if (!pendingMemo) return;
    const { col, id, text, note } = pendingMemo;
    pendingMemo = null;
    note.textContent = "";
    const record = data[col].find((x) => x.id === id);
    if (!record || record.memo === text) return;
    commit([patchRecord(col, id, { memo: text })]);
    note.textContent = "저장됨";
  }

  function memoEditor(col, item) {
    const note = el("span", { class: "note", "aria-live": "polite" });
    const area = el("textarea", {
      rows: 3, "data-key": `memo-${item.id}`, "aria-label": `${item.title || item.name} 메모`,
      placeholder: col === "places" ? "영업시간, 휴무일, 전화번호…" : "예약번호, 먹고 싶은 메뉴, 준비물…",
      oninput: () => {
        grow();
        note.textContent = "입력 중…";
        pendingMemo = { col, id: item.id, text: area.value, note };
        clearTimeout(memoTimer);
        memoTimer = setTimeout(flushMemo, 900);
      },
      onblur: flushMemo
    }, item.memo);
    function grow() {
      area.style.height = "auto";
      area.style.height = `${area.scrollHeight + 2}px`;
    }
    requestAnimationFrame(grow);
    return el("div", {}, el("div", { class: "label" }, "메모", note), area);
  }

  function shiftTime(item, minutes, withLater) {
    const day = sortedItems(item.date).filter((s) => s.time);
    const targets = withLater ? day.slice(day.findIndex((s) => s.id === item.id)) : [item];
    const moved = targets.map((s) => ({ id: s.id, min: toMinutes(s.time) + minutes }));
    if (moved.some((s) => s.min < 0 || s.min >= 1440)) {
      toast("자정을 넘어가는 일정이 있어서 옮기지 않았어요.");
      return;
    }
    const amount = `${Math.abs(minutes)}분 ${minutes > 0 ? "늦췄어요" : "당겼어요"}`;
    commit(moved.map((s) => patchItem(s.id, { time: toTime(s.min) })),
      moved.length > 1 ? `일정 ${moved.length}개를 ${amount}` : amount);
    render();
  }

  function detailPanel(item) {
    // 방금 쓴 메모까지 저장한 뒤, 항상 최신 내용으로 동작합니다.
    const act = (label, key, action, cls) => el("button", {
      type: "button", class: `btn ${cls || ""}`, "data-key": `${key}-${item.id}`,
      onclick: () => {
        flushMemo();
        const latest = findItem(item.id);
        if (latest) action(latest);
      }
    }, label);

    const shift = item.date && item.time && el("div", {},
      el("div", { class: "label" }, "시간"),
      el("div", { class: "shift" }, [-30, -10, 10, 30].map((m) =>
        act(`${m > 0 ? "+" : "−"}${Math.abs(m)}분`, `shift${m}`, (s) => shiftTime(s, m, view.withLater)))),
      el("label", { class: "inline-check" },
        el("input", {
          type: "checkbox", checked: view.withLater, "data-key": `later-${item.id}`,
          onchange: (e) => { view.withLater = e.target.checked; }
        }), "이 뒤의 일정도 같이 옮기기"));

    const moveTo = (date, label) => act(label, `move-${date}`, (s) => {
      commit([patchItem(s.id, date ? { date } : { date, done: false })],
        date ? `${dayLabel(date)}로 옮겼어요` : "보관함으로 옮겼어요");
      render();
      if (date === view.date) showItem(s.id);
    });
    const days = el("div", {},
      el("div", { class: "label" }, item.date ? "다른 날로" : "언제 할까요? 날짜를 누르면 바로 들어가요"),
      el("div", { class: "shift" }, data.days.filter((d) => d.date !== item.date).map((d) => moveTo(d.date, dayLabel(d.date))),
        item.date && moveTo("", "보관함")));

    const place = findPlace(item.placeId);
    const before = place && item.date && placeBefore(item);

    return el("div", { class: "panel" },
      memoEditor("schedule", item),
      place && placeInfo(place),
      photoSection("schedule", item.id, item.title),
      el("div", {},
        el("div", { class: "label" }, "상태"),
        statusPicker(item.status, `st-${item.id}`, (status) => {
          flushMemo();
          commit([patchItem(item.id, { status })]);
          render();
        })),
      item.date
        ? el("details", { class: "move", open: view.moveOpen, ontoggle: (e) => { view.moveOpen = e.target.open; } },
            el("summary", { "data-key": `movebox-${item.id}` }, "시간·날짜 옮기기"), shift, days)
        : days,
      before && before.id !== place.id && el("a", {
        class: "btn route", href: routeUrl(before, place), target: "_blank", rel: "noopener"
      }, `🧭 ${shortName(before)}에서 가는 길`),
      el("div", { class: "actions" },
        act("✏️ 수정", "edit", (s) => openItemSheet(s)),
        item.date && act("💴 지출 적기", "spend", (s) => openExpenseSheet(null, {
          date: s.date, memo: s.title, category: place ? SPEND_OF_PLACE[place.category] : "기타"
        })),
        act("복제", "copy", (s) => {
          commit([putItem({ ...s, done: false })], "똑같은 일정을 하나 더 만들었어요");
          render();
        }),
        act("삭제", "del", (s) => {
          if (!confirm(`"${s.title}" 일정을 삭제할까요?`)) return;
          commit(removeItem(s.id), "삭제했어요");
          render();
        }, "danger")),
      stampText(item) && el("p", { class: "stamp" }, stampText(item)));
  }

  function itemCard(item, isNext) {
    const place = findPlace(item.placeId);
    const open = view.openId === item.id;
    const photoCount = photosOf("schedule", item.id).length;
    return el("li", { class: `item${item.done ? " done" : ""}${isNext ? " next" : ""}`, "data-id": item.id },
      el("div", { class: "row" },
        item.date
          ? el("label", { class: "check" }, el("input", {
              type: "checkbox", checked: item.done, "data-key": `done-${item.id}`, "aria-label": `${item.title} 완료`,
              onchange: (e) => {
                flushMemo();
                commit([patchItem(item.id, { done: e.target.checked })]);
                render();
              }
            }))
          : el("span", { class: "check", "aria-hidden": "true" }, "💡"),
        el("button", {
          type: "button", class: "open", "aria-expanded": String(open), "data-key": `open-${item.id}`,
          onclick: () => { view.openId = open ? null : item.id; render(); }
        },
          el("span", { class: "item-head" },
            el("span", { class: item.time ? "time" : "time none" }, item.time || "시간 미정"),
            el("span", { class: `status ${STATUS_CLASS[item.status] || "status-maybe"}` }, item.status),
            isNext && el("span", { class: "next-tag" }, "다음 일정")),
          el("span", { class: "title" }, item.title),
          !open && el("span", { class: item.memo ? "memo" : "memo hint" }, item.memo || (photoCount ? "" : "눌러서 메모·사진 넣기")),
          !open && photoCount > 0 && el("span", { class: "memo" }, `🖼️ 사진 ${photoCount}장`)),
        place && el("a", {
          class: "map", href: mapUrl(place), target: "_blank", rel: "noopener", "aria-label": `${place.name} 지도 열기`
        }, el("span", { "aria-hidden": "true" }, "📍"), "지도")),
      open && detailPanel(item));
  }

  /* ==================== 일정 탭 ==================== */

  // 시간순, 시간 미정은 맨 뒤
  function sortedItems(date) {
    return data.schedule
      .filter((s) => s.date === date)
      .sort((a, b) => (a.time || "99:99").localeCompare(b.time || "99:99"));
  }

  function nextItemId(items) {
    if (view.date !== today()) return null;
    const next = items.find((s) => !s.done && s.time && s.time >= nowTime());
    return next ? next.id : null;
  }

  function timeline(items) {
    const nextId = nextItemId(items);
    const rows = [];
    items.forEach((item, i) => {
      rows.push(itemCard(item, item.id === nextId));
      const after = items[i + 1];
      if (!item.time || !after || !after.time) return;
      const gap = toMinutes(after.time) - toMinutes(item.time);
      if (gap < 60) return;
      const middle = Math.round((toMinutes(item.time) + gap / 2) / 10) * 10;
      rows.push(el("li", { class: "gap" }, el("button", {
        type: "button", "data-key": `gap-${item.id}`,
        onclick: () => openItemSheet(null, { date: view.date, time: toTime(middle) })
      }, `＋ ${item.time} ~ ${after.time} 사이에 추가`)));
    });
    return el("ol", { class: "timeline" }, rows);
  }

  function dayButtons() {
    const pick = (key, label, pressed, onclick, ...text) => el("button", {
      type: "button", class: "day", "data-key": key, "aria-label": label, "aria-pressed": String(pressed), onclick
    }, ...text);
    return el("div", { class: "days" },
      pick("day-all", "4일 전체 보기", view.all, () => { view.all = true; view.openId = null; render(); window.scrollTo(0, 0); }, "전체"),
      data.days.map((d) => pick(`day-${d.date}`, dayLabel(d.date), !view.all && d.date === view.date, () => {
        view.all = false;
        view.date = d.date;
        view.openId = null;
        render();
        scrollToStart();
      }, el("span", {}, dayLabel(d.date).slice(0, -3)), el("small", {}, dayLabel(d.date).slice(-3)))));
  }

  // 일정 탭에서 이 일정을 펼쳐 보여줍니다.
  function goToItem(item) {
    view.tab = "schedule";
    view.all = false;
    if (item.date) view.date = item.date;
    view.openId = item.id;
    render();
    showItem(item.id);
  }

  // 전체 보기의 한 줄. 누르면 그 날짜로 가서 펼칩니다.
  function overviewLine(item) {
    const photos = photosOf("schedule", item.id).length;
    return el("li", {}, el("button", {
      type: "button", class: `line${item.done ? " done" : ""}`, "data-id": item.id, "data-key": `line-${item.id}`,
      onclick: () => goToItem(item)
    },
      el("span", { class: "line-time" }, item.time || (item.date ? "미정" : "💡")),
      el("span", { class: "line-title" }, item.title, photos > 0 && " 🖼️"),
      item.status !== "확정" && el("span", { class: `status ${STATUS_CLASS[item.status] || "status-maybe"}` }, item.status)));
  }

  function overview() {
    const needs = (s) => s.status !== "확정" && !s.done;
    const total = data.schedule.filter((s) => s.date && needs(s)).length;
    const filter = (todoOnly, label) => el("button", {
      type: "button", class: "btn", "data-key": `filter-${todoOnly}`, "aria-pressed": String(view.todoOnly === todoOnly),
      onclick: () => { view.todoOnly = todoOnly; render(); }
    }, label);
    const block = (date, title) => {
      const items = sortedItems(date).filter((s) => !view.todoOnly || needs(s));
      return el("section", { class: "overview-day" },
        el("div", { class: "day-title" },
          el("h2", {}, title),
          el("button", {
            type: "button", class: "icon", "data-key": `plus-${date}`, "aria-label": `${title}에 추가`,
            onclick: () => openItemSheet(null, { date })
          }, "＋")),
        items.length
          ? el("ol", { class: "lines" }, items.map(overviewLine))
          : el("p", { class: "sub" }, view.todoOnly ? "정할 것이 없어요." : "아직 비어 있어요."));
    };
    return [
      dayButtons(),
      el("div", { class: "filters", role: "group", "aria-label": "보기" },
        filter(false, "모든 일정"), filter(true, `정할 것만 ${total}개`)),
      data.days.map((d) => block(d.date, `${dayLabel(d.date)} ${d.title}`)),
      block("", "💡 보관함")
    ].flat();
  }

  function scheduleView() {
    if (view.all) return overview();
    const day = data.days.find((d) => d.date === view.date);
    const stay = findPlace(day.stayPlaceId);
    const items = sortedItems(day.date);
    const ideas = sortedItems("");
    const todo = items.filter((s) => s.status !== "확정" && !s.done).length;

    return [
      dayButtons(),

      el("section", { class: "day-info" },
        el("div", { class: "day-title" },
          el("h2", {}, day.title || dayLabel(day.date)),
          el("button", { type: "button", class: "icon", "data-key": "day-edit", "aria-label": "날짜 제목과 숙소 수정", onclick: openDaySheet }, "✏️")),
        data.flights.filter((f) => f.date === day.date).map((f) =>
          el("p", {}, `✈️ ${f.from} ${f.departs} → ${f.to} ${f.arrives}`)),
        stay && el("p", {}, `🏨 ${stay.name}`),
        el("p", {}, `일정 ${items.length}개`, todo > 0 && el("strong", { class: "todo" }, ` · 정할 것 ${todo}개`))),

      items.length
        ? timeline(items)
        : el("p", { class: "empty" }, "아직 일정이 없어요. 아래 ‘＋ 일정 추가’를 눌러 보세요."),
      el("button", { type: "button", class: "btn wide", "data-key": "bulk", onclick: openBulkSheet }, "📋 여러 일정 한꺼번에 넣기"),

      el("section", { class: "ideas" },
        el("h2", {}, `💡 보관함 ${ideas.length}개`),
        el("p", { class: "sub" }, "날짜는 안 정했지만 하고 싶은 것을 모아 두는 곳이에요. 어느 날짜에서나 보여요."),
        ideas.length > 0 && el("ol", { class: "timeline" }, ideas.map((s) => itemCard(s, false))),
        el("button", {
          type: "button", class: "btn wide", "data-key": "idea-add", onclick: () => openItemSheet(null, { date: "" })
        }, "＋ 보관함에 담기"))
    ];
  }

  /* ==================== 장소 탭 ==================== */

  const CATEGORY_ICON = { "숙소": "🏨", "식당": "🍽️", "카페": "☕", "관광": "🎄", "교통": "🚃" };
  const MAP_URL_ERROR = "구글맵 링크를 찾지 못했어요. https:// 로 시작하는 주소를 붙여 넣어 주세요.";

  // 구글맵 공유 글("가게 이름 https://…")에서 주소만 꺼냅니다. 비었으면 "", 주소가 없으면 null
  function readMapUrl(text) {
    if (!text.trim()) return "";
    const found = text.match(/https?:\/\/\S+/);
    return found ? found[0] : null;
  }

  // 메모에 적힌 일본 전화번호. 한국 휴대폰으로도 걸리도록 +81로 바꿉니다.
  function phoneOf(place) {
    const found = (place.memo || "").match(/(?:^|[^\d-])(0\d{1,4}-\d{1,4}-\d{3,4})(?![\d-])/);
    return found ? found[1] : "";
  }
  function phoneButton(place) {
    const phone = phoneOf(place);
    return phone && el("a", { class: "btn", href: `tel:+81${phone.replace(/-/g, "").slice(1)}` }, `📞 ${phone}`);
  }

  const visitsOf = (place) => data.schedule
    .filter((s) => s.placeId === place.id)
    .sort((a, b) => `${a.date || "9"}${a.time || "99"}`.localeCompare(`${b.date || "9"}${b.time || "99"}`));
  const visitLabel = (s) => (s.date ? `${dayLabel(s.date)} ${s.time || "시간 미정"}` : "💡 보관함");

  // 일정 카드 안에 보여주는 연결된 장소 정보
  function placeInfo(place) {
    const photos = photosOf("places", place.id);
    if (!place.memo && !photos.length) return null;
    return el("div", { class: "place-info" },
      el("strong", {}, `📍 ${shortName(place)}`),
      place.memo && el("p", {}, place.memo),
      photos.length > 0 && el("div", { class: "photos" }, photos.map(photoThumb)),
      phoneButton(place));
  }

  function removePlace(place) {
    const visits = visitsOf(place);
    const stays = data.days.filter((d) => d.stayPlaceId === place.id);
    const warning = visits.length || stays.length
      ? "\n\n연결된 일정은 남고, 일정과 숙소 표시에서 장소 연결만 풀려요." : "";
    if (!confirm(`"${place.name}" 장소를 삭제할까요?${warning}`)) return;
    commit([
      ...visits.map((s) => patchItem(s.id, { placeId: "" })),
      ...stays.map((d) => ({ type: "patch", col: "days", id: d.date, fields: { stayPlaceId: "" } })),
      ...photosOf("places", place.id).map((p) => ({ type: "remove", col: "photos", id: p.id })),
      { type: "remove", col: "places", id: place.id }
    ], "장소를 삭제했어요");
    view.openId = null;
    render();
  }

  function placePanel(place) {
    const visits = visitsOf(place);
    const act = (label, key, action, cls) => el("button", {
      type: "button", class: `btn ${cls || ""}`, "data-key": `${key}-${place.id}`,
      onclick: () => {
        flushMemo();
        const latest = findPlace(place.id);
        if (latest) action(latest);
      }
    }, label);
    return el("div", { class: "panel" },
      memoEditor("places", place),
      photoSection("places", place.id, place.name),
      visits.length > 0 && el("div", {},
        el("div", { class: "label" }, "이 장소가 들어간 일정"),
        el("ol", { class: "lines" }, visits.map((s) => el("li", {},
          el("button", { type: "button", class: "line", "data-key": `visit-${s.id}`, onclick: () => goToItem(s) },
            el("span", { class: "visit-time" }, visitLabel(s)),
            el("span", { class: "line-title" }, s.title)))))),
      act("📅 일정에 넣기", "plan", (p) => openItemSheet(null, { title: shortName(p), placeId: p.id }), "primary"),
      el("div", { class: "actions" },
        phoneButton(place),
        act("✏️ 수정", "pedit", openPlaceSheet),
        act("삭제", "pdel", removePlace, "danger")),
      stampText(place) && el("p", { class: "stamp" }, stampText(place)));
  }

  function placeCard(place) {
    const open = view.openId === place.id;
    const visits = visitsOf(place);
    const photoCount = photosOf("places", place.id).length;
    return el("li", { class: "item", "data-id": place.id },
      el("div", { class: "row place-row" },
        el("button", {
          type: "button", class: "open", "aria-expanded": String(open), "data-key": `popen-${place.id}`,
          onclick: () => { view.openId = open ? null : place.id; render(); }
        },
          el("span", { class: "title" }, place.name),
          place.nameJa && el("span", { class: "name-ja", lang: "ja" }, place.nameJa),
          !open && place.memo && el("span", { class: "memo" }, place.memo),
          !open && el("span", { class: visits.length ? "visits" : "visits none" },
            visits.length ? `📅 ${visits.map(visitLabel).join(", ")}` : "아직 일정에 없음",
            photoCount > 0 && ` · 🖼️ 사진 ${photoCount}장`)),
        el("a", {
          class: "map", href: mapUrl(place), target: "_blank", rel: "noopener", "aria-label": `${place.name} 지도 열기`
        }, el("span", { "aria-hidden": "true" }, "📍"), "지도")),
      open && placePanel(place));
  }

  function placesView() {
    const pick = (category, ...text) => el("button", {
      type: "button", class: "day", "data-key": `cat-${category}`, "aria-pressed": String(view.category === category),
      onclick: () => { view.category = category; view.openId = null; render(); window.scrollTo(0, 0); }
    }, ...text);
    const shown = CATEGORIES.filter((c) => !view.category || c === view.category);
    return [
      el("div", { class: "days kinds", role: "group", "aria-label": "장소 종류" },
        pick("", "전체"),
        CATEGORIES.map((c) => pick(c, el("span", { "aria-hidden": "true" }, CATEGORY_ICON[c]), el("small", {}, c)))),
      ...shown.map((c) => {
        const places = data.places.filter((p) => p.category === c);
        return el("section", { class: "overview-day" },
          el("h2", {}, `${CATEGORY_ICON[c]} ${c} ${places.length}곳`),
          places.length
            ? el("ol", { class: "timeline places" }, places.map(placeCard))
            : el("p", { class: "sub" }, "아직 등록한 장소가 없어요."));
      })
    ];
  }

  // place가 있으면 수정, 없으면 추가
  function openPlaceSheet(place) {
    const start = place || { name: "", category: view.category || "식당", nameJa: "", mapUrl: "", memo: "" };
    const name = el("input", { type: "text", autocomplete: "off", value: start.name, placeholder: "예: 아침시장" });
    const category = el("select", {}, CATEGORIES.map((c) => el("option", { value: c }, `${CATEGORY_ICON[c]} ${c}`)));
    category.value = start.category;
    const url = el("input", { type: "text", inputmode: "url", autocomplete: "off", value: start.mapUrl, placeholder: "https://maps.app.goo.gl/…" });
    const nameJa = el("input", { type: "text", autocomplete: "off", lang: "ja", value: start.nameJa, placeholder: "예: 朝市" });
    const memo = el("textarea", { rows: 3, placeholder: "영업시간, 휴무일, 전화번호…" }, start.memo);
    const error = el("p", { class: "error", role: "alert" });

    openSheet(place ? "장소 수정" : "장소 추가", [
      error,
      field("이름", name),
      field("종류", category),
      field("구글맵 링크 (구글맵에서 공유 → 복사한 글을 그대로 붙여도 돼요)", url),
      field("일본어 이름 (링크가 없으면 이 이름으로 지도를 찾아요)", nameJa),
      field("메모 (전화번호를 적으면 전화 버튼이 생겨요)", memo)
    ], [el("button", { type: "submit", class: "btn primary" }, "저장")], () => {
      const fields = {
        name: name.value.trim(), category: category.value, nameJa: nameJa.value.trim(),
        mapUrl: readMapUrl(url.value), memo: memo.value.trim()
      };
      if (!fields.name || fields.mapUrl === null) {
        error.textContent = fields.name ? MAP_URL_ERROR : "장소 이름을 적어 주세요.";
        sheet.scrollTop = 0;
        (fields.name ? url : name).focus();
        return;
      }
      const id = place ? place.id : newId("p");
      commit([place
        ? patchRecord("places", id, changedOnly(place, fields))
        : { type: "put", col: "places", id, value: { id, ...fields, ...stamp() } }],
      place ? "수정했어요" : `“${fields.name}” 추가했어요`);
      if (view.category && view.category !== fields.category) view.category = "";
      closeSheet();
      render();
      showItem(id);
    });
    if (!place) name.focus();
  }

  /* ==================== 지출 탭 ==================== */

  const SPEND_ICON = { "식비": "🍜", "교통": "🚃", "관광·입장료": "🎟️", "쇼핑·기념품": "🛍️", "숙박": "🏨", "기타": "📦" };
  const SPENDS = Object.keys(SPEND_ICON);
  const PAYS = ["현금", "카드"];
  // 장소 종류 → 지출 항목 (일정에서 바로 지출을 적을 때 사용)
  const SPEND_OF_PLACE = { "숙소": "숙박", "식당": "식비", "카페": "식비", "관광": "관광·입장료", "교통": "교통" };

  const yen = (n) => `¥${Math.round(n).toLocaleString("ko-KR")}`;
  const won = (n) => `약 ${Math.round((n * data.settings.krwPer100Jpy) / 100).toLocaleString("ko-KR")}원`;
  const sumOf = (list) => list.reduce((total, x) => total + x.amount, 0);

  // "둘 다"로 적은 지출은 사람 수만큼 똑같이 나눕니다. 1엔이 남으면 첫 번째 사람 몫에 더합니다.
  const BOTH = "both";
  function shareOf(amount, payer, personId) {
    if (payer !== BOTH) return payer === personId ? amount : 0;
    const count = data.people.length;
    const index = data.people.findIndex((p) => p.id === personId);
    return Math.floor(amount / count) + (index < amount % count ? 1 : 0);
  }
  const shareText = (amount) => data.people.map((p) => `${p.name} ${yen(shareOf(amount, BOTH, p.id))}`).join(" · ");
  const personSum = (list, person) => list.reduce((total, x) => total + shareOf(x.amount, x.payer, person.id), 0);

  // 쉼표·전각 숫자가 섞여 있어도 숫자만 읽습니다.
  const readNumber = (text) => Number(text.normalize("NFKC").replace(/[^\d.]/g, "")) || 0;

  // 입력하는 동안 쉼표를 찍어 주는 엔화 입력칸
  function yenInput(value, oninput) {
    const input = el("input", {
      type: "text", inputmode: "numeric", autocomplete: "off", maxlength: 11, placeholder: "0",
      value: value ? value.toLocaleString("ko-KR") : "",
      oninput: () => {
        const atEnd = input.selectionStart === input.value.length;
        const digits = input.value.normalize("NFKC").replace(/\D/g, "").slice(0, 8);
        if (atEnd) input.value = digits ? Number(digits).toLocaleString("ko-KR") : "";
        if (oninput) oninput(readNumber(input.value));
      }
    });
    return input;
  }

  // 여러 개 중 하나 고르기 버튼
  function choice(options, current, label, onPick) {
    const buttons = options.map(([value, text]) => el("button", {
      type: "button", class: "btn", "aria-pressed": String(value === current),
      onclick: () => {
        buttons.forEach((b, i) => b.setAttribute("aria-pressed", String(options[i][0] === value)));
        onPick(value);
      }
    }, text));
    return el("div", {}, el("div", { class: "label" }, label),
      el("div", { class: options.length === 3 ? "choice three" : "choice", role: "group", "aria-label": label }, buttons));
  }

  // 예산과 현금은 사람마다 따로 (settings의 budget_p1, cash_p1 …)
  function personTile(person) {
    const spent = personSum(data.expenses, person);
    const cashSpent = personSum(data.expenses.filter((x) => x.pay === "현금"), person);
    const left = (label, limit, used, overText) => limit > 0 && el("span", { class: "left" },
      el("span", {}, label),
      el("strong", { class: used > limit ? "over" : "" },
        used > limit ? `${yen(used - limit)} ${overText}` : yen(limit - used)));
    return el("div", { class: "tile" },
      el("span", { class: "label" }, `${person.name} 쓴 돈`),
      el("strong", {}, yen(spent)),
      el("span", { class: "sub" }, won(spent)),
      left("남은 예산", data.settings[`budget_${person.id}`] || 0, spent, "초과"),
      left("남은 현금", data.settings[`cash_${person.id}`] || 0, cashSpent, "부족"));
  }

  function spendSummary() {
    const total = sumOf(data.expenses);
    return el("section", { class: "spend-top" },
      el("div", { class: "label" }, "둘이 쓴 돈 모두"),
      el("p", { class: "hero" }, yen(total)),
      el("p", { class: "sub" }, won(total)),
      el("div", { class: "tiles" }, data.people.map(personTile)),
      el("button", { type: "button", class: "btn wide", "data-key": "money", onclick: openMoneySheet }, "⚙️ 예산·현금·환율 정하기"));
  }

  // 한 가지 색 가로 막대. 값은 글자로도 모두 보여줍니다.
  function bars(title, rows) {
    const max = Math.max(...rows.map((r) => r.amount));
    return el("section", { class: "card-box" },
      el("h2", {}, title),
      el("ul", { class: "bars" }, rows.map((r) => el("li", {},
        el("div", { class: "bar-text" }, el("span", {}, r.label), el("strong", {}, yen(r.amount))),
        el("div", { class: "bar", "aria-hidden": "true" }, el("span", { style: `width:${(r.amount / max) * 100}%` }))))));
  }

  function payBox() {
    return el("section", { class: "card-box" },
      el("h2", {}, "결제수단별"),
      el("div", { class: "tiles" }, PAYS.map((p) => el("div", { class: "tile" },
        el("span", { class: "label" }, p === "현금" ? "💴 현금" : "💳 카드"),
        el("strong", {}, yen(sumOf(data.expenses.filter((x) => x.pay === p))))))));
  }

  function expenseLine(x) {
    const person = data.people.find((p) => p.id === x.payer);
    const payer = x.payer === BOTH ? `둘 다 (${shareText(x.amount)})` : person ? person.name : "?";
    return el("li", {}, el("button", {
      type: "button", class: "line", "data-id": x.id, "data-key": `spend-${x.id}`, onclick: () => openExpenseSheet(x)
    },
      el("span", { "aria-hidden": "true" }, SPEND_ICON[x.category] || "📦"),
      el("span", { class: "line-title" }, x.memo || x.category,
        el("small", {}, `${x.memo ? `${x.category} · ` : ""}${x.pay} · ${payer}`)),
      el("strong", {}, yen(x.amount))));
  }

  function expensesView() {
    if (!data.expenses.length) {
      return [spendSummary(), el("p", { class: "empty" }, "아직 지출이 없어요. 아래 ‘＋ 지출 추가’로 적어 보세요.")];
    }
    const dates = [...new Set(data.expenses.map((x) => x.date))].sort();
    const onDate = (d) => data.expenses.filter((x) => x.date === d);
    const spends = SPENDS
      .map((c) => ({ label: `${SPEND_ICON[c]} ${c}`, amount: sumOf(data.expenses.filter((x) => x.category === c)) }))
      .filter((r) => r.amount > 0)
      .sort((a, b) => b.amount - a.amount);
    return [
      spendSummary(),
      // 최근 날짜, 최근에 적은 것부터
      ...[...dates].reverse().map((d) => el("section", { class: "overview-day" },
        el("div", { class: "day-title" }, el("h2", {}, dayLabel(d)), el("strong", {}, yen(sumOf(onDate(d))))),
        el("ol", { class: "lines" }, onDate(d).sort((a, b) => (a.id < b.id ? 1 : -1)).map(expenseLine)))),
      bars("항목별", spends),
      bars("날짜별", dates.map((d) => ({ label: dayLabel(d), amount: sumOf(onDate(d)) }))),
      payBox()
    ];
  }

  // expense가 있으면 수정, 없으면 추가 (preset: 일정에서 넘어온 날짜·항목·메모)
  function openExpenseSheet(expense, preset) {
    const mine = data.expenses.filter((x) => x.payer === me).sort((a, b) => (a.id < b.id ? 1 : -1))[0];
    const start = expense || { date: today(), amount: 0, category: "식비", memo: "", pay: mine ? mine.pay : "현금", payer: me, ...preset };
    let { category, pay, payer } = start;

    const converted = el("p", { class: "sub", "aria-live": "polite" });
    const shares = el("p", { class: "sub", "aria-live": "polite" });
    const showWon = (n) => {
      converted.textContent = n ? won(n) : `100엔 = ${data.settings.krwPer100Jpy}원으로 계산해요`;
      shares.textContent = payer === BOTH ? (n ? `반씩 적혀요: ${shareText(n)}` : "금액을 반씩 나눠서 적어요") : "";
    };
    const amount = yenInput(start.amount, showWon);
    amount.classList.add("amount");
    showWon(start.amount);
    const date = el("input", { type: "date", value: start.date });
    const memo = el("input", { type: "text", autocomplete: "off", value: start.memo, placeholder: "예: 라멘집 저녁" });
    const error = el("p", { class: "error", role: "alert" });

    function save(addMore) {
      const n = readNumber(amount.value);
      if (!n || !date.value) {
        error.textContent = n ? "날짜를 골라 주세요." : "금액을 적어 주세요.";
        (n ? date : amount).focus();
        return;
      }
      const id = expense ? expense.id : newId("x");
      const fields = { date: date.value, amount: n, category, memo: memo.value.trim(), pay, payer };
      commit([expense
        ? patchRecord("expenses", id, changedOnly(expense, fields))
        : { type: "put", col: "expenses", id, value: { id, ...fields, ...stamp() } }],
      expense ? "수정했어요" : `${yen(n)} 적었어요`);
      render();
      if (addMore) {
        openExpenseSheet(null, { date: fields.date });
        document.getElementById("sheet-note").textContent = `✓ ${yen(n)} 적었어요. 이어서 적어 주세요.`;
        return;
      }
      closeSheet();
      showItem(id);
    }

    openSheet(expense ? "지출 수정" : "지출 추가", [
      el("p", { class: "ok-note", id: "sheet-note", "aria-live": "polite" }),
      error,
      field("금액 (엔)", amount),
      converted,
      choice(SPENDS.map((c) => [c, `${SPEND_ICON[c]} ${c}`]), category, "항목", (v) => { category = v; }),
      choice([["현금", "💴 현금"], ["카드", "💳 카드"]], pay, "결제수단", (v) => { pay = v; }),
      choice([...data.people.map((p) => [p.id, p.name]), [BOTH, "둘 다 반반"]], payer, "낸 사람", (v) => {
        payer = v;
        showWon(readNumber(amount.value));
      }),
      shares,
      field("메모 (선택)", memo),
      field("날짜", date),
      expense && el("p", { class: "stamp" }, stampText(expense))
    ], [
      expense
        ? el("button", {
            type: "button", class: "btn danger",
            onclick: () => {
              if (!confirm(`${yen(expense.amount)} 지출을 삭제할까요?`)) return;
              commit([{ type: "remove", col: "expenses", id: expense.id }], "지출을 삭제했어요");
              closeSheet();
              render();
            }
          }, "삭제")
        : el("button", { type: "button", class: "btn", onclick: () => save(true) }, "저장하고 하나 더"),
      el("button", { type: "submit", class: "btn primary" }, "저장")
    ], () => save(false));
    if (!expense) amount.focus();
  }

  function openMoneySheet() {
    const { settings } = data;
    const boxes = data.people.flatMap((p) => [["budget", "총 예산"], ["cash", "가져간 현금"]].map(([kind, label]) => {
      const key = `${kind}_${p.id}`;
      return { key, label: `${p.name} ${label} (엔)`, input: yenInput(settings[key]) };
    }));
    const rate = el("input", { type: "text", inputmode: "decimal", autocomplete: "off", value: settings.krwPer100Jpy });
    const error = el("p", { class: "error", role: "alert" });
    openSheet("예산·현금·환율", [
      error,
      boxes.map((b) => field(b.label, b.input)),
      field("환율 (100엔이 몇 원인지)", rate),
      el("p", { class: "sub" }, "예산이나 현금을 비워 두면 남은 금액을 표시하지 않아요. 환율을 바꾸면 원화 금액이 모두 다시 계산돼요.")
    ].flat(), [el("button", { type: "submit", class: "btn primary" }, "저장")], () => {
      const newRate = readNumber(rate.value);
      if (newRate < 100 || newRate > 5000) {
        error.textContent = "환율은 100엔 기준이에요. 예: 830";
        rate.focus();
        return;
      }
      const fields = { krwPer100Jpy: newRate };
      boxes.forEach((b) => { fields[b.key] = readNumber(b.input.value); });
      commit([{ type: "settings", fields: changedOnly(settings, fields) }], "저장했어요");
      closeSheet();
      render();
    });
  }

  /* ==================== 설정 메뉴·백업 ==================== */

  const BACKUP_APP = "trip-notebook";

  function openSettings() {
    const item = (icon, title, text, onclick, cls) => el("button", { type: "button", class: `menu ${cls || ""}`, onclick },
      el("span", { class: "menu-icon", "aria-hidden": "true" }, icon),
      el("span", {}, el("strong", {}, title), el("small", {}, text)));
    const file = el("input", {
      type: "file", accept: ".json,application/json", class: "file-input", "aria-label": "백업 불러오기",
      onchange: () => {
        const picked = file.files[0];
        file.value = "";
        if (picked) restoreBackup(picked);
      }
    });

    const person = data.people.find((p) => p.id === me);
    openSheet("설정", [
      el("div", { class: "label" }, "화면 크기"),
      scaleControl(),
      el("div", { class: "label" }, "함께 쓰기"),
      !auth.owner && item("🔗", "함께 쓰기 연결", "토큰을 넣으면 두 휴대폰에서 같은 일정을 봐요", openSetup),
      auth.owner && item("👤", `이 기기는 ${person ? person.name : "?"}`, "누르면 바꿀 수 있어요", openMeSheet),
      auth.owner && item("🔑", "토큰 지우기", "이 기기에서 토큰과 일정을 지워요. 여행이 끝나면 GitHub에서도 토큰을 삭제해 주세요.", forgetToken, "danger"),
      el("div", { class: "label" }, "기본"),
      item("🙂", "별명 바꾸기", data.people.map((p) => p.name).join(", "), openNameSheet),
      item("💴", "예산·현금·환율", `100엔 = ${data.settings.krwPer100Jpy}원`, openMoneySheet),
      el("div", { class: "label" }, "백업"),
      item("💾", "백업 파일 저장", "일정·장소·지출·사진을 파일 하나로 저장해요", saveBackup),
      el("label", { class: "menu" }, file,
        el("span", { class: "menu-icon", "aria-hidden": "true" }, "📂"),
        el("span", {}, el("strong", {}, "백업 불러오기"), el("small", {}, "지금 내용을 백업 파일 내용으로 바꿔요"))),
      el("div", { class: "label" }, "처음 일정"),
      item("📌", "지금 일정을 처음 일정으로 저장", "되돌렸을 때 돌아올 기준을 지금 일정과 장소로 바꿔요", saveBaseline),
      item("↩️", "처음 일정으로 되돌리기", "일정과 장소만 되돌리고 지출은 그대로 둬요", resetToBaseline, "danger")
    ], [], () => {});
  }

  // − 100% ＋
  function scaleControl() {
    const value = el("strong", { "aria-live": "polite" });
    const change = (step) => {
      scale = SCALES[SCALES.indexOf(scale) + step] || scale;
      try { localStorage.setItem(SCALE_KEY, String(scale)); } catch (e) { /* 저장 못 해도 지금은 적용 */ }
      const before = window.innerWidth;
      applyScale();
      show();
      // 아이폰이 바로 반영하지 않으면 새로고침해서 적용
      if (/iPhone|iPad|iPod/.test(navigator.userAgent)) {
        setTimeout(() => { if (window.innerWidth === before) location.reload(); }, 600);
      }
    };
    const minus = el("button", { type: "button", class: "btn", "aria-label": "화면 작게", onclick: () => change(-1) }, "−");
    const plus = el("button", { type: "button", class: "btn", "aria-label": "화면 크게", onclick: () => change(1) }, "＋");
    function show() {
      value.textContent = `${scale}%`;
      minus.disabled = scale === SCALES[0];
      plus.disabled = scale === SCALES[SCALES.length - 1];
    }
    show();
    return el("div", {},
      el("div", { class: "scale" }, minus, value, plus),
      el("p", { class: "sub" }, "글자가 잘리면 −를 눌러 보세요. 이 휴대폰에만 적용돼요. (PC에서는 Ctrl과 + − 키)"));
  }

  function openNameSheet() {
    const inputs = data.people.map((p) => el("input", { type: "text", autocomplete: "off", maxlength: 10, value: p.name }));
    const error = el("p", { class: "error", role: "alert" });
    openSheet("별명 바꾸기", [error, inputs.map((input, i) => field(`${i + 1}번째 사람`, input))].flat(),
      [el("button", { type: "submit", class: "btn primary" }, "저장")], () => {
        const names = inputs.map((input) => input.value.trim());
        if (names.some((n) => !n) || new Set(names).size < names.length) {
          error.textContent = "서로 다른 별명을 모두 적어 주세요.";
          return;
        }
        commit(data.people.map((p, i) => ({ type: "patch", col: "people", id: p.id, fields: { name: names[i] } })), "별명을 바꿨어요");
        closeSheet();
        render();
      });
  }

  const pickBase = (source) => Object.fromEntries(BASE_KEYS.map((k) => [k, source[k]]));

  function saveBaseline() {
    if (!confirm("지금 일정과 장소를 ‘처음 일정’으로 저장할까요?\n\n앞으로 ‘처음 일정으로 되돌리기’를 누르면 지금 상태로 돌아와요.")) return;
    const base = pickBase(data);
    base.schedule = base.schedule.map((s) => ({ ...s, done: false }));
    commit([{ type: "replace", fields: { baseline: base } }], "지금 일정을 처음 일정으로 저장했어요");
    closeSheet();
  }

  function resetToBaseline() {
    if (!confirm("일정과 장소를 처음 일정으로 되돌릴까요?\n\n그동안 추가하거나 고친 일정·장소·메모가 바뀌어요. 지출은 그대로 남아요.")) return;
    const base = data.baseline;
    const alive = new Set([...base.schedule, ...base.places].map((x) => x.id));
    commit([{
      type: "replace",
      fields: { ...base, photos: data.photos.filter((p) => alive.has(p.ownerId)) }
    }], "처음 일정으로 되돌렸어요");
    afterReplace();
  }

  function afterReplace() {
    view.openId = null;
    if (!data.days.some((d) => d.date === view.date)) view.date = data.days[0].date;
    closeSheet();
    render();
    window.scrollTo(0, 0);
  }

  const toDataUrl = (blob) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

  function fromDataUrl(text) {
    const bytes = atob(text.slice(text.indexOf(",") + 1));
    return new Blob([Uint8Array.from(bytes, (c) => c.charCodeAt(0))], { type: "image/jpeg" });
  }

  async function saveBackup() {
    flushMemo();
    closeSheet();
    toast("백업 파일을 만드는 중…");
    const photos = {};
    let missing = 0;
    for (const p of data.photos) {
      try {
        const found = await loadPhoto(p.id);
        if (found) photos[p.id] = await toDataUrl(found.blob);
        else missing += 1;
      } catch (e) {
        missing += 1;
      }
    }
    const now = japanNow();
    const name = `trip-backup-${now.slice(0, 10)}-${now.slice(11, 16).replace(":", "")}.json`;
    const text = JSON.stringify({ app: BACKUP_APP, version: 1, savedAt: new Date().toISOString(), data, photos });
    const file = new File([text], name, { type: "application/json" });

    // 아이폰 홈 화면에서 연 경우에는 다운로드 대신 공유 창으로 "파일에 저장"
    if (navigator.standalone && navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file] });
        toast("백업 파일을 보냈어요.");
        return;
      } catch (e) {
        if (e.name === "AbortError") { toast("백업을 취소했어요."); return; }
      }
    }
    const url = URL.createObjectURL(file);
    const link = el("a", { href: url, download: name });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    toast(missing
      ? `백업했지만 사진 ${missing}장은 이 기기에 없어서 빠졌어요.`
      : `백업 파일을 저장했어요: ${name}`);
  }

  // 백업 파일이 맞는지 확인. 문제가 있으면 null
  function readBackup(text) {
    try {
      const backup = JSON.parse(text);
      return backup.app === BACKUP_APP && isTripData(backup.data) ? backup : null;
    } catch (e) {
      return null;
    }
  }

  async function restoreBackup(file) {
    const backup = readBackup(await file.text());
    if (!backup) {
      closeSheet();
      toast("이 사이트에서 만든 백업 파일이 아니에요. 지금 내용은 그대로예요.");
      return;
    }
    const d = backup.data;
    const when = new Date(Date.parse(backup.savedAt) + 9 * 3600 * 1000).toISOString();
    if (!confirm(`${when.slice(5, 10).replace("-", "/")} ${when.slice(11, 16)}에 저장한 백업이에요.\n`
      + `일정 ${d.schedule.length}개, 장소 ${d.places.length}곳, 지출 ${d.expenses.length}건, 사진 ${d.photos.length}장\n\n`
      + "지금 내용을 모두 이 백업으로 바꿀까요?")) return;
    try {
      for (const [id, text] of Object.entries(backup.photos || {})) {
        if (typeof text === "string" && text.startsWith("data:image/")) {
          await savePhotoFile(id, fromDataUrl(text));
          photoCache.delete(id);
          if (auth.owner) uploads.push(id);
        }
      }
    } catch (e) {
      closeSheet();
      toast("사진을 저장할 공간이 부족해서 불러오지 못했어요. 지금 내용은 그대로예요.");
      return;
    }
    commit([{ type: "replace", fields: d }], "백업을 불러왔어요");
    afterReplace();
  }

  /* ==================== GitHub 연동 ==================== */

  // 비공개 저장소의 trip.json에 전체 내용, photos 폴더에 사진을 둡니다.
  // 수정은 "작업"으로 queue에 쌓고, 항상 최신 trip.json을 받아 그 위에 작업만 적용해 저장합니다.
  const TRIP_FILE = "trip.json";
  let syncing = null;
  let syncAgain = false;
  let syncState = "idle"; // idle · saving · saved · photos · offline · failed · auth
  let renderLater = false;
  let syncTimer = 0;

  const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

  async function api(path, { access = auth, method = "GET", body, raw, timeout = 20000 } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    let response;
    try {
      response = await fetch(`https://api.github.com${path}`, {
        method,
        cache: "no-store",
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${access.token}`,
          Accept: raw ? "application/vnd.github.raw+json" : "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28"
        },
        body: body && JSON.stringify(body)
      });
      if (response.ok) return raw ? await response.blob() : await response.json();
    } catch (e) {
      throw Object.assign(new Error("인터넷 연결 실패"), { status: 0 });
    } finally {
      clearTimeout(timer);
    }
    const detail = await response.json().catch(() => ({}));
    throw Object.assign(new Error(detail.message || ""), { status: response.status });
  }

  const contentsPath = (access, file) => `/repos/${access.owner}/${access.repo}/contents/${file}`;

  function toBase64(bytes) {
    let text = "";
    for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(text);
  }

  // 최신 trip.json. 아직 없으면 null
  async function fetchTrip(access = auth) {
    let file;
    try {
      file = await api(contentsPath(access, TRIP_FILE), { access });
    } catch (e) {
      if (e.status === 404) return null;
      throw e;
    }
    const text = new TextDecoder().decode(Uint8Array.from(atob(file.content), (c) => c.charCodeAt(0)));
    let remote = null;
    try { remote = JSON.parse(text); } catch (e) { /* 아래에서 처리 */ }
    if (!isTripData(remote)) throw Object.assign(new Error("trip.json 내용이 깨졌어요"), { status: -1 });
    return { remote, sha: file.sha };
  }

  function putTrip(content, sha, message, access = auth) {
    return api(contentsPath(access, TRIP_FILE), {
      access, method: "PUT", timeout: 30000,
      body: { message, sha, content: toBase64(new TextEncoder().encode(JSON.stringify(content, null, 1))) }
    });
  }

  // 받아온 내용 + 아직 못 보낸 작업 = 지금 화면
  function adopt(remote) {
    const before = JSON.stringify(data);
    queue.forEach((op) => applyOp(remote, op));
    Object.keys(remote).forEach((k) => { data[k] = remote[k]; });
    saveLocal();
    if (JSON.stringify(data) !== before) renderWhenIdle();
  }

  // 입력 중에는 화면을 바꾸지 않고, 끝난 뒤에 새로 그립니다.
  function renderWhenIdle() {
    const active = document.activeElement;
    const busy = sheet.open || viewer.open || pendingMemo
      || (app.contains(active) && active.tagName === "TEXTAREA");
    renderLater = Boolean(busy);
    if (busy) return;
    if (!data.days.some((d) => d.date === view.date)) view.date = data.days[0].date;
    render();
  }

  async function syncTrip() {
    for (let attempt = 1; ; attempt += 1) {
      const latest = await fetchTrip();
      if (!latest) throw Object.assign(new Error("trip.json이 없어요"), { status: 404 });
      const count = queue.length;
      if (!count) {
        adopt(latest.remote);
        return;
      }
      const merged = latest.remote;
      queue.slice(0, count).forEach((op) => applyOp(merged, op));
      const person = data.people.find((p) => p.id === me);
      try {
        await putTrip(merged, latest.sha, `${person ? person.name : "누군가"}: 수정 ${count}건`);
      } catch (e) {
        // 그사이 상대방이 저장함 → 최신 내용을 다시 받아서 재시도 (최대 3번)
        if ((e.status === 409 || e.status === 422) && attempt < 3) {
          await wait(300 * attempt + Math.random() * 700);
          continue;
        }
        throw e;
      }
      queue.splice(0, count);
      adopt(merged);
      return;
    }
  }

  async function uploadPhotos() {
    while (uploads.length) {
      const id = uploads[0];
      const found = await loadLocalPhoto(id);
      if (found) {
        setSync("photos");
        const content = toBase64(new Uint8Array(await found.blob.arrayBuffer()));
        for (let attempt = 1; ; attempt += 1) {
          try {
            await api(contentsPath(auth, `photos/${id}.jpg`), {
              method: "PUT", timeout: 90000, body: { message: "사진 추가", content }
            });
            break;
          } catch (e) {
            if (e.status === 422) break; // 이미 올라가 있음
            if (e.status !== 409 || attempt >= 3) throw e;
            await wait(500 * attempt + Math.random() * 700);
          }
        }
      }
      uploads.splice(uploads.indexOf(id), 1);
      saveLocal();
    }
  }

  // 상대방이 올린 사진을 미리 받아 둡니다. (비행기 모드에서도 보이게)
  let caching = false;
  async function cachePhotos() {
    if (caching) return;
    caching = true;
    let added = 0;
    try {
      for (const p of [...data.photos]) {
        if (await loadLocalPhoto(p.id)) continue;
        if (await loadPhoto(p.id)) added += 1;
      }
    } catch (e) { /* 다음 동기화 때 다시 받음 */ }
    caching = false;
    if (added) renderWhenIdle();
  }

  async function runSync() {
    const saving = queue.length > 0;
    if (saving) setSync("saving");
    try {
      await syncTrip();
      auth.syncedAt = Date.now();
      saveAuth();
      await uploadPhotos();
      setSync(saving ? "saved" : "idle");
      if (saving) setTimeout(() => { if (syncState === "saved") setSync("idle"); }, 2500);
      cachePhotos();
    } catch (e) {
      setSync({ 0: "offline", 401: "auth" }[e.status] || "failed");
    }
  }

  function sync() {
    if (!auth.token) return Promise.resolve();
    if (syncing) {
      syncAgain = true;
      return syncing;
    }
    syncing = runSync().finally(() => {
      syncing = null;
      if (syncAgain) {
        syncAgain = false;
        sync();
      }
    });
    return syncing;
  }

  function syncSoon() {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(sync, 300);
  }

  function setSync(state) {
    syncState = state;
    const waiting = queue.length + uploads.length;
    const time = auth.syncedAt ? new Date(auth.syncedAt + 9 * 3600 * 1000).toISOString().slice(11, 16) : "";
    let text = time ? `마지막 동기화 ${time}` : "동기화 준비 중";
    if (!auth.owner) text = "이 기기에만 저장 중 · 연결하기";
    else if (state === "auth" || !auth.token) text = "토큰이 안 맞아요 · 다시 연결";
    else if (state === "saving") text = "저장 중…";
    else if (state === "photos") text = `사진 올리는 중… ${uploads.length}장`;
    else if (state === "saved") text = "저장됨";
    else if (state === "offline") text = waiting ? `오프라인 · 저장 대기 ${waiting}건` : `오프라인${time ? ` · ${time} 내용` : ""}`;
    else if (state === "failed") text = waiting ? "저장 실패 · 다시 시도" : "불러오기 실패 · 다시 시도";
    const button = document.getElementById("sync");
    button.textContent = text;
    button.classList.toggle("warn", ["offline", "failed", "auth"].includes(state) || !auth.token);
    button.hidden = !hasData;
  }

  /* ---------- 연결 화면 ---------- */

  const CONNECT_ERROR = {
    0: "인터넷에 연결할 수 없어요. 잠시 후 다시 해 주세요.",
    401: "토큰이 맞지 않아요. 처음부터 끝까지 모두 복사했는지, 만료되지 않았는지 확인해 주세요.",
    403: "토큰에 쓰기 권한이 없어요. Contents(파일 내용)를 Read and write(읽기와 쓰기)로 바꿔 주세요."
  };

  // 1) 토큰 확인 → 2) 내가 누구인지 선택
  function openSetup() {
    const token = el("input", { type: "text", autocomplete: "off", autocapitalize: "off", spellcheck: "false", placeholder: "github_pat_…" });
    const repo = el("input", { type: "text", autocomplete: "off", autocapitalize: "off", value: auth.repo || "trip-data" });
    const error = el("p", { class: "error", role: "alert" });
    const submit = el("button", { type: "submit", class: "btn primary" }, "연결하기");
    let working = false;

    openSheet("함께 쓰기 연결", [
      el("p", { class: "sub" }, "GitHub에서 만든 토큰(출입증)을 붙여 넣어 주세요. 토큰은 이 기기에만 저장돼요."),
      error,
      field("토큰", token),
      el("details", {}, el("summary", {}, "저장소 이름이 trip-data가 아닌 경우"), field("일정용 비공개 저장소 이름", repo))
    ], [submit], async () => {
      if (working) return;
      const access = { token: token.value.replace(/\s/g, ""), repo: repo.value.trim() };
      if (!access.token.startsWith("github_pat_")) {
        error.textContent = "github_pat_ 로 시작하는 토큰을 붙여 넣어 주세요.";
        return;
      }
      working = true;
      submit.disabled = true;
      submit.textContent = "확인 중…";
      error.textContent = "";
      try {
        access.owner = (await api("/user", { access })).login;
        let info;
        try {
          info = await api(`/repos/${access.owner}/${access.repo}`, { access });
        } catch (e) {
          if (e.status !== 404) throw e;
          throw new Error(`${access.repo} 저장소를 찾지 못했어요. 저장소 이름과, 토큰을 만들 때 그 저장소를 선택했는지 확인해 주세요.`);
        }
        if (!info.private) throw new Error(`${access.repo} 저장소가 공개 상태예요. 일정이 노출되지 않게 Private(비공개)로 바꾼 뒤 다시 해 주세요.`);
        const latest = await fetchTrip(access);
        if (!latest && !hasData) throw new Error("아직 올라온 일정이 없어요. 일정을 만든 PC에서 먼저 연결해 주세요.");
        chooseMe(access, latest);
      } catch (e) {
        error.textContent = CONNECT_ERROR[e.status] || e.message || "연결하지 못했어요. 다시 해 주세요.";
      }
      working = false;
      submit.disabled = false;
      submit.textContent = "연결하기";
    });
    token.focus();
  }

  function chooseMe(access, latest) {
    const people = latest ? latest.remote.people : data.people;
    const again = auth.owner === access.owner && auth.repo === access.repo; // 토큰만 새로 넣는 경우
    const replacesLocal = latest && !again && localStorage.getItem(STORE_KEY);
    const error = el("p", { class: "error", role: "alert" });
    let person = "";
    let working = false;

    openSheet("이 기기는 누구 거예요?", [
      el("p", { class: "ok-note" }, "✓ 연결됐어요"),
      error,
      choice(people.map((p) => [p.id, p.name]), person, "수정 기록과 지출의 ‘낸 사람’에 쓰여요", (v) => { person = v; }),
      !latest && el("p", { class: "sub" }, "이 기기에 있는 일정·장소·지출·사진을 비공개 저장소에 처음으로 올려요."),
      replacesLocal && el("p", { class: "sub" }, "저장소에 이미 일정이 있어서, 이 기기에 있던 내용 대신 그 일정을 보여줘요.")
    ], [el("button", { type: "submit", class: "btn primary" }, "시작하기")], async () => {
      if (working) return;
      if (!person) { error.textContent = "누구인지 골라 주세요."; return; }
      if (replacesLocal && !confirm("이 기기에 있던 일정은 저장소의 일정으로 바뀌어요. 남겨야 할 내용이 있으면 취소하고 먼저 백업해 주세요.\n\n계속할까요?")) return;
      working = true;
      try {
        if (!latest) {
          await putTrip(data, undefined, "처음 올리기", access);
          uploads.splice(0, uploads.length, ...data.photos.map((p) => p.id));
        }
      } catch (e) {
        working = false;
        error.textContent = CONNECT_ERROR[e.status] || "올리지 못했어요. 다시 해 주세요.";
        return;
      }
      if (latest && !again) {
        queue.length = 0;
        uploads.length = 0;
        Object.keys(latest.remote).forEach((k) => { data[k] = latest.remote[k]; });
      }
      Object.assign(auth, access, { me: person, syncedAt: Date.now() });
      if (!saveAuth() || !saveLocal()) {
        error.textContent = "이 브라우저에 저장할 수 없어요. 비공개(시크릿) 모드가 아닌지 확인해 주세요.";
        working = false;
        return;
      }
      location.reload();
    });
  }

  function forgetToken() {
    const waiting = queue.length + uploads.length;
    if (!confirm(`${waiting ? `아직 저장하지 못한 수정 ${waiting}건이 사라져요!\n\n` : ""}이 기기에서 토큰과 저장된 일정·사진을 지울까요?\n\n저장소에 있는 내용은 그대로 남고, 토큰을 다시 넣으면 볼 수 있어요.`)) return;
    [STORE_KEY, QUEUE_KEY, UPLOAD_KEY, AUTH_KEY].forEach((k) => localStorage.removeItem(k));
    const request = indexedDB.deleteDatabase("trip-photos");
    const done = () => location.reload();
    request.onsuccess = request.onerror = request.onblocked = done;
    openPhotoDb().then((db) => db.close(), () => {});
  }

  function openMeSheet() {
    let person = me;
    openSheet("이 기기는 누구 거예요?", [
      choice(data.people.map((p) => [p.id, p.name]), me, "수정 기록과 지출의 ‘낸 사람’에 쓰여요", (v) => { person = v; })
    ], [el("button", { type: "submit", class: "btn primary" }, "저장")], () => {
      auth.me = person;
      saveAuth();
      location.reload();
    });
  }

  function welcomeView() {
    return [el("section", { class: "welcome" },
      el("p", { class: "welcome-icon", "aria-hidden": "true" }, "🧳"),
      el("h2", {}, "둘만 볼 수 있는 여행 수첩이에요"),
      el("p", { class: "sub" }, "토큰(출입증)이 있어야 일정을 볼 수 있어요. 처음 한 번만 넣으면 돼요."),
      el("button", { type: "button", class: "btn primary wide", onclick: openSetup }, "토큰 넣고 시작하기"))];
  }

  /* ==================== 입력 창 ==================== */

  function field(label, control) {
    return el("label", { class: "field" }, el("span", { class: "label" }, label), control);
  }

  function openSheet(title, body, buttons, onSubmit) {
    flushMemo();
    sheet.replaceChildren(el("form", { novalidate: true, onsubmit: (e) => { e.preventDefault(); onSubmit(); } },
      el("div", { class: "sheet-head" },
        el("h2", {}, title),
        el("button", { type: "button", class: "icon", "aria-label": "닫기", onclick: closeSheet }, "✕")),
      el("div", { class: "sheet-body" }, body),
      el("div", { class: "sheet-foot" }, buttons)));
    if (!sheet.open) sheet.showModal();
    sheet.scrollTop = 0;
  }
  function closeSheet() { if (sheet.open) sheet.close(); }

  function daySelect(value) {
    const select = el("select", {},
      data.days.map((d) => el("option", { value: d.date }, dayLabel(d.date))),
      el("option", { value: "" }, "💡 보관함"));
    select.value = value;
    return select;
  }

  function placeOptions(categories) {
    return categories.map((c) => {
      const places = data.places.filter((p) => p.category === c);
      return places.length ? el("optgroup", { label: c }, places.map((p) => el("option", { value: p.id }, p.name))) : "";
    });
  }

  // item이 있으면 수정, 없으면 추가 (preset: 미리 채울 날짜·시간)
  function openItemSheet(item, preset) {
    const start = item || { date: view.date, time: "", title: "", placeId: "", status: "미정", memo: "", ...preset };
    let status = start.status;
    let placeTouched = Boolean(item || start.placeId); // 직접 고른 장소는 자동으로 바꾸지 않음

    const titleInput = el("input", {
      type: "text", autocomplete: "off", enterkeyhint: "done", value: start.title,
      placeholder: item ? "" : "예: 18:30 라멘 먹기", oninput: onTitle
    });
    const hint = el("p", { class: "sub", "aria-live": "polite" });
    const error = el("p", { class: "error", role: "alert" });
    const chips = el("div", { class: "chips" });
    const dateInput = daySelect(start.date);
    const timeInput = el("input", { type: "time", value: start.time });
    const memoInput = el("textarea", { rows: 3, placeholder: "예약번호, 먹고 싶은 메뉴, 준비물…" }, start.memo);

    const placeSelect = el("select", { onchange: () => { placeTouched = true; showNewPlace(); } },
      el("option", { value: "" }, "연결 안 함"),
      el("option", { value: NEW_PLACE }, "＋ 새 장소 등록"),
      placeOptions(CATEGORIES));
    placeSelect.value = findPlace(start.placeId) ? start.placeId : "";

    const newName = el("input", { type: "text", autocomplete: "off", placeholder: "비워 두면 일정 제목을 써요" });
    const newJa = el("input", { type: "text", autocomplete: "off", placeholder: "예: 朝市" });
    const newUrl = el("input", { type: "text", inputmode: "url", autocomplete: "off", placeholder: "https://maps.app.goo.gl/…" });
    const newCategory = el("select", {}, CATEGORIES.map((c) => el("option", { value: c }, c)));
    newCategory.value = "식당";
    const newPlaceBox = el("div", { class: "new-place" },
      field("장소 이름", newName),
      field("종류", newCategory),
      field("구글맵 링크 (선택)", newUrl),
      field("일본어 이름 (선택, 링크가 없을 때 검색에 사용)", newJa));
    function showNewPlace() { newPlaceBox.hidden = placeSelect.value !== NEW_PLACE; }

    // 추가할 때만 제목 앞의 시간을 알아봅니다.
    function readTitle() {
      const text = titleInput.value.trim();
      return item ? { time: "", title: text, memo: "" } : parseLine(text);
    }

    function onTitle() {
      error.textContent = "";
      const parsed = readTitle();
      if (!placeTouched) {
        const guess = guessPlace(parsed.title);
        placeSelect.value = guess ? guess.id : "";
        showNewPlace();
      }
      hint.textContent = parsed.time ? `→ ${parsed.time} “${parsed.title || "…"}”로 저장돼요` : "";
      drawChips(parsed.title);
    }

    // 장소를 눌러서 바로 채우기: 입력한 글자와 맞는 곳, 없으면 아직 일정에 없는 곳
    function drawChips(text) {
      if (item) return;
      const used = new Set(data.schedule.map((s) => s.placeId));
      const found = text
        ? data.places.filter((p) => p.name.includes(text) && shortName(p) !== text)
        : data.places.filter((p) => !used.has(p.id));
      chips.replaceChildren(...found.slice(0, 6).map((p) => el("button", {
        type: "button", class: "chip",
        onclick: () => {
          const { time } = readTitle();
          if (time) timeInput.value = time;
          titleInput.value = shortName(p);
          placeSelect.value = p.id;
          placeTouched = true;
          showNewPlace();
          hint.textContent = "";
          chips.replaceChildren();
        }
      }, `📍 ${shortName(p)}`)));
    }

    function save(addMore) {
      const parsed = readTitle();
      if (!parsed.title) {
        error.textContent = "무엇을 할지 제목을 적어 주세요.";
        titleInput.focus();
        return;
      }
      const ops = [];
      let placeId = placeSelect.value;
      if (placeId === NEW_PLACE) {
        const url = readMapUrl(newUrl.value);
        if (url === null) {
          error.textContent = MAP_URL_ERROR;
          newUrl.focus();
          return;
        }
        placeId = newId("p");
        ops.push({
          type: "put", col: "places", id: placeId,
          value: {
            id: placeId, category: newCategory.value, name: newName.value.trim() || parsed.title,
            nameJa: newJa.value.trim(), mapUrl: url, memo: "", ...stamp()
          }
        });
      }
      const fields = {
        title: parsed.title, time: parsed.time || timeInput.value, date: dateInput.value, placeId, status,
        memo: [parsed.memo, memoInput.value.trim()].filter(Boolean).join("\n")
      };
      const op = item ? patchItem(item.id, changedOnly(item, fields)) : putItem(fields);
      ops.push(op);
      commit(ops, item ? "수정했어요" : `“${fields.title}” 추가했어요`);
      if (fields.date) view.date = fields.date;

      render();
      if (addMore) {
        openItemSheet(null, { date: fields.date });
        document.getElementById("sheet-note").textContent = `✓ “${fields.title}” 추가했어요. 이어서 적어 주세요.`;
        return;
      }
      closeSheet();
      showItem(op.id);
    }

    showNewPlace();
    if (!start.title) drawChips("");
    openSheet(item ? "일정 수정" : "일정 추가", [
      el("p", { class: "ok-note", id: "sheet-note", "aria-live": "polite" }),
      field("무엇을 할까요?", titleInput),
      hint, error, chips,
      el("div", { class: "two" }, field("날짜", dateInput), field("시간 (비워도 돼요)", timeInput)),
      field("장소", placeSelect),
      newPlaceBox,
      el("div", {}, el("div", { class: "label" }, "상태"), statusPicker(status, "sheet", (s) => { status = s; })),
      field("메모", memoInput)
    ], [
      !item && el("button", { type: "button", class: "btn", onclick: () => save(true) }, "저장하고 하나 더"),
      el("button", { type: "submit", class: "btn primary" }, "저장")
    ], () => save(false));
    if (!item) titleInput.focus();
  }

  // 날짜 제목·숙소 수정
  function openDaySheet() {
    const day = data.days.find((d) => d.date === view.date);
    const titleInput = el("input", { type: "text", autocomplete: "off", value: day.title });
    const staySelect = el("select", {}, el("option", { value: "" }, "없음"), placeOptions(["숙소"]));
    staySelect.value = findPlace(day.stayPlaceId) ? day.stayPlaceId : "";
    openSheet(`${dayLabel(day.date)} 정보 수정`, [field("이 날의 제목", titleInput), field("숙소", staySelect)],
      [el("button", { type: "submit", class: "btn primary" }, "저장")], () => {
        commit([{
          type: "patch", col: "days", id: day.date,
          fields: changedOnly(day, { title: titleInput.value.trim(), stayPlaceId: staySelect.value })
        }], "수정했어요");
        closeSheet();
        render();
      });
  }

  // 여러 줄 붙여넣기. "12/21"처럼 날짜만 있는 줄을 만나면 그 날짜로 바뀝니다.
  function parseBulk(text) {
    let date = view.date;
    const entries = [];
    const problems = [];
    text.split("\n").map((l) => l.trim()).filter(Boolean).forEach((line) => {
      const m = line.match(/^(\d{1,2})\s*(?:\/|\.|월)\s*(\d{1,2})\s*일?\s*(?:\(?[일월화수목금토](?:요일)?\)?)?$/);
      if (m) {
        const day = data.days.find((d) => Number(d.date.slice(5, 7)) === Number(m[1]) && Number(d.date.slice(8)) === Number(m[2]));
        date = day ? day.date : null;
        if (!day) problems.push(`“${line}”은 여행 날짜가 아니에요.`);
        return;
      }
      const parsed = parseLine(line);
      if (!parsed.title) problems.push(`“${line}”에 제목이 없어요.`);
      else if (date) entries.push({ date, ...parsed });
    });
    return { entries, problems };
  }

  function openBulkSheet() {
    const area = el("textarea", {
      rows: 8, placeholder: "12/21\n09:45 열차 타기\n11:30 점심 / 예약하기\n저녁 6시 이자카야", oninput: preview
    });
    const result = el("div", { class: "preview", "aria-live": "polite" });
    const replace = el("input", { type: "checkbox", onchange: preview });
    const submit = el("button", { type: "submit", class: "btn primary", disabled: true }, "넣기");

    function preview() {
      const { entries, problems } = parseBulk(area.value);
      const dates = data.days.map((d) => d.date).filter((d) => entries.some((e) => e.date === d));
      result.replaceChildren(
        ...problems.map((p) => el("p", { class: "error" }, p)),
        ...dates.map((d) => el("div", {},
          el("strong", {}, dayLabel(d)),
          replace.checked && el("span", { class: "error" }, ` 기존 ${sortedItems(d).length}개는 지워요`),
          el("ul", {}, entries.filter((e) => e.date === d).map((e) => {
            const place = guessPlace(e.title);
            return el("li", {}, `${e.time || "시간 미정"} ${e.title}`, place && ` 📍${shortName(place)}`, e.memo && ` (${e.memo})`);
          })))));
      submit.disabled = !entries.length || problems.length > 0;
      submit.textContent = entries.length ? `${entries.length}개 넣기` : "넣기";
    }

    openSheet("여러 일정 한꺼번에 넣기", [
      el("p", { class: "sub" }, `한 줄에 일정 하나씩 적어 주세요. 날짜만 적은 줄이 나오면 그 아래는 그 날짜로 들어가고, 없으면 ${dayLabel(view.date)}에 들어가요. “ / ” 뒤는 메모가 돼요.`),
      field("일정 목록", area),
      el("label", { class: "inline-check" }, replace, "적은 날짜의 기존 일정은 지우고 새로 넣기"),
      result
    ], [submit], () => {
      const { entries, problems } = parseBulk(area.value);
      if (!entries.length || problems.length) return;
      const dates = new Set(entries.map((e) => e.date));
      const old = replace.checked ? data.schedule.filter((s) => dates.has(s.date)) : [];
      if (old.length && !confirm(`기존 일정 ${old.length}개를 지우고 새로 넣을까요?`)) return;
      commit([
        ...old.flatMap((s) => removeItem(s.id)),
        ...entries.map((e) => {
          const place = guessPlace(e.title);
          return putItem({ ...e, placeId: place ? place.id : "" });
        })
      ], `일정 ${entries.length}개를 넣었어요`);
      view.date = entries[0].date;
      view.openId = null;
      closeSheet();
      render();
      window.scrollTo(0, 0);
    });
    area.focus();
  }

  /* ==================== 전체 화면 ==================== */

  const TABS = { schedule: scheduleView, places: placesView, expenses: expensesView };
  const tabButtons = document.querySelectorAll(".tabs button");
  const inTrip = data.days.some((d) => d.date === today());
  const view = { tab: "schedule", date: inTrip ? today() : data.days[0].date, openId: null, withLater: false, all: false, todoOnly: false, moveOpen: false, category: "" };

  function render() {
    flushMemo();
    renderLater = false;
    setSync(syncState);
    document.body.classList.toggle("locked", !hasData);
    if (!hasData) {
      app.replaceChildren(...welcomeView());
      return;
    }
    const active = document.activeElement;
    const focusKey = active && app.contains(active) ? active.dataset.key : null;

    document.getElementById("trip-title").textContent = data.trip.title;
    const dday = document.getElementById("dday");
    dday.textContent = ddayText();
    dday.hidden = false;
    addButton.hidden = Boolean(view.openId);
    addButton.textContent = { schedule: "＋ 일정 추가", places: "＋ 장소 추가", expenses: "＋ 지출 추가" }[view.tab];
    tabButtons.forEach((button) => {
      if (button.dataset.tab === view.tab) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    });
    app.replaceChildren(...TABS[view.tab]());
    document.documentElement.style.setProperty("--top", `${document.querySelector(".top").offsetHeight}px`);

    // 화면을 다시 그려도 누르던 버튼을 계속 누를 수 있게
    if (focusKey) {
      const again = app.querySelector(`[data-key="${CSS.escape(focusKey)}"]`);
      if (again) again.focus({ preventScroll: true });
    }
  }

  // 오늘이면 다음 일정으로, 아니면 맨 위로
  function scrollToStart() {
    const next = app.querySelector(".item.next");
    if (next) next.scrollIntoView({ block: "start" });
    else window.scrollTo(0, 0);
  }

  function showItem(id) {
    const card = app.querySelector(`[data-id="${CSS.escape(id)}"]`);
    if (!card) return;
    card.scrollIntoView({ block: "center" });
    card.classList.add("flash");
  }

  document.getElementById("settings").addEventListener("click", openSettings);
  addButton.addEventListener("click", () => {
    if (view.tab === "places") openPlaceSheet(null);
    else if (view.tab === "expenses") openExpenseSheet(null);
    else openItemSheet(null);
  });
  tabButtons.forEach((button) => button.addEventListener("click", () => {
    view.tab = button.dataset.tab;
    view.openId = null;
    render();
    window.scrollTo(0, 0);
    sync();
  }));

  // 다른 앱으로 넘어갈 때 메모를 바로 저장하고, 돌아오면 D-day와 다음 일정을 새로 계산
  window.addEventListener("pagehide", flushMemo);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      flushMemo();
      return;
    }
    renderWhenIdle();
    sync();
  });

  // 최신 내용 받기: 인터넷이 다시 연결됐을 때, 그리고 화면을 보고 있는 동안 1분마다
  window.addEventListener("online", sync);
  window.addEventListener("offline", () => { if (auth.token) setSync("offline"); });
  setInterval(() => { if (!document.hidden) sync(); }, 60000);
  document.getElementById("sync").addEventListener("click", () => {
    if (!auth.token || syncState === "auth") openSetup();
    else sync();
  });

  // 입력하는 동안 미뤄 둔 화면 갱신
  sheet.addEventListener("close", () => { if (renderLater) renderWhenIdle(); });
  app.addEventListener("focusout", () => setTimeout(() => { if (renderLater) renderWhenIdle(); }, 600));

  // 맨 위에서 화면을 아래로 당기면 새로 불러오기
  const syncLabel = document.getElementById("sync");
  let pullFrom = null;
  let pulled = false;
  document.addEventListener("touchstart", (e) => {
    const ready = auth.token && window.scrollY <= 0 && e.touches.length === 1 && !sheet.open && !viewer.open;
    pullFrom = ready ? e.touches[0].clientY : null;
    pulled = false;
  }, { passive: true });
  document.addEventListener("touchmove", (e) => {
    if (pullFrom === null) return;
    const far = e.touches[0].clientY - pullFrom > 90 && window.scrollY <= 0;
    if (far === pulled) return;
    pulled = far;
    if (far) syncLabel.textContent = "놓으면 새로 불러와요";
    else setSync(syncState);
  }, { passive: true });
  const endPull = (run) => {
    pullFrom = null;
    if (!pulled) return;
    pulled = false;
    setSync(syncState);
    if (run) {
      syncLabel.textContent = "불러오는 중…";
      sync();
    }
  };
  document.addEventListener("touchend", () => endPull(true));
  document.addEventListener("touchcancel", () => endPull(false));

  // 비행기 모드에서도 사이트가 열리도록 화면 파일을 휴대폰에 저장 (sw.js)
  if ("serviceWorker" in navigator && location.protocol === "https:") {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }

  if ("scrollRestoration" in history) history.scrollRestoration = "manual";
  render();
  scrollToStart();
  sync();
})();
