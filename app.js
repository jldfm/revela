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
const fileOf = async (p) => (p.file ||= await p.handle.getFile());

// ------------------------------------------------------------------ gallery
async function openFolder() {
  let dir;
  try { dir = await window.showDirectoryPicker({ id: "revela-fotos", mode: "read", startIn: "pictures" }); }
  catch (e) { if (e.name !== "AbortError") toast("Não foi possível abrir a pasta.", true); return; }
  await idb("kv", "readwrite", (s) => s.put(dir, "dir"));
  await loadFolder(dir);
}
async function loadFolder(dir) {
  $("#gstatus").textContent = "Lendo a pasta…";
  const found = [];
  async function walk(d, depth) {
    for await (const h of d.values()) {
      if (found.length >= 6000) return;
      if (h.kind === "file" && IMG_RE.test(h.name)) found.push(h);
      else if (h.kind === "directory" && depth < 2 && !h.name.startsWith(".")) await walk(h, depth + 1);
    }
  }
  try { await walk(dir, 0); } catch { toast("Não consegui ler essa pasta.", true); }
  const st = stored(), list = [];
  for (let i = 0; i < found.length; i++) {   // only name, size and date are read here: no photo is decoded
    try {
      const f = await found[i].getFile(), key = `${f.name}|${f.size}|${f.lastModified}`, s = st[key] || {};
      list.push({ key, name: f.name, time: f.lastModified, handle: found[i], edits: null, origin: s.origin || null });
    } catch { /* a file that went away */ }
    if (i % 200 === 199) $("#gstatus").textContent = `Lendo a pasta… ${i + 1} de ${found.length}`;
  }
  photos = list.sort((a, b) => b.time - a.time);
  renderGallery(dir.name);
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
  $("#gstatus").textContent = photos.length ? `${photos.length} foto${photos.length === 1 ? "" : "s"}${folder ? ` em ${folder}` : ""}, das mais novas para as mais antigas` : "";
  const g = $("#grid");
  g.innerHTML = photos.map((p, i) => `<button data-i="${i}" aria-label="${esc(p.name)}"><img alt="" decoding="async">${badge(p)}</button>`).join("");
  thumbIO?.disconnect();
  thumbIO = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) { thumbIO.unobserve(e.target); queueThumb(+e.target.dataset.i, e.target); } }, { root: $("#gallery"), rootMargin: "300px" });
  g.querySelectorAll("button").forEach((b) => thumbIO.observe(b));
}
// thumbnails: only for what is on screen, two at a time, and kept on the phone so the next visit is instant
const tq = []; let trun = 0;
function queueThumb(i, el) { tq.push([i, el]); pump(); }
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
      } catch { el.classList.add("nothumb"); el.title = "Formato que este navegador não lê"; }
      trun--; pump();
    })();
  }
}

// ------------------------------------------------------------------ open a photo: just look at it (no processing)
async function openPhoto(i) {
  const p = photos[i]; if (!p) return;
  cur = i; setMode("view");
  $("#name").textContent = p.name;
  let f; try { f = await fileOf(p); } catch { toast("Não consegui abrir essa foto.", true); return showGallery(); }
  if (viewUrl) URL.revokeObjectURL(viewUrl);
  viewUrl = URL.createObjectURL(f);
  const im = $("#view"); im.src = viewUrl;
  im.onerror = () => { toast("O navegador do celular não lê esse formato (HEIC, por exemplo).", true); };
  view = { z: 1, x: 0, y: 0 }; applyView();
  $("#vnote").textContent = p.origin ? "Você já editou esta foto antes. Aqui você vê a original." : "Original. Nada é processado até você tocar em Editar.";
}
function showGallery() {
  flush();
  if (cur >= 0) { const b = $(`#grid button[data-i="${cur}"]`); if (b && !b.querySelector(".bd")) b.insertAdjacentHTML("beforeend", badge(photos[cur])); }
  if (viewUrl) { URL.revokeObjectURL(viewUrl); viewUrl = null; $("#view").removeAttribute("src"); }
  eng?.release(); cur = -1; setMode("gallery");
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
  const a = style.auto(p.st);   // always the automatic edit: nothing to adjust by hand
  p.edits = a.edits; p.origin = "auto"; persist(p);
  $("#enote").textContent = `Editada automaticamente: ${a.why.join("; ")}.`;
  view = { z: 1, x: 0, y: 0 }; applyView();
  setMode("edit"); $("#busy").hidden = true;
  if (eng.reduced && !startEdit.warned) { startEdit.warned = true; toast("Foto maior que o limite deste aparelho: ela é salva um pouco menor que a original."); }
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
  flush(); $("#busy").hidden = false; await new Promise((r) => setTimeout(r, 30));
  try {
    eng.render(p.edits, 0);
    let blob = await new Promise((res) => eng.canvas.toBlob(res, "image/jpeg", 0.93));
    if (!blob) throw new Error("o aparelho não conseguiu gerar a imagem nesse tamanho");
    const ex = await exifOf(await fileOf(p));
    if (ex) { const b = new Uint8Array(await blob.arrayBuffer()); blob = new Blob([b.slice(0, 2), ex, b.slice(2)], { type: "image/jpeg" }); }
    const name = p.name.replace(/\.[^.]+$/, "") + "_revela.jpg";
    const file = new File([blob], name, { type: "image/jpeg" });
    if (navigator.canShare?.({ files: [file] }) && matchMedia("(pointer: coarse)").matches) {
      try { await navigator.share({ files: [file], title: name }); }
      catch (e) { if (e.name !== "AbortError") download(blob, name); }
    } else download(blob, name);
  } catch (e) { toast(`Não foi possível salvar: ${e.message}`, true); }
  $("#busy").hidden = true; draw();
}
function download(blob, name) {
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  toast(`Salva em Downloads: ${name}`);
}

// ------------------------------------------------------------------ start
async function start() {
  const canFolder = "showDirectoryPicker" in window;
  // older browsers: a folder input gives the same list of files (asked again on every visit)
  const dirIn = $("#dir"), oldFolder = !canFolder && "webkitdirectory" in dirIn;
  dirIn.onchange = () => { photos = []; addFiles(dirIn.files); dirIn.value = ""; };
  for (const b of document.querySelectorAll("[data-folder]")) { b.hidden = !canFolder && !oldFolder; b.onclick = canFolder ? openFolder : () => dirIn.click(); }
  if (!canFolder && !oldFolder) $("#how").textContent = "Este navegador não deixa abrir uma pasta inteira. Toque em Escolher fotos e marque as que quiser ver aqui.";
  const pick = $("#file");
  for (const b of document.querySelectorAll("[data-pick]")) b.onclick = () => pick.click();
  pick.onchange = () => { addFiles(pick.files); pick.value = ""; };
  $("#grid").onclick = (e) => { const b = e.target.closest("button[data-i]"); if (b) openPhoto(+b.dataset.i); };
  $("#back").onclick = () => (mode === "edit" ? (flush(), openPhoto(cur)) : showGallery());
  $("#editBtn").onclick = startEdit;
  $("#save").onclick = saveCurrent;
  bindStage(); setMode("gallery");
  addEventListener("resize", draw);
  addEventListener("pagehide", flush);
  document.addEventListener("visibilitychange", () => { if (document.hidden) flush(); });
  if ("serviceWorker" in navigator && isSecureContext) navigator.serviceWorker.register("sw.js").catch(() => {});
  window.revela = { addFiles, photos: () => photos, eng: () => eng, mode: () => mode };   // for tests
  // the folder you gave access to last time: one tap brings it back (the browser asks again for permission)
  if (canFolder) {
    const dir = await idb("kv", "readonly", (s) => s.get("dir"));
    if (dir) {
      const b = $("#reopen"); b.hidden = false; b.textContent = `Abrir de novo: ${dir.name}`;
      b.onclick = async () => {
        try { if ((await dir.requestPermission({ mode: "read" })) !== "granted") return; } catch { return; }
        loadFolder(dir);
      };
    }
  }
}
start();
