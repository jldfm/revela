// Revela no celular: ver as fotos do aparelho, abrir uma e editar só quando você pedir. Nada sai do aparelho.
// Três telas: galeria (miniaturas) -> foto aberta (só visualização) -> edição automática (botão "Editar").
// Não é um editor com controles: um toque aplica o estilo aprendido no Revela do PC.
import { Engine } from "./engine.js";
import * as style from "./style.js";

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const EKEY = "revela.edits.v1";
const IMG_RE = /\.(jpe?g|png|webp|heic|heif|avif)$/i;
const ICON = {
  check: '<svg viewBox="0 0 24 24"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
  wand: '<svg viewBox="0 0 24 24"><path d="M5 19 16 8M14 6l4 4M18 3v3M16.5 4.5h3M7 4v2M6 5h2M19 13v2M18 14h2"/></svg>',
};

// photos: { key, name, time, file?, handle?, edits, base, choice, origin }
let eng = null, photos = [], cur = -1, mode = "gallery";
let before = false, raf = 0, viewUrl = null, view = { z: 1, x: 0, y: 0 };

// ------------------------------------------------------------------ storage
const stored = () => { try { return JSON.parse(localStorage.getItem(EKEY) || "{}"); } catch { return {}; } };
function persist(p) {
  const all = stored();
  all[p.key] = { origin: p.origin, t: Date.now() };
  const keys = Object.keys(all);
  if (keys.length > 600) keys.sort((a, b) => all[a].t - all[b].t).slice(0, keys.length - 600).forEach((k) => delete all[k]);
  try { localStorage.setItem(EKEY, JSON.stringify(all)); } catch { /* storage full: edits stay for this session */ }
}
// small IndexedDB store: cached thumbnails and the folder the user gave access to
let dbp = null;
function db() {
  return (dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open("revela", 1);
    r.onupgradeneeded = () => { r.result.createObjectStore("thumbs"); r.result.createObjectStore("kv"); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
}
async function idb(store, mode_, fn) {
  try { const d = await db(); return await new Promise((res, rej) => { const rq = fn(d.transaction(store, mode_).objectStore(store)); rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error); }); }
  catch { return undefined; }   // private mode or blocked storage: work without the cache
}
function toast(msg, bad) {
  const t = $("#toast"); t.textContent = msg; t.classList.toggle("bad", !!bad); t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, bad ? 6000 : 3200);
}
function setMode(m) {
  mode = m; document.body.dataset.mode = m;
  $("#back").hidden = m === "gallery";
  if (m !== "edit") { before = false; }
}
// Inside the Android app (APK) the gallery comes from the phone itself: one permission, every photo.
const NATIVE = window.RevelaNative || null;
let lastFile = null;   // only the open photo is kept in memory
async function fileOf(p) {
  if (p.file) return p.file;
  if (p.id != null) {
    if (lastFile?.key === p.key) return lastFile.file;
    const r = await fetch(`/_media/full/${p.id}`); if (!r.ok) throw new Error("sem acesso");
    const b = await r.blob(), file = new File([b], p.name, { type: b.type || "image/jpeg" });
    lastFile = { key: p.key, file };
    return file;
  }
  if (!p.handle) {   // known from last time: find it again inside the folder
    const parts = p.path.split("/"); let d = dirs.find((x) => x.name === parts[0]);
    for (const seg of parts.slice(1, -1)) d = await d.getDirectoryHandle(seg);
    p.handle = await d.getFileHandle(parts.at(-1));
  }
  return (p.file = await p.handle.getFile());
}

// ------------------------------------------------------------------ gallery
// The folder is remembered like in a gallery app: the list of photos and their thumbnails are kept on the phone,
// shown at once on opening, and only new photos are read afterwards.
// Several folders can be added (DCIM, Pictures…): a web app cannot read the whole phone storage at once.
let dirs = [], granted = false, refreshing = false;
const setStatus = (extra) => { $("#gstatus").textContent = photos.length ? `${photos.length} foto${photos.length === 1 ? "" : "s"}${dirs.length ? ` em ${dirs.map((d) => d.name).join(", ")}` : ""}${extra ? ` · ${extra}` : ""}` : extra || ""; };
async function openFolder() {
  let d;
  try { d = await window.showDirectoryPicker({ id: "revela-fotos", mode: "read", startIn: "pictures" }); }
  catch (e) { if (e.name !== "AbortError") toast("Não foi possível abrir a pasta.", true); return; }
  await useDir(d);
}
async function useDir(d) {
  const same = [];   // picking a folder again (or one with the same name) replaces it
  for (const x of dirs) if (x.name === d.name || (await x.isSameEntry?.(d).catch(() => false))) same.push(x);
  dirs = dirs.filter((x) => !same.includes(x)).concat(d);
  if (same.length) photos = photos.filter((p) => !p.path || p.path.split("/")[0] !== d.name);
  await idb("kv", "readwrite", (s) => s.put(dirs, "dirs"));
  await ensurePerm(); granted = true; $("#perm").hidden = true;
  await refresh();
}
async function ensurePerm() {   // must run inside a tap: the browser only asks then
  if (!dirs.length || granted) return true;
  let ok = true;
  for (const d of dirs) {
    try { if ((await d.queryPermission({ mode: "read" })) !== "granted" && (await d.requestPermission({ mode: "read" })) !== "granted") ok = false; } catch { ok = false; }
  }
  granted = ok;
  if (granted) { $("#perm").hidden = true; refresh(); }
  return granted;
}
async function refresh() {
  if (!dirs.length || refreshing) return;
  refreshing = true; document.body.classList.add("has-photos");
  const had = photos.length; setStatus(had ? "procurando fotos novas…" : "Lendo a pasta…");
  const keep0 = [], found = new Map();   // names only: fast, no file is opened
  async function walk(d, depth, pre) {
    for await (const h of d.values()) {
      if (found.size >= 30000) return;
      if (h.kind === "file" && IMG_RE.test(h.name)) { found.set(pre + h.name, h); if (!had && found.size % 500 === 0) $("#gstatus").textContent = `Lendo a pasta… ${found.size} fotos`; }
      else if (h.kind === "directory" && depth < 3 && !h.name.startsWith(".")) await walk(h, depth + 1, pre + h.name + "/");
    }
  }
  const read = new Set();   // a folder that cannot be read now keeps what was known of it
  for (const d of dirs) { try { await walk(d, 0, d.name + "/"); read.add(d.name); } catch { /* no permission for this one yet */ } }
  if (!read.size) { refreshing = false; setStatus(); toast("Não consegui ler as pastas.", true); return; }
  for (const p of photos) if (p.path && !read.has(p.path.split("/")[0])) keep0.push(p);
  const st = stored(), byPath = new Map(photos.filter((p) => p.path).map((p) => [p.path, p])), keep = keep0, open = photos[cur];
  let added = 0;
  for (const [path, h] of found) {
    const old = byPath.get(path);
    if (old) { old.handle = h; keep.push(old); continue; }
    try {   // only a photo that was not known yet is looked at; the date comes from the name (IMG_20250502_135829)
      const m = h.name.match(/(20\d{2})(\d{2})(\d{2})[_-]?(\d{2})(\d{2})(\d{2})/);   // when it has one, so the file is not opened
      const time = m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : (await h.getFile()).lastModified;
      keep.push({ key: path, name: h.name, time, path, handle: h, edits: null, origin: (st[path] || {}).origin || null });
      added++;
    } catch { /* a file that went away */ }
  }
  const removed = had - (keep.length - added);
  photos = keep.sort((a, b) => b.time - a.time);
  if (open) cur = photos.indexOf(open);
  idb("kv", "readwrite", (s) => s.put(photos.map(({ key, name, time, path }) => ({ key, name, time, path })), "list"));
  if (added || removed || !had) { if (mode === "gallery") renderGallery(); else refresh.dirty = true; }
  setStatus(had ? (added ? `${added} nova${added === 1 ? "" : "s"}` : "atualizada") : "");
  refreshing = false;
}
function addFiles(files) {
  const st = stored();
  for (const f of files) {
    if (!(f.type.startsWith("image/") || IMG_RE.test(f.name))) continue;
    const key = `${f.name}|${f.size}|${f.lastModified}`; if (photos.some((p) => p.key === key)) continue;
    const s = st[key] || {};
    photos.push({ key, name: f.name, time: f.lastModified, file: f, edits: null, origin: s.origin || null });
  }
  photos.sort((a, b) => b.time - a.time);
  renderGallery();
}
const badge = (p) => (p.origin ? `<i class="bd">${ICON.check}</i>` : "");
let thumbIO = null;
function renderGallery(folder) {
  document.body.classList.toggle("has-photos", photos.length > 0);
  setStatus();
  const g = $("#grid");
  g.innerHTML = ""; shown = 0;
  thumbIO?.disconnect();
  thumbIO = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) { thumbIO.unobserve(e.target); queueThumb(+e.target.dataset.i, e.target); } }, { root: $("#gallery"), rootMargin: "300px" });
  more();
}
// the grid grows as you scroll (a gallery with thousands of photos must not build everything at once)
let shown = 0;
function more() {
  const g = $("#grid"), to = Math.min(photos.length, shown + 400); if (to <= shown) return;
  g.insertAdjacentHTML("beforeend", photos.slice(shown, to).map((p, k) => `<button data-i="${shown + k}" aria-label="${esc(p.name)}"><img alt="" decoding="async">${badge(p)}</button>`).join(""));
  for (let i = shown; i < to; i++) thumbIO.observe(g.children[i]);
  shown = to;
}
// thumbnails: only for what is on screen, two at a time, and kept on the phone so the next visit is instant
const tq = []; let trun = 0;
function queueThumb(i, el) {
  if (photos[i]?.id != null) { el.querySelector("img").src = `/_media/thumb/${photos[i].id}`; return; }   // made by the phone
  tq.push([i, el]); pump();
}
// Android app: the list of every photo in the gallery (only the index is read; new photos appear on returning to the app)
async function nativeLoad() {
  const ok = NATIVE.hasPermission();
  document.body.classList.toggle("has-photos", ok);
  if (!ok) { photos = []; $("#grid").innerHTML = ""; setStatus(); return; }
  let list = []; try { list = await (await fetch("/_media/list")).json(); } catch { toast("Não consegui ler a galeria.", true); return; }
  const st = stored(), old = new Map(photos.map((p) => [p.key, p])), open = photos[cur];
  const same = list.length === photos.length && list.every((x) => old.has("m" + x.id));
  if (same) return;
  photos = list.map((x) => old.get("m" + x.id) || { key: "m" + x.id, id: x.id, name: x.name, time: x.time, album: x.album, edits: null, origin: (st["m" + x.id] || {}).origin || null }).sort((a, b) => b.time - a.time);
  if (open) cur = photos.indexOf(open);
  if (mode === "gallery") renderGallery(); else refresh.dirty = true;
  setStatus(NATIVE.access() === "some" ? "só as fotos que você liberou" : "");
}
async function pump() {
  while (trun < 2 && tq.length) {
    const [i, el] = tq.shift(), p = photos[i]; if (!p || !el.isConnected) continue;
    trun++;
    (async () => {
      try {
        let blob = await idb("thumbs", "readonly", (s) => s.get(p.key));
        if (!blob) {
          const bm = await createImageBitmap(await fileOf(p), { imageOrientation: "from-image", resizeHeight: 220, resizeQuality: "low" });
          const c = new OffscreenCanvas(bm.width, bm.height); c.getContext("2d").drawImage(bm, 0, 0); bm.close();
          blob = await c.convertToBlob({ type: "image/jpeg", quality: 0.72 });
          idb("thumbs", "readwrite", (s) => s.put(blob, p.key));
        }
        const im = el.querySelector("img"); im.src = URL.createObjectURL(blob); im.onload = () => URL.revokeObjectURL(im.src);
      } catch { if (granted || p.file) { el.classList.add("nothumb"); el.title = "Formato que este navegador não lê"; } }
      trun--; pump();
    })();
  }
}

// ------------------------------------------------------------------ open a photo: just look at it (no processing)
async function openPhoto(i, push = true) {
  const p = photos[i]; if (!p) return;
  cur = i; setMode("view"); if (push) history.pushState({ m: "view" }, "");
  $("#name").textContent = p.name;
  view = { z: 1, x: 0, y: 0 }; applyView();
  $("#vnote").textContent = p.origin ? "Você já editou esta foto antes. Aqui você vê a original." : "Original. Nada é processado até você tocar em Editar.";
  // the thumbnail kept on the phone shows at once; the full photo replaces it when it is ready
  const im = $("#view"); im.onerror = null; im.removeAttribute("src"); $("#busy").hidden = false; $("#editBtn").disabled = true;
  const th = p.id != null ? null : await idb("thumbs", "readonly", (s) => s.get(p.key));
  if (p.id != null) im.src = `/_media/thumb/${p.id}`;
  if (cur !== i || mode !== "view") return;
  if (th) { if (viewUrl) URL.revokeObjectURL(viewUrl); viewUrl = URL.createObjectURL(th); im.src = viewUrl; }
  const fail = () => { $("#busy").hidden = true; $("#editBtn").disabled = false; };
  if (!p.file && !(await ensurePerm())) { fail(); toast("Sem permissão para ler a pasta das fotos.", true); return showGallery(); }
  let f; try { f = await fileOf(p); } catch { fail(); toast("Não consegui abrir essa foto.", true); return showGallery(); }
  if (cur !== i || mode !== "view") return;
  $("#editBtn").disabled = false;
  const url = URL.createObjectURL(f), big = new Image();
  big.onload = () => { if (cur !== i || mode !== "view") return URL.revokeObjectURL(url); if (viewUrl) URL.revokeObjectURL(viewUrl); viewUrl = url; im.src = url; $("#busy").hidden = true; };
  big.onerror = () => { URL.revokeObjectURL(url); if (cur === i && mode === "view") { $("#busy").hidden = true; toast("O navegador do celular não lê esse formato (HEIC, por exemplo).", true); } };
  big.src = url;
}
function showGallery() {
  flush();
  if (cur >= 0) { const b = $(`#grid button[data-i="${cur}"]`); if (b && !b.querySelector(".bd")) b.insertAdjacentHTML("beforeend", badge(photos[cur])); }
  if (viewUrl) { URL.revokeObjectURL(viewUrl); viewUrl = null; $("#view").removeAttribute("src"); }
  eng?.release(); cur = -1; setMode("gallery");
  if (refresh.dirty) { refresh.dirty = false; renderGallery(); }
}

// ------------------------------------------------------------------ edit: starts only when the button is tapped
async function startEdit() {
  const i = cur, p = photos[i]; if (!p) return;
  $("#busy").hidden = false;
  try { eng ||= new Engine($("#canvas")); }
  catch (e) { $("#busy").hidden = true; toast(`Este aparelho não consegue rodar o editor: ${e.message}`, true); return; }
  let bm;
  try { bm = await createImageBitmap(await fileOf(p), { imageOrientation: "from-image" }); }
  catch { $("#busy").hidden = true; toast(`Não consegui abrir ${p.name} para editar.`, true); return; }
  if (cur !== i || mode !== "view") { bm.close(); $("#busy").hidden = true; return; }
  eng.setImage(bm);
  p.st = eng.stats();
  if ("FaceDetector" in window && p.faces == null) {   // Chrome on Android: face detection done by the phone itself
    try { p.faces = (await new window.FaceDetector({ fastMode: true, maxDetectedFaces: 8 }).detect(bm)).length; } catch { /* not available here */ }
  }
  bm.close();
  if (p.faces != null) p.st.faces = p.faces;
  p.cat = style.catOf(p.st);
  renderAdj();
  applyPreset("Meu estilo");   // always starts with the default automatic edit; other profiles are one tap away
  view = { z: 1, x: 0, y: 0 }; applyView();
  setMode("edit"); history.pushState({ m: "edit" }, ""); $("#busy").hidden = true;
  if (eng.reduced && !startEdit.warned) { startEdit.warned = true; toast("Foto maior que o limite deste aparelho: ela é salva um pouco menor que a original."); }
  draw();
}
// A few basic adjustments on top of the automatic edit (they stay when the profile changes).
const ADJ = [["exposure", "Brilho", -1, 1, 0.02], ["contrast", "Contraste", -50, 50, 1], ["highlights", "Realces (claros)", -100, 100, 1], ["shadows", "Sombras (escuros)", -100, 100, 1]];
const fmtAdj = (k, v) => (v > 0 ? "+" : "") + (k === "exposure" ? v.toFixed(2).replace(".", ",") : Math.round(v));
function mix(p) {
  p.edits = { ...p.base };
  for (const [k, , min, max] of ADJ) p.edits[k] = Math.max(k === "exposure" ? -2 : -100, Math.min(k === "exposure" ? 2 : 100, (p.base[k] || 0) + (p.adj?.[k] || 0)));
}
function renderAdj() {
  const p = photos[cur]; p.adj = {};
  const el = $("#adj");
  el.innerHTML = ADJ.map(([k, label, min, max, step]) => `<label class="sl" data-k="${k}"><span class="lb">${label}</span><output>0</output><input type="range" min="${min}" max="${max}" step="${step}" value="0"></label>`).join("");
  el.querySelectorAll(".sl").forEach((row) => {
    const k = row.dataset.k, inp = row.querySelector("input"), out = row.querySelector("output");
    inp.oninput = () => { const v = +inp.value; p.adj[k] = v; out.textContent = fmtAdj(k, v); row.classList.toggle("on", !!v); $("#adjReset").classList.toggle("off", !Object.values(p.adj).some(Boolean)); mix(p); draw(); };
  });
  $("#adjReset").classList.add("off");
  $("#adjReset").onclick = () => { el.querySelectorAll("input").forEach((i) => { i.value = 0; i.oninput(); }); };
}
function applyPreset(name) {
  const p = photos[cur]; if (!p?.st) return;
  const a = style.auto(p.st, name);
  p.base = a.edits; p.preset = name; p.origin = "auto"; persist(p);
  mix(p);
  $("#enote").textContent = `${name === "Meu estilo" ? "Edição automática" : name}: ${a.why.join("; ")}.`;
  $("#presets").innerHTML = style.PRESETS.map((n) => `<button data-p="${n}" aria-pressed="${n === name}">${n}</button>`).join("");
  $(`#presets [aria-pressed="true"]`)?.scrollIntoView({ inline: "center", block: "nearest" });
  draw();
}
function draw() {
  if (raf || mode !== "edit") return;
  raf = requestAnimationFrame(() => {
    raf = 0; const p = photos[cur]; if (!p?.edits || mode !== "edit") return;
    const st = $("#stage").getBoundingClientRect(), dpr = Math.min(window.devicePixelRatio || 1, 3);
    eng.render(p.edits, Math.min(2400, Math.max(st.width, st.height) * dpr * Math.min(view.z, 2)), { original: before });
    $("#tag").hidden = !before;
  });
}
function applyView() { const t = `translate(${view.x}px, ${view.y}px) scale(${view.z})`; $("#canvas").style.transform = t; $("#view").style.transform = t; }
function flush() {}

// ------------------------------------------------------------------ touch: pinch to zoom, drag to pan (or to move the crop)
function bindStage() {
  const st = $("#stage"), pts = new Map(); let d0 = 0, z0 = 1, lastTap = 0;
  st.addEventListener("pointerdown", (e) => {
    if (e.target.closest("button") || mode === "gallery") return;
    st.setPointerCapture(e.pointerId); pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 2) { const [a, b] = [...pts.values()]; d0 = Math.hypot(a.x - b.x, a.y - b.y); z0 = view.z; }
    const t = Date.now();
    if (pts.size === 1 && t - lastTap < 300) { view = view.z > 1 ? { z: 1, x: 0, y: 0 } : { z: 2.5, x: 0, y: 0 }; applyView(); draw(); }
    lastTap = t;
  });
  st.addEventListener("pointermove", (e) => {
    const p = pts.get(e.pointerId); if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y; p.x = e.clientX; p.y = e.clientY;
    if (pts.size === 2) {
      const [a, b] = [...pts.values()], d = Math.hypot(a.x - b.x, a.y - b.y);
      view.z = Math.min(8, Math.max(1, z0 * d / (d0 || 1))); if (view.z === 1) { view.x = 0; view.y = 0; }
      applyView(); draw();
    } else if (view.z > 1) { view.x += dx; view.y += dy; applyView(); }
  });
  const up = (e) => { pts.delete(e.pointerId); };
  st.addEventListener("pointerup", up); st.addEventListener("pointercancel", up);
  const hold = $("#before");
  const set = (v) => { before = v; hold.setAttribute("aria-pressed", v); draw(); };
  hold.addEventListener("pointerdown", (e) => { e.preventDefault(); set(true); });
  for (const ev of ["pointerup", "pointerleave", "pointercancel"]) hold.addEventListener(ev, () => set(false));
}

// ------------------------------------------------------------------ save: full size JPEG with the original's EXIF
async function exifOf(file) {
  // the APP1 "Exif" block of the original JPEG, with the orientation set to upright (the pixels already are)
  try {
    const buf = new Uint8Array(await file.slice(0, 262144).arrayBuffer());
    if (buf[0] !== 0xff || buf[1] !== 0xd8) return null;
    let i = 2;
    while (i + 4 < buf.length && buf[i] === 0xff) {
      const m = buf[i + 1], len = (buf[i + 2] << 8) | buf[i + 3];
      if (m === 0xe1 && String.fromCharCode(...buf.slice(i + 4, i + 8)) === "Exif" && i + 2 + len <= buf.length) {
        const seg = buf.slice(i, i + 2 + len), t = 10, le = seg[t] === 0x49;
        const u16 = (o) => (le ? seg[o] | (seg[o + 1] << 8) : (seg[o] << 8) | seg[o + 1]);
        const u32 = (o) => (le ? (seg[o] | (seg[o + 1] << 8) | (seg[o + 2] << 16) | (seg[o + 3] << 24)) >>> 0 : ((seg[o] << 24) | (seg[o + 1] << 16) | (seg[o + 2] << 8) | seg[o + 3]) >>> 0);
        const ifd = t + u32(t + 4), n = u16(ifd);
        for (let j = 0; j < n; j++) { const o = ifd + 2 + j * 12; if (o + 12 <= seg.length && u16(o) === 0x0112) { seg[o + 8] = le ? 1 : 0; seg[o + 9] = le ? 0 : 1; } }
        // drop the camera's embedded preview (second directory): it is the unedited, unrotated picture, and apps
        // such as WhatsApp show it in their picker, so the photo looked sideways there
        const next = ifd + 2 + n * 12; if (next + 4 <= seg.length) seg.fill(0, next, next + 4);
        return seg;
      }
      if (m === 0xda) break;
      i += 2 + len;
    }
  } catch { /* no EXIF: save without it */ }
  return null;
}
async function saveCurrent() {
  const p = photos[cur]; if (!p?.edits || mode !== "edit") return;
  flush(); $("#busyText").textContent = "Salvando…"; $("#busy").hidden = false; await new Promise((r) => setTimeout(r, 30));
  const t0 = performance.now(), secs = () => ((performance.now() - t0) / 1000).toFixed(1).replace(".", ",") + " s";
  try {
    eng.render(p.edits, 0);
    let blob = await new Promise((res) => eng.canvas.toBlob(res, "image/jpeg", 0.93));
    if (!blob) throw new Error("o aparelho não conseguiu gerar a imagem nesse tamanho");
    const ex = await exifOf(await fileOf(p));
    if (ex) { const b = new Uint8Array(await blob.arrayBuffer()); blob = new Blob([b.slice(0, 2), ex, b.slice(2)], { type: "image/jpeg" }); }
    const name = p.name.replace(/\.[^.]+$/, "") + "_revela.jpg";
    const file = new File([blob], name, { type: "image/jpeg" });
    if (NATIVE) {   // straight into the gallery, album Revela
      const buf = new Uint8Array(await blob.arrayBuffer()); let ok = NATIVE.saveBegin(name);
      for (let i = 0; ok && i < buf.length; i += 393216) { let s = ""; const part = buf.subarray(i, i + 393216); for (let j = 0; j < part.length; j += 32768) s += String.fromCharCode.apply(null, part.subarray(j, j + 32768)); ok = NATIVE.saveChunk(btoa(s)); }
      if (!(ok && NATIVE.saveEnd())) throw new Error("o celular recusou a gravação");
      toast(`Salva na galeria, álbum Revela (${secs()}): ${name}`);
    } else if (navigator.canShare?.({ files: [file] }) && matchMedia("(pointer: coarse)").matches) {
      try { await navigator.share({ files: [file], title: name }); }
      catch (e) { if (e.name !== "AbortError") download(blob, name); }
    } else download(blob, name);
  } catch (e) { toast(`Não foi possível salvar: ${e.message}`, true); }
  $("#busy").hidden = true; $("#busyText").textContent = ""; draw();
}
function download(blob, name) {
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  toast(`Salva em Downloads: ${name}`);
}

// ------------------------------------------------------------------ start
async function start() {
  const canFolder = !NATIVE && "showDirectoryPicker" in window;
  // older browsers: a folder input gives the same list of files (asked again on every visit)
  const dirIn = $("#dir"), oldFolder = !canFolder && "webkitdirectory" in dirIn;
  dirIn.onchange = () => { photos = []; addFiles(dirIn.files); dirIn.value = ""; };
  for (const b of document.querySelectorAll("[data-folder]")) { b.hidden = !canFolder && !oldFolder; b.onclick = canFolder ? openFolder : () => dirIn.click(); }
  if (!canFolder && !oldFolder) $("#how").textContent = "Este navegador não deixa abrir uma pasta inteira. Toque em Escolher fotos e marque as que quiser ver aqui.";
  const pick = $("#file");
  for (const b of document.querySelectorAll("[data-pick]")) b.onclick = () => pick.click();
  pick.onchange = () => { addFiles(pick.files); pick.value = ""; };
  $("#grid").onclick = (e) => { const b = e.target.closest("button[data-i]"); if (b) openPhoto(+b.dataset.i); };
  // the phone's back gesture (and the Voltar button) go one screen back instead of leaving the app
  $("#back").onclick = () => history.back();
  addEventListener("popstate", () => { if (mode === "edit") openPhoto(cur, false); else if (mode === "view") showGallery(); });
  $("#presets").onclick = (e) => { const b = e.target.closest("button[data-p]"); if (b) applyPreset(b.dataset.p); };
  $("#editBtn").onclick = startEdit;
  $("#save").onclick = saveCurrent;
  $("#gallery").addEventListener("scroll", (e) => { const el = e.currentTarget; if (el.scrollTop + el.clientHeight > el.scrollHeight - 1200) more(); }, { passive: true });
  bindStage(); setMode("gallery");
  addEventListener("resize", draw);
  addEventListener("pagehide", flush);
  document.addEventListener("visibilitychange", () => { if (document.hidden) flush(); });
  if (!NATIVE && "serviceWorker" in navigator && isSecureContext) navigator.serviceWorker.register("sw.js").catch(() => {});
  window.revela = { addFiles, useDir, refresh, photos: () => photos, eng: () => eng, mode: () => mode };   // for tests
  if (NATIVE) {   // Android app: no folders to choose, the whole gallery after one permission
    $("#ver").textContent = "app " + NATIVE.version();
    document.querySelectorAll(".gal, #empty [data-pick]").forEach((b) => { b.hidden = true; });
    $("#how").textContent = "Permita o acesso às fotos para ver toda a galeria aqui. Escolha “Permitir tudo”. Nada sai do aparelho (o app nem tem acesso à internet) e as originais não são alteradas.";
    const b = $("#empty [data-folder]"); b.hidden = false; b.textContent = "Permitir acesso às fotos"; b.onclick = () => NATIVE.requestPermission();
    window.revelaPermission = nativeLoad;
    window.revelaResume = () => { if (NATIVE.hasPermission() || photos.length) nativeLoad(); };
    await nativeLoad();
    return;
  }
  // what was here last time shows at once; then only new photos are looked for
  {
    dirs = (await idb("kv", "readonly", (s) => s.get("dirs"))) || [];
    let list = dirs.length ? await idb("kv", "readonly", (s) => s.get("list")) : null;
    if (!dirs.length) {   // from the version that knew a single folder
      const one = await idb("kv", "readonly", (s) => s.get("dir"));
      if (one) { dirs = [one]; list = ((await idb("kv", "readonly", (s) => s.get("list"))) || []).map((x) => ({ ...x, path: one.name + "/" + x.path })); idb("kv", "readwrite", (s) => s.put(dirs, "dirs")); idb("kv", "readwrite", (s) => s.delete("dir")); }
    }
    if (list?.length) { const st = stored(); photos = list.map((x) => ({ ...x, edits: null, origin: (st[x.key] || {}).origin || null })); renderGallery(); }
    if (dirs.length) {
      granted = true;
      for (const d of dirs) { try { if ((await d.queryPermission({ mode: "read" })) !== "granted") granted = false; } catch { granted = false; } }
      if (granted) refresh();
      else { const b = $("#perm"); b.hidden = false; b.onclick = ensurePerm; setStatus("toque em Atualizar para ver as novas"); }
    }
  }
}

start();
