// O "seu estilo" no celular: parte das referências medidas no PC (style-data.js) e aprende com o que você
// escolhe e ajusta aqui. O aprendizado fica guardado só neste aparelho (localStorage).
import { REFS } from "./style-data.js";
import { defaults } from "./engine.js";

const KEY = "revela.learn.v1";
const LIMITS = { exposure: 0.6, contrast: 35, highlights: 40, shadows: 40, whites: 30, blacks: 30, clarity: 25,
  vibrance: 35, saturation: 20, temp: 30, tint: 12, sharpness: 30, bg_warmth: 40, skin_warmth: 25, vignette: 30 };
export const VARIANTS = [
  ["estilo", "Seu estilo", "o que o Revela aprendeu até agora", {}],
  ["clara", "Mais clara e suave", "mais luz, sombras abertas", { exposure: 0.25, contrast: -12, shadows: 15, blacks: 8 }],
  ["contraste", "Mais contraste", "pretos profundos, mais presença", { exposure: -0.08, contrast: 14, blacks: -10, clarity: 6 }],
  ["quente", "Mais quente e viva", "tom dourado, cores fortes", { temp: 16, vibrance: 12, saturation: 4 }],
  ["fria", "Mais fria e limpa", "tom neutro, cores contidas", { temp: -14, vibrance: -8, saturation: -5, contrast: 4 }],
];
export const PROFILES = ["Meu estilo", "Natal", "Vivo", "Suave", "Preto e branco", "Original"];
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

function load() {
  try { return Object.assign({ choices: [], tweaks: [] }, JSON.parse(localStorage.getItem(KEY) || "{}")); }
  catch { return { choices: [], tweaks: [] }; }
}
function save(d) { try { localStorage.setItem(KEY, JSON.stringify(d)); } catch { /* storage full or blocked: keep working */ } }

// What the choices and the manual adjustments taught, rebuilt from the lists (one entry per photo: the last wins).
function learned(d, cat) {
  const learn = {}, amp = {};
  const add = (scope, k, v) => { const o = (learn[scope] ||= {}); o[k] = clamp((o[k] || 0) + v, -LIMITS[k], LIMITS[k]); };
  for (const c of d.choices) {
    const delta = VARIANTS.find((v) => v[0] === c.key)?.[3]; if (!delta) continue;
    const a = amp[c.cat] ?? 1;
    for (const k in delta) { add(c.cat, k, 0.5 * a * delta[k]); add("global", k, 0.2 * a * delta[k]); }
    amp[c.cat] = c.key === "estilo" ? Math.max(0.45, a * 0.85) : Math.min(1.2, a * 1.05);
  }
  // manual adjustments: average over the decided photos, shrunk towards zero (a one-off weighs little)
  const acc = {};
  for (const t of d.tweaks) for (const scope of [t.cat, "global"]) {
    const a = (acc[scope] ||= { n: 0, s: {} }); a.n++;
    for (const k in t.m) a.s[k] = (a.s[k] || 0) + t.m[k];
  }
  const tw = (scope, k) => (acc[scope] ? (acc[scope].s[k] || 0) / (acc[scope].n + 2) : 0);
  const out = {};
  for (const k in LIMITS) {
    const v = (learn[cat]?.[k] || 0) + (learn.global?.[k] || 0) + 0.7 * tw(cat, k) + 0.3 * tw("global", k);
    if (Math.abs(v) > 1e-4) out[k] = clamp(v, -LIMITS[k], LIMITS[k]);
  }
  return { offs: out, amp: amp[cat] ?? 1, tweak: Object.fromEntries(Object.keys(LIMITS).map((k) => [k, 0.7 * tw(cat, k) + 0.3 * tw("global", k)])) };
}

// people: faces found by the phone's own detector when the browser has one; else a rough guess from skin colour
export const catOf = (st) => ((st.faces != null ? st.faces > 0 : st.skin > 0.25) ? "pessoas" : "objetos");
export const CAT_NAMES = { pessoas: "foto com pessoas", objetos: "objetos, comida e lugares" };

function addTo(e, offs, k = 1) {
  for (const key in offs) if (key in e && typeof e[key] === "number") e[key] += offs[key] * k;
  return e;
}
function tidy(e) {
  for (const k in e) if (typeof e[k] === "number" && !k.startsWith("crop_")) e[k] = k === "exposure" ? Math.round(e[k] * 100) / 100 : Math.round(e[k]);
  return e;
}

// Automatic edit of one photo. st = engine.stats() of the unedited photo; keep = geometry to preserve.
export function auto(profile, st, keep = {}) {
  const e = defaults(), T = REFS.target, cat = catOf(st);
  const why = [];
  if (profile === "Meu estilo" || profile === "Natal") {
    // pull the photo part of the way towards the look of the reference photos
    // (gently: the references ARE phone photos you like untouched, so a normal photo should barely move;
    //  only one that is clearly off - too dark, flat, washed out - gets a visible correction)
    const soft = (v, dead, lim) => clamp(Math.sign(v) * Math.max(0, Math.abs(v) - dead), -lim, lim);
    e.exposure = soft(Math.log2((T.mid + 0.02) / (st.mid + 0.02)) * 0.35, 0.12, 0.45);
    e.blacks = soft((T.lo - st.lo) * 60, 6, 12);
    e.whites = soft((T.hi - st.hi) * 50, 5, 12);
    e.contrast = soft((T.spread - st.spread) * 40, 5, 10);
    e.vibrance = soft((T.sat - st.sat) * 80, 5, 14);
    e.temp = soft((T.warm - st.warm) * 40, 3, 8);
    e.clarity = 4; e.sharpness = 8; e.vignette = -6;
    why.push(`aproximada das suas ${REFS.n} fotos de referência`);
    const L = learned(load(), cat);
    if (Object.keys(L.offs).length) { addTo(e, L.offs); why.push("ajustada pelo que você já escolheu e mexeu neste celular"); }
    if (profile === "Natal") {
      // a room that is already golden needs little extra warmth
      const keepW = clamp(1 - (st.warm - 0.20) / 0.18, 0.3, 1);
      if (cat === "pessoas") {
        e.bg_warmth = Math.round(52 * keepW); e.skin_warmth = -12; e.exposure += 0.08; e.contrast -= 6; e.clarity -= 4;
        why.push("Natal com pessoas: fundo mais quente e suave, pele menos amarela");
      } else {
        e.bg_warmth = Math.round(36 * keepW); e.contrast += 8; e.vibrance += 8; e.clarity += 10;
        why.push("Natal sem pessoas: mais contraste e cor");
      }
      e.vignette = -22;
    }
  } else if (profile === "Vivo") Object.assign(e, { contrast: 22, vibrance: 30, saturation: 5, clarity: 14, sharpness: 20 });
  else if (profile === "Suave") Object.assign(e, { contrast: -15, highlights: -20, shadows: 20, clarity: -8, vibrance: 5 });
  else if (profile === "Preto e branco") Object.assign(e, { saturation: -100, contrast: 25, clarity: 15, sharpness: 20 });
  for (const k in keep) e[k] = keep[k];
  for (const k in LIMITS) if (k in e) e[k] = clamp(e[k], k === "exposure" ? -2 : -100, k === "exposure" ? 2 : 100);
  return { edits: tidy(e), cat, why };
}

export function variants(base, cat) {
  const amp = learned(load(), cat).amp;
  return VARIANTS.map(([key, name, desc, delta]) => ({ key, name, desc, edits: tidy(addTo({ ...base }, delta, amp)) }));
}

// The reference point kept with the photo: what the user changes afterwards is measured against it.
export function baseOf(e, cat) {
  const v = {}; for (const k in LIMITS) v[k] = e[k] || 0;
  return { v, cat, m: learned(load(), cat).tweak };
}
export function choose(photo, key, cat) {
  const d = load();
  d.choices = d.choices.filter((c) => c.photo !== photo).concat({ photo, key, cat, t: Date.now() }).slice(-2000);
  save(d);
}
export function tweak(photo, base, e) {
  if (!base) return;
  const m = {}; let n = 0;
  for (const k in base.v) {
    const dv = (e[k] || 0) - base.v[k];
    const v = (base.m?.[k] || 0) + dv;
    if (Math.abs(dv) > 1e-6) n++;
    if (Math.abs(v) > 1e-6) m[k] = clamp(v, -LIMITS[k], LIMITS[k]);
  }
  const d = load();
  d.tweaks = d.tweaks.filter((t) => t.photo !== photo).concat({ photo, cat: base.cat, m, n, t: Date.now() }).slice(-2000);
  save(d);
}
export function summary() {
  const d = load();
  return { refs: REFS.n, choices: d.choices.length, tweaks: d.tweaks.filter((t) => t.n).length };
}
export function forget() { try { localStorage.removeItem(KEY); } catch { /* nothing stored */ } }
