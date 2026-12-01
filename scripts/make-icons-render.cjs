// 图标生成的渲染部分：在 Electron 里把素材画成各种尺寸的 PNG。由 scripts/make-icons.mjs 启动，不单独用。
// 窗口不显示（离屏渲染）：不会弹出来，不进任务栏，也不抢焦点。
//   electron scripts/make-icons-render.cjs <任务.json>
//   任务：{ source: 素材文件（png / svg）, targets: [{ out, size, shape, bg, scale, box, edge }] }
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const job = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
// 浏览器内核自己的缓存之类放到调用方给的临时目录里，不碰应用的资料
if (process.env.EMOJI_ICONS_TMP) app.setPath('userData', process.env.EMOJI_ICONS_TMP);
app.disableHardwareAcceleration();

/** 在页面里执行：把素材画成每个目标要的样子，返回 PNG（base64）。这个函数会被整个转成文本送进页面，不能用外面的变量 */
async function paint({ src, targets }) {
  const img = new Image();
  img.src = src;
  await img.decode();
  // 素材四周的透明留白不算：先量出主体的范围，后面按主体来摆（换一张留白不一样的素材，出来的大小和位置也一样）
  const M = 512;
  const probe = document.createElement('canvas');
  probe.width = probe.height = M;
  const px = probe.getContext('2d', { willReadFrequently: true });
  px.drawImage(img, 0, 0, M, M);
  const alpha = px.getImageData(0, 0, M, M).data;
  let x0 = M;
  let y0 = M;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < M; y++) {
    for (let x = 0; x < M; x++) {
      if (alpha[(y * M + x) * 4 + 3] > 10) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) throw new Error('素材是全透明的');
  const iw = img.naturalWidth || M;
  const ih = img.naturalHeight || M;
  const body = { sx: (x0 / M) * iw, sy: (y0 / M) * ih, sw: ((x1 - x0 + 1) / M) * iw, sh: ((y1 - y0 + 1) / M) * ih };
  const long = Math.max(x1 - x0 + 1, y1 - y0 + 1);
  const ratio = { w: (x1 - x0 + 1) / long, h: (y1 - y0 + 1) / long };

  return targets.map((t) => {
    const S = t.size;
    const c = document.createElement('canvas');
    c.width = c.height = S;
    const g = c.getContext('2d');
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    /** 主体：长的那一边占画布的 t.scale，居中 */
    const art = () => {
      const w = S * t.scale * ratio.w;
      const h = S * t.scale * ratio.h;
      g.drawImage(img, body.sx, body.sy, body.sw, body.sh, (S - w) / 2, (S - h) / 2, w, h);
    };
    if (t.shape === 'box' || t.shape === 'circle') {
      const side = S * (t.box ?? 1);
      const off = (S - side) / 2;
      const outline = (inset) => {
        g.beginPath();
        if (t.shape === 'circle') g.arc(S / 2, S / 2, side / 2 - inset, 0, Math.PI * 2);
        else g.roundRect(off + inset, off + inset, side - inset * 2, side - inset * 2, side * 0.229 - inset);
      };
      g.save();
      outline(0);
      g.fillStyle = t.bg;
      g.fill();
      g.clip();
      art();
      g.restore();
      if (t.edge) {
        // 浅色的底放在浅色背景上看不出边，沿着里侧描一圈很淡的线
        const w = Math.max(1, side * 0.0065);
        outline(w / 2);
        g.strokeStyle = 'rgba(0, 0, 0, 0.1)';
        g.lineWidth = w;
        g.stroke();
      }
    } else {
      art();
    }
    return { out: t.out, png: c.toDataURL('image/png').split(',')[1] };
  });
}

app.whenReady().then(async () => {
  let code = 0;
  try {
    const win = new BrowserWindow({ show: false, width: 320, height: 240, webPreferences: { offscreen: true, sandbox: true } });
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<!doctype html><meta charset="utf-8"><body></body>'));
    const mime = /\.svg$/i.test(job.source) ? 'image/svg+xml' : 'image/png';
    const src = `data:${mime};base64,${fs.readFileSync(job.source).toString('base64')}`;
    const done = await win.webContents.executeJavaScript(`(${paint.toString()})(${JSON.stringify({ src, targets: job.targets })})`);
    for (const r of done) {
      fs.mkdirSync(path.dirname(r.out), { recursive: true });
      fs.writeFileSync(r.out, Buffer.from(r.png, 'base64'));
    }
  } catch (e) {
    console.error('生成图标失败：', e);
    code = 1;
  }
  app.exit(code);
});
