// Schattenberechnung auf der Grafikkarte (WebGL2).
// Für jedes Pixel der Karte wird ein Strahl Richtung Sonne verfolgt:
//  - feines Raster F (Oberflächenmodell oder Gelände im sichtbaren Ausschnitt)
//  - grobes Raster C (Gelände im Umkreis von ca. 20 km um den Ausschnitt)
//  - ferner Horizont (> C) als ein Wert pro Bild für den aktuellen Sonnenazimut
// Koordinaten: lokale LV95-Meter relativ zum Ursprung des Ausschnitts.

const VS = `#version 300 es
in vec2 aPos; in vec2 aLv;
uniform vec2 uSize;
out vec2 vLv;
void main() {
  vLv = aLv;
  vec2 c = aPos / uSize * 2.0 - 1.0;
  gl_Position = vec4(c.x, -c.y, 0.0, 1.0);
}`;

const FS = `#version 300 es
precision highp float;
in vec2 vLv;
uniform sampler2D uF; uniform sampler2D uC;
uniform vec4 uFBox; uniform vec4 uCBox;
uniform float uFRes; uniform float uCRes;
uniform vec2 uSun; uniform float uTan; uniform float uCurv; uniform float uHMax;
uniform float uK; uniform int uMode; // 0 Nacht, 1 Tag
uniform float uFarH; uniform float uFarD;
uniform vec4 uColSun; uniform vec4 uColShadow; uniform vec4 uColNight;
out vec4 outColor;
bool inBox(vec2 q, vec4 b) { return q.x >= b.x && q.y >= b.y && q.x <= b.z && q.y <= b.w; }
float hF(vec2 q) { return texture(uF, (q - uFBox.xy) / (uFBox.zw - uFBox.xy)).r; }
float hC(vec2 q) { return texture(uC, (q - uCBox.xy) / (uCBox.zw - uCBox.xy)).r; }
void main() {
  vec2 p = vLv;
  if (!inBox(p, uFBox)) discard;
  if (uMode == 0) { outColor = uColNight; return; }
  float h0 = hF(p);
  if (h0 < -1000.0) discard;
  h0 += 0.5;
  bool sh = false;
  // ferner Horizont
  if (uFarD > 0.0 && (uFarH - h0) > uTan * uFarD) sh = true;
  float d = uFRes;
  for (int i = 0; i < 700 && !sh; i++) {
    vec2 q = p + uSun * d;
    float h; float st;
    if (inBox(q, uFBox)) { h = hF(q); st = max(uFRes, d * uK); }
    else if (inBox(q, uCBox)) { h = hC(q); st = max(uCRes * 0.7, d * uK); }
    else break;
    if (uHMax - h0 < uTan * d) break; // nichts mehr kann höher sein
    if (h - h0 - uCurv * d * d > uTan * d) { sh = true; break; }
    d += st;
  }
  outColor = sh ? uColShadow : uColSun;
}`;

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
  return s;
}

export class ShadowRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', { premultipliedAlpha: false, antialias: false });
    if (!gl) throw new Error('WebGL2 wird von diesem Browser nicht unterstützt.');
    this.gl = gl;
    const prog = gl.createProgram();
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    this.prog = prog;
    this.u = {};
    for (const n of ['uSize', 'uF', 'uC', 'uFBox', 'uCBox', 'uFRes', 'uCRes', 'uSun', 'uTan', 'uCurv', 'uHMax', 'uK', 'uMode', 'uFarH', 'uFarD', 'uColSun', 'uColShadow', 'uColNight']) {
      this.u[n] = gl.getUniformLocation(prog, n);
    }
    this.vao = gl.createVertexArray();
    this.vbo = gl.createBuffer();
    this.ibo = gl.createBuffer();
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    const aPos = gl.getAttribLocation(prog, 'aPos'), aLv = gl.getAttribLocation(prog, 'aLv');
    gl.enableVertexAttribArray(aPos); gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(aLv); gl.vertexAttribPointer(aLv, 2, gl.FLOAT, false, 16, 8);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
    gl.bindVertexArray(null);
    this.texF = gl.createTexture();
    this.texC = gl.createTexture();
    this.nIdx = 0;
    this.data = null;
  }

  _upload(tex, g) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, g.w, g.h, 0, gl.RED, gl.FLOAT, g.data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  // fine/coarse: {w, h, data(Float32, Zeile 0 = Süden), box:[e0,n0,e1,n1] lokal, res}
  setData(fine, coarse, hMax) {
    this._upload(this.texF, fine);
    this._upload(this.texC, coarse);
    this.data = { fine, coarse, hMax };
  }

  // verts: Float32Array [sx, sy, lvE, lvN]*, idx: Uint32Array
  setMesh(verts, idx) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    this.nIdx = idx.length;
  }

  clear() {
    const gl = this.gl;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  // s: {sunDir:[dE,dN], tanSun, day:boolean, farH, farD, k}
  render(s) {
    const gl = this.gl;
    this.clear();
    if (!this.data || !this.nIdx) return;
    const { fine, coarse, hMax } = this.data;
    gl.useProgram(this.prog);
    gl.uniform2f(this.u.uSize, s.cssW || this.canvas.width, s.cssH || this.canvas.height);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.texF); gl.uniform1i(this.u.uF, 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.texC); gl.uniform1i(this.u.uC, 1);
    gl.uniform4f(this.u.uFBox, ...fine.box);
    gl.uniform4f(this.u.uCBox, ...coarse.box);
    gl.uniform1f(this.u.uFRes, fine.res);
    gl.uniform1f(this.u.uCRes, coarse.res);
    gl.uniform2f(this.u.uSun, s.sunDir[0], s.sunDir[1]);
    gl.uniform1f(this.u.uTan, s.tanSun);
    gl.uniform1f(this.u.uCurv, (1 - 0.13) / (2 * 6371000));
    gl.uniform1f(this.u.uHMax, hMax);
    gl.uniform1f(this.u.uK, s.k ?? 0.02);
    gl.uniform1i(this.u.uMode, s.day ? 1 : 0);
    gl.uniform1f(this.u.uFarH, s.farH ?? 0);
    gl.uniform1f(this.u.uFarD, s.farD ?? 0);
    gl.uniform4f(this.u.uColSun, 1.0, 0.86, 0.35, 0.55);
    gl.uniform4f(this.u.uColShadow, 0.30, 0.38, 0.78, 0.8);
    gl.uniform4f(this.u.uColNight, 0.22, 0.26, 0.5, 0.85);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ZERO);
    gl.bindVertexArray(this.vao);
    gl.drawElements(gl.TRIANGLES, this.nIdx, gl.UNSIGNED_INT, 0);
    gl.bindVertexArray(null);
  }
}
