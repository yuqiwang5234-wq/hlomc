// 开屏动画：太阳升起 -> 中间出现 hlomc（左黑右白）-> 从左到右慢慢化为灰烬 -> 进入启动器
function playSplash(canvas, onDone) {
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  let W, H, particles = [], textBox = null, finished = false, raf;
  const T = { sunrise: 2.4, textIn: 1.3, textFull: 2.5, dissolveStart: 3.0, dissolveLen: 2.2, end: 6.4 };

  function resize() {
    W = canvas.clientWidth; H = canvas.clientHeight;
    canvas.width = W * dpr; canvas.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    buildParticles();
  }

  const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
  const ease = x => 1 - Math.pow(1 - clamp(x), 3);
  const lerp = (a, b, k) => a + (b - a) * k;
  const mix = (c1, c2, k) => c1.map((v, i) => Math.round(lerp(v, c2[i], k)));

  // 把文字栅格化成粒子：左半黑色，右半白色
  function buildParticles() {
    const fontSize = Math.min(W * 0.2, H * 0.32);
    const off = document.createElement('canvas');
    off.width = W; off.height = H;
    const o = off.getContext('2d');
    o.font = `800 ${fontSize}px "Segoe UI", "PingFang SC", "Microsoft YaHei", Arial, sans-serif`;
    o.textAlign = 'center'; o.textBaseline = 'middle';
    o.fillStyle = '#fff';
    o.fillText('hlomc', W / 2, H / 2);
    const m = o.measureText('hlomc');
    textBox = { x0: W / 2 - m.width / 2, x1: W / 2 + m.width / 2, size: fontSize };
    const data = o.getImageData(0, 0, W, H).data;
    const step = Math.max(2, Math.round(fontSize / 70));
    particles = [];
    for (let y = 0; y < H; y += step) {
      for (let x = 0; x < W; x += step) {
        if (data[(y * W + x) * 4 + 3] < 128) continue;
        const nx = (x - textBox.x0) / (textBox.x1 - textBox.x0);
        particles.push({
          x, y, ox: x, oy: y, s: step,
          dark: x < W / 2,
          // 从左到右的灼烧前沿 + 随机抖动
          t0: T.dissolveStart + nx * T.dissolveLen * 0.75 + Math.random() * 0.45 + Math.sin(y * 0.05) * 0.08,
          seed: Math.random() * 1000, life: 1.2 + Math.random() * 1.4
        });
      }
    }
  }

  function drawSky(t) {
    const k = ease(t / T.sunrise);
    const top = mix([4, 5, 14], [28, 30, 62], k);
    const mid = mix([10, 10, 24], [196, 98, 58], k);
    const bot = mix([14, 10, 20], [255, 176, 92], k);
    // 化灰阶段：天空逐渐褪色成灰
    const ash = clamp((t - T.dissolveStart - 0.8) / 2.2);
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, `rgb(${mix(top, [22, 22, 24], ash)})`);
    g.addColorStop(0.62, `rgb(${mix(mid, [48, 47, 46], ash)})`);
    g.addColorStop(1, `rgb(${mix(bot, [70, 68, 66], ash)})`);
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);

    // 太阳：从地平线下升起
    const sunR = Math.min(W, H) * 0.16;
    const sy = lerp(H + sunR * 1.2, H * 0.5, k);
    const glowA = (1 - ash) * k;
    const halo = ctx.createRadialGradient(W / 2, sy, sunR * 0.4, W / 2, sy, sunR * 4.5);
    halo.addColorStop(0, `rgba(255,214,140,${0.55 * glowA})`);
    halo.addColorStop(1, 'rgba(255,140,60,0)');
    ctx.fillStyle = halo; ctx.fillRect(0, 0, W, H);
    // 光芒
    ctx.save(); ctx.translate(W / 2, sy); ctx.rotate(t * 0.05);
    for (let i = 0; i < 18; i++) {
      ctx.rotate(Math.PI * 2 / 18);
      ctx.fillStyle = `rgba(255,220,160,${0.06 * glowA})`;
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(Math.max(W, H), -sunR * 0.35); ctx.lineTo(Math.max(W, H), sunR * 0.35); ctx.fill();
    }
    ctx.restore();
    const disc = ctx.createRadialGradient(W / 2, sy, 0, W / 2, sy, sunR);
    disc.addColorStop(0, `rgba(255,250,230,${1 - ash})`);
    disc.addColorStop(0.7, `rgba(255,200,110,${1 - ash})`);
    disc.addColorStop(1, `rgba(255,150,70,${(1 - ash) * 0.9})`);
    ctx.fillStyle = disc; ctx.beginPath(); ctx.arc(W / 2, sy, sunR, 0, Math.PI * 2); ctx.fill();
    // 地平线
    const hz = ctx.createLinearGradient(0, H * 0.82, 0, H);
    hz.addColorStop(0, 'rgba(0,0,0,0)'); hz.addColorStop(1, `rgba(8,6,10,${0.85 - ash * 0.4})`);
    ctx.fillStyle = hz; ctx.fillRect(0, H * 0.82, W, H * 0.18);
  }

  function drawText(t) {
    const a = ease((t - T.textIn) / (T.textFull - T.textIn));
    if (a <= 0) return;
    const scale = lerp(0.92, 1, a);
    ctx.save();
    ctx.translate(W / 2, H / 2); ctx.scale(scale, scale); ctx.translate(-W / 2, -H / 2);
    let embers = 0;
    for (const p of particles) {
      const age = t - p.t0;
      if (age < 0) {
        // 未燃烧：保持原色；临近前沿时边缘发红
        const heat = clamp(1 + age / 0.25);
        const base = p.dark ? [8, 8, 10] : [250, 250, 250];
        const c = heat > 0 ? mix(base, [255, 120, 40], heat * 0.85) : base;
        ctx.globalAlpha = a;
        ctx.fillStyle = `rgb(${c})`;
        ctx.fillRect(p.ox, p.oy, p.s, p.s);
        continue;
      }
      const k = age / p.life;
      if (k >= 1) continue;
      // 灰烬：被风向右上方吹散，轻微湍流（按时间解析计算，与帧率无关）
      const sx = 30 + Math.sin(p.seed) * 25, sy = 18 + Math.cos(p.seed * 1.7) * 22;
      p.x = p.ox + sx * age + 38 * age * age + Math.sin(p.seed + age * 4) * 5;
      p.y = p.oy - sy * age - 16 * age * age + Math.cos(p.seed * 2.3 + age * 3) * 5;
      const ember = clamp(1 - k * 3.2);
      const c = mix([150, 146, 140], [255, 140, 50], ember);
      ctx.globalAlpha = a * (1 - k) * (1 - k);
      ctx.fillStyle = `rgb(${c})`;
      const s = p.s * (1 - k * 0.6);
      ctx.fillRect(p.x, p.y, s, s);
      if (ember > 0.3) embers++;
    }
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  function drawFade(t) {
    const f = clamp((t - (T.end - 0.8)) / 0.8);
    if (f > 0) { ctx.fillStyle = `rgba(18,18,20,${f})`; ctx.fillRect(0, 0, W, H); }
  }

  let start = null;
  function frame(now) {
    if (finished) return;
    if (start === null) start = now;
    const t = (now - start) / 1000;
    drawSky(t);
    drawText(t);
    drawFade(t);
    if (t >= T.end) return finish();
    raf = requestAnimationFrame(frame);
  }

  function finish() {
    if (finished) return;
    finished = true;
    cancelAnimationFrame(raf);
    window.removeEventListener('resize', resize);
    onDone && onDone();
  }

  resize();
  window.addEventListener('resize', resize);
  canvas.addEventListener('click', finish, { once: true });
  raf = requestAnimationFrame(frame);
  return finish;
}

if (typeof module !== 'undefined') module.exports = { playSplash };
