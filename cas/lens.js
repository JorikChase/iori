/* Lens spheres for iori.me/cas (2026-12-02).
   Each element with data-tex becomes a glass ball lens holding the work as a volume: the image extruded by brightness
   into slabs that face the pointer (eased like an eye), drift and breathe; where the work is clear the page shows through.
   data-key: black (dark background is empty), white (light background is empty) or none (opaque work). Refraction at the outer surface is traced per wavelength
   (Cauchy IOR) with a per-pixel jittered spectrum, so the dispersion fringes are continuous rather than banded.
   One WebGL2 canvas for all spheres, drawn with a scissor per sphere; it renders only while something moves. */
(function () {
  const VS = `#version 300 es
  in vec2 a; void main() { gl_Position = vec4(a, 0.0, 1.0); }`;
  const FS = `#version 300 es
  precision highp float;
  uniform sampler2D uTex; uniform vec2 uC; uniform float uR; uniform mat3 uRot; uniform vec3 uF; uniform float uT; uniform float uDark;
  uniform float uDisp; uniform float uKey; uniform vec3 uBg; uniform float uSeed; uniform float uInv; uniform float uClear; uniform float uVib;
  out vec4 o;
  const int NS = 8; const int NL = 7; const float PI = 3.14159265;
  float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
  vec3 spec(float t) {               // 0 = violet (400 nm) .. 1 = red (700 nm), rough eye response
    return clamp(vec3(exp(-pow((t - 0.78) / 0.17, 2.0)) + 0.22 * exp(-pow((t - 0.02) / 0.08, 2.0)),
                      exp(-pow((t - 0.50) / 0.17, 2.0)),
                      exp(-pow((t - 0.16) / 0.15, 2.0))), 0.0, 1.0);
  }
  // the work as a volume: the image extruded by brightness into NL slabs facing the pointer; bright parts reach nearer
  vec3 volume(vec3 P, vec3 T, float texit, out float trans) {
    vec3 c = vec3(0.0); trans = 1.0;
    float fd = dot(T, uF);
    for (int k = 0; k < NL; k++) {
      float f = (float(k) + 0.5) / float(NL);                 // 0 = nearest slab
      float off = mix(0.34, -0.30, f);
      float t = (off - dot(P, uF)) / fd;
      if (t < 0.0 || t > texit) continue;
      vec3 q = uRot * (P + T * t);
      float ang = uT * (0.05 + 0.03 * f) * (mod(float(k), 2.0) * 2.0 - 1.0) + uSeed;   // slabs turn slowly, alternately
      float br = 1.0 + 0.025 * sin(uT * 0.9 + f * 5.0 + uSeed);                        // and breathe
      vec2 xy = mat2(cos(ang), -sin(ang), sin(ang), cos(ang)) * (q.xy * br);
      vec2 uv = xy / (2.0 * mix(0.80, 0.66, f)) + 0.5;
      float m = uKey > 1.5 ? 1.0 : smoothstep(0.5, 0.42, length(uv - 0.5));   // opaque works fill the glass (mirrored at the edge)
      if (m <= 0.0) continue;
      vec3 s = texture(uTex, vec2(uv.x, 1.0 - uv.y)).rgb;
      float L = dot(s, vec3(0.299, 0.587, 0.114));
      float h = uKey < 0.5 ? L : (uKey < 1.5 ? 1.0 - L : 0.35 + 0.65 * L);          // height: black-keyed, white-keyed or opaque
      float th = (1.0 - f) * 0.85;                                                     // nearer slabs need more height
      float a = m * smoothstep(th - 0.06, th + 0.06, h) * (f > 0.99 ? 1.0 : 0.55 + 0.45 * f);
      if (uKey > 1.5 && k == NL - 1) a = m;                                            // opaque works: a solid back slab
      vec3 lit = s * (0.80 + 0.35 * (1.0 - f));
      c += trans * a * lit; trans *= 1.0 - a;
      if (trans < 0.02) break;
    }
    return c;
  }
  void main() {
    vec2 p = (gl_FragCoord.xy - uC) / uR; float r2 = dot(p, p);
    if (r2 > 1.0) discard;
    vec3 N = vec3(p, sqrt(1.0 - r2)); vec3 V = vec3(0.0, 0.0, -1.0);
    float j = hash(gl_FragCoord.xy + fract(uT * 0.37) * 91.7);
    vec3 acc = vec3(0.0), wsum = vec3(0.0); float tsum = 0.0;
    for (int i = 0; i < NS; i++) {
      float t = (float(i) + j) / float(NS);
      float lum = mix(0.40, 0.70, t);                          // micrometres
      float n = 1.44 + 0.0095 / (lum * lum) * uDisp;           // Cauchy; uDisp scales the dispersion (1 = crown glass)
      vec3 T = refract(V, N, 1.0 / n);
      float texit = -2.0 * dot(N, T);
      float tr; vec3 c = volume(N, T, texit, tr);
      c = mix(c, (1.0 - tr) - c, uInv);                        // under the ground: the work inverts (premultiplied), the clear glass does not
      vec3 X = N + T * texit; vec3 Tout = refract(T, -X, n);   // through the back surface: the page, bent and absorbed
      if (dot(Tout, Tout) < 0.5) Tout = reflect(T, -X);
      float ab = exp(-texit * 0.45);
      vec3 through = uBg;                                        // empty glass is the page itself: no tint, no absorption (brutal native minimalism)
      if (uKey > 1.5 && tr > 0.0) {                              // opaque works: whatever the slabs miss shows the work's back face
        vec2 uv = (uRot * X).xy / 1.6 + 0.5; vec3 sb = texture(uTex, vec2(uv.x, 1.0 - uv.y)).rgb * 0.7;
        c += tr * sb; tr = 0.0;
      }
      if (uClear < 0.5) c += tr * through; else tsum += tr;       // clear mode: the glass stays transparent (for the depth pass)
      vec3 w = spec(t); acc += c * w; wsum += w;
    }
    vec3 col = acc / wsum;
    { float l = dot(col, vec3(0.299, 0.587, 0.114)); col = max(mix(vec3(l), col, 1.0 + uVib), 0.0); }   // vibrance (saturation), per sphere
    vec3 Rf = reflect(V, N);
    vec3 env = mix(mix(vec3(0.93, 0.92, 0.88), vec3(0.30, 0.30, 0.30), uDark), mix(vec3(1.0), vec3(0.75), uDark), smoothstep(-0.2, 0.8, Rf.y));
    float F = 0.04 + 0.96 * pow(1.0 - N.z, 5.0);
    col = mix(col, env, F * 0.0);                              // no Fresnel sheen: brutal native minimalism (iori 2026-12-02)
    vec3 L = normalize(vec3(-0.5, 0.6, 0.65));
    col += (pow(max(dot(Rf, L), 0.0), 90.0) * 1.1 + pow(max(dot(Rf, L), 0.0), 12.0) * 0.05) * 0.0;   // highlight off: gloss only
    float a = clamp((1.0 - sqrt(r2)) * uR, 0.0, 1.0);
    o = vec4(col * a, a * (uClear > 0.5 ? 1.0 - tsum / float(NS) : 1.0));
  }`;
  // Depth of field with occlusion (opt.dof): the spheres are first drawn sharp into an off-screen image, then every pixel
  // casts NS rays from points spread over a virtual pupil. A ray crosses each sphere's depth plane displaced by its circle
  // of confusion (growing exponentially with the distance from the focus); the nearest sphere it hits gives the colour
  // (read from the sharp image at the crossing), a miss lets the page through. Because nearer spheres take rays that would
  // have passed beside farther ones, two out-of-focus spheres reach for each other before they touch: the shadow blister.
  const DOF_FS = `#version 300 es
  precision highp float;
  uniform sampler2D uAtlas; uniform vec2 uAS; uniform float uTS; uniform int uN;
  uniform vec4 uS[8];      // per sphere, nearest first: centre x, y (px), radius (px), height z (px)
  uniform vec2 uTile[8];   // its tile's corner in the atlas (px)
  uniform vec4 uClip[8];   // a hole's near rim: centre x, y and semi-axes a, b (px); a = 0 means no clip
  uniform float uFoc; uniform float uAp; uniform float uExp; uniform float uT; uniform int uMode;
  uniform float uLocal; uniform float uGap; uniform float uSig;   // local mode: blur only where two surfaces meet
  out vec4 o;
  const int NS = 32;
  float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
  vec4 sharp(int k, vec2 d) { return texture(uAtlas, (uTile[k] + 0.5 * uTS + d) / uAS); }   // sphere k's own sharp image
  void main() {
    vec2 p = gl_FragCoord.xy; float a0 = (hash(p) + fract(uT * 0.618)) * 6.2831853;
    float coc[8];
    // contact weight: rises smoothly toward the point where two surfaces meet (gap -> 0), zero elsewhere
    float wc = 1.0;
    if (uLocal > 0.5) {
      wc = 0.0;
      for (int i = 0; i < 8; i++) { if (i >= uN) break;
        for (int j = 0; j < 8; j++) { if (j >= uN || j <= i) continue;
          vec2 dij = uS[j].xy - uS[i].xy; float L = length(dij); float gap = L - uS[i].z - uS[j].z;
          vec2 mid = uS[i].xy + dij / max(L, 1e-3) * (uS[i].z + 0.5 * gap);
          float sg = uSig * min(uS[i].z, uS[j].z);
          wc = max(wc, exp(-max(gap, 0.0) / uGap) * exp(-dot(p - mid, p - mid) / (sg * sg)));
        } }
    }
    for (int k = 0; k < 8; k++) { if (k >= uN) break; float dz = uS[k].w - uFoc; coc[k] = wc * uAp * sign(dz) * (exp(uExp * abs(dz)) - 1.0); }
    vec4 acc = vec4(0.0); vec4 sep[8]; for (int k = 0; k < 8; k++) sep[k] = vec4(0.0);
    for (int i = 0; i < NS; i++) {
      float rr = sqrt((float(i) + 0.5) / float(NS)), th = float(i) * 2.3999632 + a0; vec2 a = rr * vec2(cos(th), sin(th));
      vec4 col = vec4(0.0);
      for (int k = 0; k < 8; k++) {
        if (k >= uN) break;
        vec2 d = p + a * coc[k] - uS[k].xy;
        if (uClip[k].z > 0.0) {                         // in a tunnel: the ground in front of the hole hides whatever is below its near rim
          vec2 x = p + a * coc[k] - uClip[k].xy; float q = x.x / uClip[k].z;
          float rim = abs(q) < 1.0 ? -uClip[k].w * sqrt(1.0 - q * q) : 0.0;
          if (x.y < rim) continue;
        }
        if (dot(d, d) < uS[k].z * uS[k].z) {
          vec4 s = sharp(k, d);
          if (uMode == 0) { col += (1.0 - col.a) * s; if (col.a > 0.995) break; }   // one ray: nearest first, on through clear glass
          else sep[k] += s;                                                          // comparison: each sphere blurred on its own
        }
      }
      acc += col;
    }
    if (uMode == 0) o = acc / float(NS);
    else { vec4 c = vec4(0.0); for (int k = 0; k < 8; k++) { if (k >= uN) break; vec4 s = sep[k] / float(NS); c += (1.0 - c.a) * s; } o = c; }
  }`;
  function mount(els, opt = {}) {
    const cv = document.getElementById('lens') || Object.assign(document.body.appendChild(document.createElement('canvas')), { id: 'lens' });
    const gl = cv.getContext('webgl2', { premultipliedAlpha: true, alpha: true, antialias: false });
    if (!gl) { els.forEach(e => { e.style.background = `center/cover url(${e.dataset.tex})`; }); return; }   // no WebGL2: plain discs
    const sh = (t, s) => { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw gl.getShaderInfoLog(x); return x; };
    const pr = gl.createProgram(); gl.attachShader(pr, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(pr); gl.useProgram(pr);
    const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(pr, 'a'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const U = n => gl.getUniformLocation(pr, n); const uClear = U('uClear'), uVib = U('uVib'), uC = U('uC'), uR = U('uR'), uRot = U('uRot'), uT = U('uT'), uDark = U('uDark'), uDisp = U('uDisp'), uF = U('uF'), uKey = U('uKey'), uBg = U('uBg'), uSeed = U('uSeed'), uInv = U('uInv');
    gl.enable(gl.SCISSOR_TEST); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    let D = null;                      // the depth-of-field pass, when opt.dof is given ({ ap, exp, focus() } read every frame)
    if (opt.dof) {
      const dp = gl.createProgram(); gl.attachShader(dp, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(dp, sh(gl.FRAGMENT_SHADER, DOF_FS)); gl.linkProgram(dp);
      const fbt = gl.createTexture(), fb = gl.createFramebuffer();
      D = { dp, fbt, fb, w: 0, h: 0, U: n => gl.getUniformLocation(dp, n) };
      D.u = { atlas: D.U('uAtlas'), as: D.U('uAS'), ts: D.U('uTS'), n: D.U('uN'), s: D.U('uS'), tile: D.U('uTile'), foc: D.U('uFoc'), ap: D.U('uAp'), ex: D.U('uExp'), t: D.U('uT'), mode: D.U('uMode'), local: D.U('uLocal'), gap: D.U('uGap'), sig: D.U('uSig'), clip: D.U('uClip') };
    }
    let dirty = true;
    const S = [...els].map(el => {
      const tx = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tx);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([40, 40, 40, 255]));
      const im = new Image(); im.onload = () => { gl.bindTexture(gl.TEXTURE_2D, tx); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, im);
        gl.generateMipmap(gl.TEXTURE_2D); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); dirty = true; };
      im.src = el.dataset.tex;
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.MIRRORED_REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.MIRRORED_REPEAT);
      return { el, tx, look: [0, 0, 1], key: { black: 0, white: 1, none: 2 }[el.dataset.key || 'none'], seed: Math.random() * 6.28 };
    });
    let px = innerWidth / 2, py = innerHeight / 2, lastMove = performance.now(), frames = 0, fpsT = performance.now();
    const move = e => { px = e.clientX; py = e.clientY; lastMove = performance.now(); dirty = true; };
    addEventListener('pointermove', move, { passive: true }); addEventListener('pointerdown', move, { passive: true });
    addEventListener('scroll', () => dirty = true, { passive: true }); addEventListener('resize', () => dirty = true);
    function basis(f) {                // columns right, up, forward; uRot maps a world vector into the look frame (transpose)
      const up = Math.abs(f[1]) > 0.98 ? [1, 0, 0] : [0, 1, 0];
      let r = [up[1] * f[2] - up[2] * f[1], up[2] * f[0] - up[0] * f[2], up[0] * f[1] - up[1] * f[0]]; const rl = Math.hypot(...r); r = r.map(v => v / rl);
      const u = [f[1] * r[2] - f[2] * r[1], f[2] * r[0] - f[0] * r[2], f[0] * r[1] - f[1] * r[0]];
      return new Float32Array([r[0], u[0], f[0], r[1], u[1], f[1], r[2], u[2], f[2]]);
    }
    function frame(now) {
      const dpr = Math.min(devicePixelRatio || 1, 2); const W = Math.round(innerWidth * dpr), H = Math.round(innerHeight * dpr);
      if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; dirty = true; }
      const idle = now - lastMove > 2500; let moving = false;
      if (D) {                          // atlas: 4 x 2 tiles, each as wide as the largest sphere
        let mx = 8; for (const s of S) { const r = s.el.getBoundingClientRect(); mx = Math.max(mx, r.width * dpr); }
        const TS = Math.ceil(mx) + 4, AW = TS * 4, AH = TS * 2;
        if (D.w !== AW || D.h !== AH) { gl.bindTexture(gl.TEXTURE_2D, D.fbt); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, AW, AH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
          gl.bindFramebuffer(gl.FRAMEBUFFER, D.fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, D.fbt, 0); D.w = AW; D.h = AH; }
        D.TS = TS; gl.bindFramebuffer(gl.FRAMEBUFFER, D.fb); gl.useProgram(pr); D.list = [];
        gl.viewport(0, 0, AW, AH); gl.scissor(0, 0, AW, AH); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
      } else { gl.viewport(0, 0, W, H); gl.scissor(0, 0, W, H); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); }
      gl.uniform1f(uClear, D ? 1 : 0);

      gl.uniform1f(uT, opt.clock ? opt.clock() : now / 1000);   // opt.clock: a page's own (slowable) time { const m = getComputedStyle(document.documentElement).backgroundColor.match(/\d+/g) || [243, 240, 232]; gl.uniform3f(uBg, m[0] / 255, m[1] / 255, m[2] / 255); } gl.uniform1f(uDisp, opt.disp || (window.LENS_DISP || 6)); gl.uniform1f(uDark, document.documentElement.classList.contains('dark') ? 1 : 0);
      const order = S.some(s => s.el.dataset.z !== undefined) ? [...S].sort((a, b) => (+a.el.dataset.z || 0) - (+b.el.dataset.z || 0)) : S;   // data-z: back to front
      for (const s of order) {
        const b = s.el.getBoundingClientRect(); if (b.bottom < 0 || b.top > innerHeight) continue;
        const cx = b.left + b.width / 2, cy = b.top + b.height / 2, R = b.width / 2;
        let tx = px - cx, ty = -(py - cy);
        if (idle) { const k = now / 1000; tx = Math.sin(k * 0.37 + cx) * R * 0.6; ty = Math.cos(k * 0.29 + cy) * R * 0.4; }
        const depth = R * 3.2; const L = Math.hypot(tx, ty, depth); const tgt = [tx / L, ty / L, depth / L];
        if (tgt[2] < 0.82) { const q = Math.sqrt(1 - 0.82 * 0.82) / Math.hypot(tgt[0], tgt[1]); tgt[0] *= q; tgt[1] *= q; tgt[2] = 0.82; }   // turn at most ~35 degrees: the layers never show edge-on
        const e = idle ? 0.03 : 0.16; let d = 0;
        for (let i = 0; i < 3; i++) { const v = s.look[i] + (tgt[i] - s.look[i]) * e; d += Math.abs(v - s.look[i]); s.look[i] = v; }
        const ll = Math.hypot(...s.look); s.look = s.look.map(v => v / ll); if (d > 1e-5) moving = true;
        if (s.el._roll) {                                    // an external orientation (rolling marbles): 3x3, column-major, object -> world
          const m = s.el._roll; s.rot = s.rot || new Float32Array(9);
          for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) s.rot[c * 3 + r] = m[r * 3 + c];   // transpose: world -> object
          s.look = [m[6], m[7], m[8]];                     // the object's z axis in world space
        }
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, s.tx);
        let gx = cx * dpr, gy = (innerHeight - cy) * dpr, ti = null;
        if (D) { const i = D.list.length; if (i >= 8) continue; ti = [(i % 4) * D.TS, Math.floor(i / 4) * D.TS]; gx = ti[0] + D.TS / 2; gy = ti[1] + D.TS / 2; }
        gl.uniform2f(uC, gx, gy); gl.uniform1f(uR, R * dpr); gl.uniformMatrix3fv(uRot, false, s.el._roll ? s.rot : basis(s.look)); gl.uniform3f(uF, ...s.look); gl.uniform1f(uKey, s.key); gl.uniform1f(uSeed, s.seed); gl.uniform1f(uInv, s.el._inv || 0); gl.uniform1f(uVib, s.el._vib || 0);
        gl.scissor(Math.floor(gx - R * dpr) - 1, Math.floor(gy - R * dpr) - 1, Math.ceil(2 * R * dpr) + 2, Math.ceil(2 * R * dpr) + 2);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        if (D) { const c = s.el._clip; D.list.push([cx * dpr, (innerHeight - cy) * dpr, R * dpr, (s.el._z || 0) * dpr, ti[0], ti[1], c ? [c[0] * dpr, (innerHeight - c[1]) * dpr, c[2] * dpr, c[3] * dpr] : [0, 0, 0, 0]]); }
      }
      if (D) {                         // the pass: atlas -> screen through the virtual pupil
        const o = opt.dof, L = D.list.slice(0, 8).sort((p, q) => q[3] - p[3]), n = L.length, Sx = new Float32Array(32), Tx = new Float32Array(16), Cx = new Float32Array(32);
        L.forEach((v, i) => { Sx.set(v.slice(0, 4), i * 4); Tx.set([v[4], v[5]], i * 2); Cx.set(v[6], i * 4); });
        gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.useProgram(D.dp); gl.viewport(0, 0, W, H); gl.scissor(0, 0, W, H); gl.clear(gl.COLOR_BUFFER_BIT);
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, D.fbt);
        const ap = (o.ap ?? 14) * dpr, ex = (o.exp ?? 0.012) / dpr, foc = (o.focus ? o.focus() : 0) * dpr;
        gl.uniform1i(D.u.atlas, 0); gl.uniform2f(D.u.as, D.w, D.h); gl.uniform1f(D.u.ts, D.TS); gl.uniform1i(D.u.n, n);
        gl.uniform4fv(D.u.s, Sx); gl.uniform2fv(D.u.tile, Tx); gl.uniform4fv(D.u.clip, Cx); gl.uniform1f(D.u.foc, foc); gl.uniform1f(D.u.ap, ap); gl.uniform1f(D.u.ex, ex);
        gl.uniform1f(D.u.t, o.still ? 0 : (opt.clock ? opt.clock() : now / 1000)); gl.uniform1i(D.u.mode, o.mode || 0); gl.uniform1f(D.u.local, o.local ? 1 : 0); gl.uniform1f(D.u.gap, (o.gap ?? 30) * dpr); gl.uniform1f(D.u.sig, o.sig ?? 0.6);
        let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;     // only where a blurred sphere can reach
        L.forEach(v => { const m = v[2] + Math.abs(ap * (Math.exp(ex * Math.abs(v[3] - foc)) - 1)) + 2; x0 = Math.min(x0, v[0] - m); y0 = Math.min(y0, v[1] - m); x1 = Math.max(x1, v[0] + m); y1 = Math.max(y1, v[1] + m); });
        if (n) { gl.scissor(Math.max(0, Math.floor(x0)), Math.max(0, Math.floor(y0)), Math.max(0, Math.ceil(Math.min(W, x1) - Math.max(0, x0))), Math.max(0, Math.ceil(Math.min(H, y1) - Math.max(0, y0)))); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); }
        gl.useProgram(pr);
      }
      frames++; if (opt.fps && now - fpsT > 1000) { opt.fps.textContent = frames + ' fps'; frames = 0; fpsT = now; }
      dirty = true;
      requestAnimationFrame(loop);
    }
    function loop(now) { if (dirty || document.hidden === false && (now - lastMove) < 3000) frame(now); else requestAnimationFrame(loop); }
    requestAnimationFrame(loop);
  }
  window.Lens = { mount };
})();
