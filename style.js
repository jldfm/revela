// Edição automática no celular, com o estilo que o Revela do PC aprendeu (style-data.js).
// Dois passos, como no PC: 1) aproximar a foto do visual das suas fotos de referência;
// 2) somar o que as suas escolhas e ajustes ensinaram, por tipo de foto (com pessoas / sem pessoas).
import { STYLE } from "./style-data.js";
import { defaults } from "./engine.js";

// O PC aprende sobre RAW; a foto do celular já vem tratada pelo aparelho, então só parte do ajuste se aplica.
const PC_STRENGTH = 0.4;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
// people: faces found by the phone's own detector when the browser has one; else a rough guess from skin colour
export const catOf = (st) => ((st.faces != null ? st.faces > 0 : st.skin > 0.25) ? "pessoas" : "objetos");

// The same profiles as on the PC ("Meu estilo" is the default), adapted to photos that are already processed.
export const PRESETS = ["Meu estilo", "Natal", "Autêntico", "Natural", "Vivo", "Suave", "Quente", "Preto e branco", "Original"];
const FIXED = {
  "Autêntico": { exposure: -0.12, contrast: 8, highlights: -20, blacks: -6, clarity: 12, vibrance: 4, saturation: -2, vignette: -20, sharpness: 12, temp: 2 },
  "Natural": { vibrance: 8, clarity: 5, sharpness: 8 },
  "Vivo": { contrast: 22, vibrance: 28, saturation: 5, clarity: 12, sharpness: 12 },
  "Suave": { contrast: -15, highlights: -20, shadows: 20, clarity: -8, vibrance: 5 },
  "Quente": { temp: 18, tint: 2, contrast: 10, vibrance: 12, sharpness: 8 },
  "Preto e branco": { saturation: -100, contrast: 25, clarity: 15, sharpness: 12 },
  "Original": {},
};
export function auto(st, preset = "Meu estilo") {
  if (FIXED[preset]) return { edits: Object.assign(defaults(), FIXED[preset]), cat: catOf(st), why: [preset === "Original" ? "sem edição" : `perfil ${preset}`] };
  const e = defaults(), T = STYLE.target, cat = catOf(st), why = [];
  // 1) towards the reference look; a photo that is already close barely moves
  const soft = (v, dead, lim) => clamp(Math.sign(v) * Math.max(0, Math.abs(v) - dead), -lim, lim);
  e.exposure = soft(Math.log2((T.mid + 0.02) / (st.mid + 0.02)) * 0.35, 0.12, 0.45);
  e.blacks = soft((T.lo - st.lo) * 60, 6, 12);
  e.whites = soft((T.hi - st.hi) * 50, 5, 12);
  e.contrast = soft((T.spread - st.spread) * 40, 5, 10);
  e.vibrance = soft((T.sat - st.sat) * 80, 5, 14);
  e.temp = soft((T.warm - st.warm) * 40, 3, 8);
  e.sharpness = 8; e.vignette = -6;
  why.push(`visual das suas ${STYLE.n} fotos de referência`);
  // 2) what the PC learned from your choices and manual adjustments
  const pc = STYLE.pc?.[cat] || {};
  for (const k in pc) {
    if (k === "mired") e.temp += -pc[k] * 0.5 * PC_STRENGTH;          // lower mired = warmer
    else if (k in e && !k.startsWith("noise")) e[k] += pc[k] * PC_STRENGTH;
  }
  if (STYLE.choices) why.push(`${STYLE.choices} escolhas e ajustes em ${STYLE.tweaks} fotos no PC`);
  if (cat === "pessoas") { e.skin_warmth = -6; why.push("pessoas: pele menos amarela"); }
  if (preset === "Natal") {   // golden room, natural people; a room that is already golden gets less
    const keepW = clamp(1 - (st.warm - 0.20) / 0.18, 0.3, 1);
    if (cat === "pessoas") { e.bg_warmth = 52 * keepW; e.skin_warmth = -12; e.exposure += 0.08; e.contrast -= 6; why.push("Natal: fundo mais quente, pele natural"); }
    else { e.bg_warmth = 36 * keepW; e.contrast += 8; e.vibrance += 8; e.clarity += 8; why.push("Natal: fundo mais quente, mais contraste e cor"); }
    e.vignette = -22;
  }
  // bright areas close to burning (a face in direct sun): hold the highlights back
  if (st.hi > T.hi + 0.06) { e.highlights -= clamp((st.hi - T.hi - 0.06) * 300, 0, 40); why.push("realces contidos"); }
  // a photo that is already contrasty or vivid takes less of it
  if (st.spread > T.spread) { e.contrast *= 0.5; e.blacks *= 0.5; }
  if (st.sat > T.sat) e.vibrance *= 0.5;
  for (const k in e) if (typeof e[k] === "number" && !k.startsWith("crop_")) e[k] = k === "exposure" ? clamp(Math.round(e[k] * 100) / 100, -2, 2) : clamp(Math.round(e[k]), -100, 100);
  return { edits: e, cat, why };
}
