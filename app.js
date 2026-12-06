/*

    MIT License

    Copyright (c) 2026 prexno

    Permission is hereby granted, free of charge, to any person obtaining a copy
    of this software and associated documentation files (the "Software"), to deal
    in the Software without restriction, including without limitation the rights
    to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
    copies of the Software, and to permit persons to whom the Software is
    furnished to do so, subject to the following conditions:

    The above copyright notice and this permission notice shall be included in all
    copies or substantial portions of the Software.

    THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
    IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
    FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
    AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
    LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
    OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
    SOFTWARE.

*/

const canvas = document.getElementById("editor");
const ctx = canvas.getContext("2d", { willReadFrequently: true });
const fileInput = document.getElementById("fileinput");
const undoBtn = document.getElementById("undo");
const downloadBtn = document.getElementById("download");
const passSlider = document.getElementById("passlider");
const passVal = document.getElementById("pasval");
const radSlider = document.getElementById("radslider");
const radVal = document.getElementById("radval");
const weightList = document.getElementById("weightlist");

let baseImageData = null;
let historyStack = [];
let isDrawing = false;
let startX = 0, startY = 0, curX = 0, curY = 0;


function buildTop5Cdf(srcData, quantShift = 4) {
  const counts = new Map();

  for (let i = 0; i < srcData.length; i += 4) {
    const qr = srcData[i] >> quantShift;
    const qg = srcData[i + 1] >> quantShift;
    const qb = srcData[i + 2] >> quantShift;
    const key = (qr << 16) | (qg << 8) | qb;

    const entry = counts.get(key);
    if (entry) {
      entry.count += 1;
      entry.rSum += srcData[i];
      entry.gSum += srcData[i + 1];
      entry.bSum += srcData[i + 2];
    } else {
      counts.set(key, {
        count: 1,
        rSum: srcData[i],
        gSum: srcData[i + 1],
        bSum: srcData[i + 2],
      });
    }
  }

  const top5 = [...counts.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, 5);

  const total = top5.reduce((sum, item) => sum + item.count, 0) || 1;
  let cumulative = 0;

  const cdf = top5.map((item, idx) => {
    const weight = item.count / total;
    cumulative = idx === top5.length - 1 ? 1.0 : cumulative + weight;
    return {
      rgb: [
        Math.round(item.rSum / item.count),
        Math.round(item.gSum / item.count),
        Math.round(item.bSum / item.count),
      ],
      weight,
      maxRand: cumulative,
    };
  });

  renderWeights(cdf);
  return cdf;
}

function pickColorByRand(cdf, r = Math.random()) {
  for (let i = 0; i < cdf.length; i++) {
    if (r < cdf[i].maxRand) {
      return cdf[i].rgb;
    }
  }
  return cdf[cdf.length - 1].rgb;
}

function renderWeights(cdf) {
  weightList.innerHTML = "";
  cdf.forEach((item, idx) => {
    const [r, g, b] = item.rgb;
    const row = document.createElement("div");
    row.style.cssText =
      "display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 8px;margin-bottom:6px;border-radius:6px;background:rgba(11,13,18,0.6);font-family:monospace;font-size:0.78rem;";
    row.innerHTML = `
      <span style="display:flex;align-items:center;gap:8px;">
        <span style="width:13px;height:13px;border-radius:3px;border:1px solid rgba(255,255,255,0.25);background:rgb(${r},${g},${b});display:inline-block;"></span>
        #${idx + 1} (${r},${g},${b})
      </span>
      <span>${(item.weight * 100).toFixed(0)}%</span>
    `;
    weightList.appendChild(row);
  });
}

function separableBlurPass(data, w, h, radius) {
  const tmp = new Uint8ClampedArray(data.length);
  const out = new Uint8ClampedArray(data.length);
  const win = radius * 2 + 1;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0;
      for (let dx = -radius; dx <= radius; dx++) {
        const cx = Math.min(w - 1, Math.max(0, x + dx));
        const idx = (y * w + cx) * 4;
        r += data[idx];
        g += data[idx + 1];
        b += data[idx + 2];
      }
      const o = (y * w + x) * 4;
      tmp[o] = r / win;
      tmp[o + 1] = g / win;
      tmp[o + 2] = b / win;
      tmp[o + 3] = 255;
    }
  }

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0;
      for (let dy = -radius; dy <= radius; dy++) {
        const cy = Math.min(h - 1, Math.max(0, y + dy));
        const idx = (cy * w + x) * 4;
        r += tmp[idx];
        g += tmp[idx + 1];
        b += tmp[idx + 2];
      }
      const o = (y * w + x) * 4;
      out[o] = r / win;
      out[o + 1] = g / win;
      out[o + 2] = b / win;
      out[o + 3] = 255;
    }
  }

  return out;
}

function applyRedaction(box) {
  const x0 = Math.max(0, Math.floor(Math.min(box.x, box.x + box.w)));
  const y0 = Math.max(0, Math.floor(Math.min(box.y, box.y + box.h)));
  const w = Math.min(canvas.width - x0, Math.floor(Math.abs(box.w)));
  const h = Math.min(canvas.height - y0, Math.floor(Math.abs(box.h)));
  if (w < 4 || h < 4) return;

  historyStack.push(ctx.getImageData(0, 0, canvas.width, canvas.height));
  undoBtn.disabled = false;

  const region = ctx.getImageData(x0, y0, w, h);
  const passes = parseInt(passSlider.value, 10);
  const radius = parseInt(radSlider.value, 10);

  const cdf = buildTop5Cdf(region.data, 4);
  let buf = new Uint8ClampedArray(region.data.length);

  for (let i = 0; i < buf.length; i += 4) {
    const [r, g, b] = pickColorByRand(cdf, Math.random());
    buf[i] = r;
    buf[i + 1] = g;
    buf[i + 2] = b;
    buf[i + 3] = 255;
  }

  for (let p = 0; p < passes; p++) {
    buf = separableBlurPass(buf, w, h, radius);
  }

  region.data.set(buf);
  ctx.putImageData(region, x0, y0);
  baseImageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  flashSeal(x0, y0, w, h);
}

function flashSeal(x, y, w, h) {
  let alpha = 0.6;
  function step() {
    ctx.putImageData(baseImageData, 0, 0);
    if (alpha <= 0.02) return;
    ctx.save();
    ctx.strokeStyle = `rgba(110, 231, 183, ${alpha})`;
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
    ctx.restore();
    alpha *= 0.82;
    requestAnimationFrame(step);
  }
  requestAnimationFrame(step);
}

function loadImageToCanvas(img) {
  canvas.width = img.naturalWidth || img.width;
  canvas.height = img.naturalHeight || img.height;
  ctx.drawImage(img, 0, 0);
  baseImageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  historyStack = [];
  undoBtn.disabled = true;
}

function handleFile(file) {
  if (!file || !file.type.startsWith("image/")) return;
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    loadImageToCanvas(img);
    URL.revokeObjectURL(url);
  };
  img.src = url;
}


function getCanvasCoords(e) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: (e.clientX - rect.left) * (canvas.width / rect.width),
    y: (e.clientY - rect.top) * (canvas.height / rect.height),
  };
}

canvas.addEventListener("pointerdown", (e) => {
  const pos = getCanvasCoords(e);
  isDrawing = true;
  startX = curX = pos.x;
  startY = curY = pos.y;
  canvas.setPointerCapture(e.pointerId);
});

canvas.addEventListener("pointermove", (e) => {
  if (!isDrawing) return;
  const pos = getCanvasCoords(e);
  curX = pos.x;
  curY = pos.y;

  ctx.putImageData(baseImageData, 0, 0);
  ctx.save();
  ctx.strokeStyle = "#6ee7b7";
  ctx.lineWidth = 2;
  ctx.setLineDash([6, 4]);
  ctx.strokeRect(startX, startY, curX - startX, curY - startY);
  ctx.fillStyle = "rgba(110, 231, 183, 0.12)";
  ctx.fillRect(startX, startY, curX - startX, curY - startY);
  ctx.restore();
});

canvas.addEventListener("pointerup", () => {
  if (!isDrawing) return;
  isDrawing = false;
  ctx.putImageData(baseImageData, 0, 0);
  applyRedaction({ x: startX, y: startY, w: curX - startX, h: curY - startY });
});

fileInput.addEventListener("change", (e) => handleFile(e.target.files[0]));

window.addEventListener("paste", (e) => {
  for (const item of e.clipboardData?.items || []) {
    if (item.type.startsWith("image/")) {
      handleFile(item.getAsFile());
      break;
    }
  }
});

undoBtn.addEventListener("click", () => {
  if (!historyStack.length) return;
  baseImageData = historyStack.pop();
  ctx.putImageData(baseImageData, 0, 0);
  undoBtn.disabled = historyStack.length === 0;
});

downloadBtn.addEventListener("click", () => {
  ctx.putImageData(baseImageData, 0, 0);
  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "metablur-no-exif.png";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, "image/png");
});

passSlider.addEventListener("input", () => {
  passVal.textContent = passSlider.value;
});

radSlider.addEventListener("input", () => {
  radVal.textContent = radSlider.value;
});
