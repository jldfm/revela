// Revela no celular: motor de edição em WebGL2. Tudo roda no aparelho; nenhuma foto sai dele.
// Mesma ideia do motor do PC (exposição em luz linear, curva de tons na luminância, sombras/realces com máscara
// suave, claridade por contraste local, calor separado para pele e fundo), simplificado para JPEG/HEIC do celular.

export const SLIDERS = {
  exposure: ["Exposição", -2, 2, 0.02, 0], contrast: ["Contraste", -100, 100, 1, 0],
  highlights: ["Realces", -100, 100, 1, 0], shadows: ["Sombras", -100, 100, 1, 0],
  whites: ["Brancos", -100, 100, 1, 0], blacks: ["Pretos", -100, 100, 1, 0],
  temp: ["Temperatura", -100, 100, 1, 0], tint: ["Matiz", -100, 100, 1, 0],
  vibrance: ["Vibração", -100, 100, 1, 0], saturation: ["Saturação", -100, 100, 1, 0],
  bg_warmth: ["Calor do fundo", -100, 100, 1, 0], skin_warmth: ["Calor da pele", -100, 100, 1, 0],
  clarity: ["Claridade", -100, 100, 1, 0], sharpness: ["Nitidez", 0, 100, 1, 0],
  vignette: ["Vinheta", -100, 100, 1, 0],
  crop_angle: ["Rotação", -45, 45, 0.1, 0],
};
export const GROUPS = {
  luz: ["exposure", "contrast", "highlights", "shadows", "whites", "blacks"],
  cor: ["temp", "tint", "vibrance", "saturation", "bg_warmth", "skin_warmth"],
  detalhe: ["clarity", "sharpness", "vignette"],
};
export const GEOM = ["crop_angle", "crop_aspect", "crop_scale", "crop_cx", "crop_cy"];
export const defaults = () => {
  const e = {}; for (const k in SLIDERS) e[k] = SLIDERS[k][4];
  return Object.assign(e, { crop_aspect: "", crop_scale: 1, crop_cx: 0, crop_cy: 0 });
};

const VS = `#version 300 es
in vec2 p; out vec2 uv; out vec2 fp;
uniform vec2 uCenter, uHalf; uniform float uAng; uniform vec2 uFrame;
void main(){
  // p in [-1,1] over the output (the crop). Source point = centre + R(angle) * (p * half), in pixels.
  vec2 q = p * uHalf; float c = cos(uAng), s = sin(uAng);
  vec2 src = uCenter + vec2(c*q.x - s*q.y, s*q.x + c*q.y);
  uv = src / uFrame; fp = p;
  gl_Position = vec4(p.x, -p.y, 0., 1.);
}`;

const FS = `#version 300 es
precision highp float;
in vec2 uv; in vec2 fp; out vec4 o;
uniform sampler2D uImg, uBlur;
uniform vec2 uPx;
uniform float uExp, uCon, uHi, uSh, uWh, uBl, uTemp, uTint, uVib, uSat, uBgW, uSkW, uCla, uShp, uVig, uOrig;
const vec3 LW = vec3(0.2126, 0.7152, 0.0722);
vec3 toLin(vec3 c){ return mix(c/12.92, pow((c+0.055)/1.055, vec3(2.4)), step(0.04045, c)); }
vec3 toSrgb(vec3 c){ c = max(c, 0.); return mix(c*12.92, 1.055*pow(c, vec3(1./2.4))-0.055, step(0.0031308, c)); }
vec3 warm(vec3 c, float w){ return c * exp2(w * vec3(0.36, 0.05, -0.52)); }
float skinMask(vec3 s){
  // skin tones: orange hue, moderate colour, not too dark (an approximation: no AI model on the phone)
  float mx = max(s.r, max(s.g, s.b)), mn = min(s.r, min(s.g, s.b)), ch = mx - mn;
  float sat = ch / (mx + 1e-4);
  float hue = 0.;
  if (ch > 1e-4) { if (mx == s.r) hue = mod((s.g - s.b) / ch, 6.); else if (mx == s.g) hue = (s.b - s.r) / ch + 2.; else hue = (s.r - s.g) / ch + 4.; }
  hue /= 6.;                                   // 0..1, skin ~ 0.02..0.11
  float h = smoothstep(0.0, 0.025, hue) * (1. - smoothstep(0.10, 0.14, hue));
  float sa = smoothstep(0.12, 0.22, sat) * (1. - smoothstep(0.62, 0.78, sat));
  return h * sa * smoothstep(0.18, 0.32, mx);
}
void main(){
  if (uv.x < 0. || uv.y < 0. || uv.x > 1. || uv.y > 1.) { o = vec4(0.12, 0.12, 0.12, 1.); return; }
  vec3 s0 = texture(uImg, uv).rgb;
  if (uOrig > 0.5) { o = vec4(s0, 1.); return; }
  vec3 bl = texture(uBlur, uv).rgb;            // soft copy of the photo: masks for tone, clarity and skin
  float Lb = dot(bl, LW);
  float skin = skinMask(bl) ;
  vec3 c = toLin(s0);
  // white balance + warmth per area, in linear light
  c *= exp2(vec3(0.30, 0.0, -0.42) * uTemp + vec3(0.10, -0.20, 0.10) * uTint);
  c = warm(c, uBgW * (1. - skin) + uSkW * skin);
  c *= exp2(uExp);
  // soft shoulder so pushed highlights roll off instead of clipping
  float m = max(c.r, max(c.g, c.b));
  if (m > 0.8) c *= (0.8 + (m - 0.8) / (1. + (m - 0.8) * 1.6)) / m;
  vec3 v = toSrgb(c);
  // shadows / highlights: gain driven by the soft luminance (keeps local contrast)
  float wS = pow(1. - smoothstep(0.0, 0.55, Lb), 1.4), wH = smoothstep(0.45, 1.0, Lb);
  v *= exp2(uSh * 1.1 * wS - (-uHi) * 0.9 * wH * 1.0);
  // whites / blacks: move the ends
  float bp = -uBl * 0.07, wp = 1. - uWh * 0.14;
  v = (v - bp) / max(0.2, wp - bp);
  // contrast: S curve on luminance around a mid pivot, colour follows
  float L = max(dot(v, LW), 1e-4), g = exp2(uCon * 0.75), pv = 0.45;
  float Lc = clamp(L, 0., 1.);
  float L2 = Lc < pv ? pv * pow(Lc / pv, g) : 1. - (1. - pv) * pow((1. - Lc) / (1. - pv), g);
  v *= mix(1., L2 / L, step(L, 1.));
  // clarity: local contrast against the soft copy, strongest in the midtones
  float L0 = dot(s0, LW);
  v += uCla * 0.9 * (L0 - Lb) * (1. - abs(2. * clamp(L, 0., 1.) - 1.) * 0.7);
  // sharpening: fine detail of the source
  if (uShp > 0.) {
    float a = dot(texture(uImg, uv + vec2(uPx.x, 0.)).rgb + texture(uImg, uv - vec2(uPx.x, 0.)).rgb
                + texture(uImg, uv + vec2(0., uPx.y)).rgb + texture(uImg, uv - vec2(0., uPx.y)).rgb, LW) * 0.25;
    v += uShp * 1.6 * clamp(L0 - a, -0.08, 0.08);
  }
  // colour: vibrance lifts weak colours first and goes easy on skin; saturation moves everything
  L = dot(v, LW);
  float mx = max(v.r, max(v.g, v.b)), mn = min(v.r, min(v.g, v.b));
  float sat = (mx - mn) / (mx + 1e-4);
  float k = 1. + uSat + uVib * (1. - sat) * (1. - 0.5 * skin) * (uVib > 0. ? 1.4 : 1.0);
  v = L + (v - L) * max(k, 0.);
  // vignette
  float r2 = dot(fp, fp) * 0.5;
  v *= 1. + uVig * 0.55 * r2 * r2 * 1.6 + uVig * 0.25 * r2;
  o = vec4(clamp(v, 0., 1.), 1.);
}`;

export class Engine {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = this.gl = canvas.getContext("webgl2", { preserveDrawingBuffer: true, antialias: false, premultipliedAlpha: false });
    if (!gl) throw new Error("Este navegador não tem WebGL2.");
    const sh = (t, src) => { const s = gl.createShader(t); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    const pr = this.prog = gl.createProgram();
    gl.attachShader(pr, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(pr);
    if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(pr));
    gl.useProgram(pr);
    const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(pr, "p"); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    this.u = {}; const n = gl.getProgramParameter(pr, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const a = gl.getActiveUniform(pr, i); this.u[a.name] = gl.getUniformLocation(pr, a.name); }
    this.maxTex = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), 8192);
    this.tex = null; this.blur = null; this.W = 0; this.H = 0;
  }
  _tex(src, unit, filter) {
    const gl = this.gl, t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }
  // bitmap: ImageBitmap (already upright). Larger than the GPU limit is reduced to fit.
  setImage(bitmap) {
    const gl = this.gl;
    for (const t of [this.tex, this.blur]) if (t) gl.deleteTexture(t);
    let src = bitmap, W = bitmap.width, H = bitmap.height;
    const s = Math.min(1, this.maxTex / Math.max(W, H));
    if (s < 1) { const c = new OffscreenCanvas(Math.round(W * s), Math.round(H * s)); c.getContext("2d").drawImage(bitmap, 0, 0, c.width, c.height); src = c; W = c.width; H = c.height; }
    this.W = W; this.H = H; this.reduced = s < 1;
    this.tex = this._tex(src, 0, gl.LINEAR_MIPMAP_LINEAR);   // mipmaps: a 50 MP photo shown small must not alias
    gl.generateMipmap(gl.TEXTURE_2D);
    // soft copy: small and blurred (radius ~ 1/40 of the frame)
    const k = 320 / Math.max(W, H), bc = new OffscreenCanvas(Math.max(8, Math.round(W * k)), Math.max(8, Math.round(H * k)));
    const bx = bc.getContext("2d"); bx.filter = "blur(8px)"; bx.drawImage(src, 0, 0, bc.width, bc.height); bx.filter = "blur(8px)"; bx.drawImage(bc, 0, 0);
    this.blur = this._tex(bc, 1, gl.LINEAR);
    this.small = bc;
  }
  // free the GPU memory of the photo (when leaving the editor)
  release() {
    const gl = this.gl;
    for (const t of [this.tex, this.blur]) if (t) gl.deleteTexture(t);
    this.tex = this.blur = null; this.canvas.width = this.canvas.height = 1;
  }
  // geometry: crop box (output size in source pixels) for edits e
  box(e) {
    const W = this.W, H = this.H, th = (e.crop_angle || 0) * Math.PI / 180, c = Math.abs(Math.cos(th)), s = Math.abs(Math.sin(th));
    const m = String(e.crop_aspect || "").split(":").map(Number), a = m.length === 2 && m[0] > 0 && m[1] > 0 ? m[0] / m[1] : W / H;
    // largest rectangle of aspect a (rotated by th) that fits inside the frame
    const wmax = Math.min(W / (c + s / a), H / (s + c / a));
    const w = wmax * Math.min(1, Math.max(0.1, e.crop_scale ?? 1)), h = w / a;
    const rx = (W - (w * c + h * s)) / 2, ry = (H - (w * s + h * c)) / 2;   // room for the centre to move
    const ox = Math.max(-rx, Math.min(rx, (e.crop_cx || 0) * W)), oy = Math.max(-ry, Math.min(ry, (e.crop_cy || 0) * H));
    return { w, h, th, ox, oy, rx, ry, a };
  }
  // draw at most `long` pixels on the long side (0 = full size). view: {whole:true} shows the uncropped frame.
  render(e, long = 0, opts = {}) {
    if (!this.tex) return;
    const gl = this.gl, u = this.u;
    const b = opts.whole ? { w: this.W, h: this.H, th: 0, ox: 0, oy: 0 } : this.box(e);
    const k = long ? Math.min(1, long / Math.max(b.w, b.h)) : 1;
    const cw = Math.max(1, Math.round(b.w * k)), ch = Math.max(1, Math.round(b.h * k));
    if (this.canvas.width !== cw || this.canvas.height !== ch) { this.canvas.width = cw; this.canvas.height = ch; }
    gl.viewport(0, 0, cw, ch);
    gl.useProgram(this.prog);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tex); gl.uniform1i(u.uImg, 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.blur); gl.uniform1i(u.uBlur, 1);
    gl.uniform2f(u.uFrame, this.W, this.H);
    gl.uniform2f(u.uCenter, this.W / 2 + b.ox, this.H / 2 + b.oy);
    gl.uniform2f(u.uHalf, b.w / 2, b.h / 2);
    gl.uniform1f(u.uAng, b.th);
    gl.uniform2f(u.uPx, 1 / (this.W * k), 1 / (this.H * k));
    const n = (key, d = 100) => (e[key] || 0) / d;
    gl.uniform1f(u.uExp, e.exposure || 0); gl.uniform1f(u.uCon, n("contrast")); gl.uniform1f(u.uHi, n("highlights"));
    gl.uniform1f(u.uSh, n("shadows")); gl.uniform1f(u.uWh, n("whites")); gl.uniform1f(u.uBl, n("blacks"));
    gl.uniform1f(u.uTemp, n("temp")); gl.uniform1f(u.uTint, n("tint")); gl.uniform1f(u.uVib, n("vibrance"));
    gl.uniform1f(u.uSat, n("saturation")); gl.uniform1f(u.uBgW, n("bg_warmth")); gl.uniform1f(u.uSkW, n("skin_warmth"));
    gl.uniform1f(u.uCla, n("clarity")); gl.uniform1f(u.uShp, n("sharpness")); gl.uniform1f(u.uVig, n("vignette"));
    gl.uniform1f(u.uOrig, opts.original ? 1 : 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  // look of the unedited photo (same measures as the PC: tones and colour on a small copy)
  stats() {
    const c = new OffscreenCanvas(this.small.width, this.small.height), x = c.getContext("2d");
    x.drawImage(this.small, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data, n = d.length / 4, ys = new Float32Array(n);
    let sat = 0, warm = 0, m = 0, skin = 0;
    for (let i = 0; i < n; i++) {
      const r = d[i * 4] / 255, g = d[i * 4 + 1] / 255, b = d[i * 4 + 2] / 255, y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      ys[i] = y;
      if (y > 0.12 && y < 0.88) { const mx = Math.max(r, g, b), mn = Math.min(r, g, b); sat += mx - mn; warm += (r - b) / (r + g + b + 1e-3); m++;
        if (r > g && g > b && (mx - mn) / (mx + 1e-4) > 0.15 && (mx - mn) / (mx + 1e-4) < 0.7 && (g - b) / (mx - mn + 1e-4) > 0.15 && (g - b) / (mx - mn + 1e-4) < 0.8) skin++; }
    }
    const s = Array.from(ys).sort((a, b) => a - b), p = (q) => s[Math.min(n - 1, Math.floor(q * n))];
    return { mid: p(0.5), lo: p(0.03), hi: p(0.97), spread: p(0.9) - p(0.1), sat: m ? sat / m : 0, warm: m ? warm / m : 0, skin: m ? skin / m : 0 };
  }
}
