/**
 * Procedural demo: an abstract sunset portrait and a few hundred little
 * painted "photos", generated entirely in the browser so visitors can try the
 * real pipeline without uploading anything.
 */
import { makeCanvas, canvasToBlob } from "./imaging.js";

function rng(seed) {
  return function () {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hsl(h, s, l) {
  return `hsl(${h} ${Math.max(0, Math.min(100, s))}% ${Math.max(0, Math.min(100, l))}%)`;
}

function drawTargetCanvas() {
  const W = 800;
  const H = 1000;
  const canvas = makeCanvas(W, H);
  const g = canvas.getContext("2d");

  const sky = g.createLinearGradient(0, 0, 0, H * 0.75);
  sky.addColorStop(0, "#1c2b57");
  sky.addColorStop(0.45, "#8a4a78");
  sky.addColorStop(0.75, "#f08a4b");
  sky.addColorStop(1, "#ffd48a");
  g.fillStyle = sky;
  g.fillRect(0, 0, W, H);

  const orb = g.createRadialGradient(W * 0.62, H * 0.42, 6, W * 0.62, H * 0.42, W * 0.46);
  orb.addColorStop(0, "#fffbe8");
  orb.addColorStop(0.28, "#ffe08a");
  orb.addColorStop(0.55, "rgba(255,150,80,0.55)");
  orb.addColorStop(1, "rgba(255,120,80,0)");
  g.fillStyle = orb;
  g.fillRect(0, 0, W, H);

  const cols = ["#6b3a63", "#3f2a5a", "#223a58", "#0f2a33"];
  for (let k = 0; k < 4; k++) {
    g.fillStyle = cols[k];
    g.beginPath();
    g.moveTo(0, H);
    const base = H * (0.62 + k * 0.09);
    for (let x = 0; x <= W; x += 10) {
      const y = base + Math.sin(x / (110 - k * 16) + k * 2) * (40 - k * 6) + Math.sin(x / 47 + k) * 12;
      g.lineTo(x, y);
    }
    g.lineTo(W, H);
    g.closePath();
    g.fill();
  }

  // a few stars in the upper sky
  const r = rng(19);
  for (let i = 115; i < 130; i++) {
    g.fillStyle = `rgba(255,250,230,${0.35 + r() * 0.5})`;
    g.beginPath();
    g.arc(r() * W, r() * H * 0.32, 1 + r() * 1.6, 0, Math.PI * 2);
    g.fill();
  }
  return canvas;
}

function drawDemoTile(g, size, index, r) {
  const hue = r() * 360;
  const sat = 22 + r() * 68;
  const light = 16 + r() * 62;
  const style = index % 6;

  const grad = g.createLinearGradient(0, 0, size, size);
  grad.addColorStop(0, hsl(hue, sat, light));
  grad.addColorStop(0.55, hsl(hue + (r() - 0.5) * 80, sat * 0.9, light + 12));
  grad.addColorStop(1, hsl(hue + (r() - 0.5) * 140, sat, light - 10));
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);

  const accentHue = hue + 70 + r() * 190;
  g.fillStyle = hsl(accentHue, 45 + r() * 45, 30 + r() * 50);

  if (style === 0) {
    // sun / moon disc over a horizon
    g.beginPath();
    g.arc(size * (0.28 + r() * 0.44), size * (0.25 + r() * 0.3), size * (0.14 + r() * 0.12), 0, Math.PI * 2);
    g.fill();
    g.fillStyle = hsl(hue + 25, sat * 0.8, 14 + r() * 20);
    g.fillRect(0, size * (0.62 + r() * 0.15), size, size);
  } else if (style === 1) {
    // layered rolling hills
    for (let k = 0; k < 3; k++) {
      g.fillStyle = hsl(accentHue + k * 25, 35 + r() * 35, 20 + k * 16 + r() * 10);
      g.beginPath();
      g.moveTo(0, size);
      const base = size * (0.42 + k * 0.17);
      for (let x = 0; x <= size; x += 12) {
        g.lineTo(x, base + Math.sin(x / (32 + k * 13) + r() * 6 + k) * (size * 0.09));
      }
      g.lineTo(size, size);
      g.closePath();
      g.fill();
    }
  } else if (style === 2) {
    // portrait-ish window of rectangles
    for (let k = 0; k < 4; k++) {
      g.fillStyle = hsl(accentHue + k * 40, 40 + r() * 40, 24 + r() * 48);
      const x = size * (0.08 + r() * 0.56);
      const y = size * (0.08 + r() * 0.5);
      g.fillRect(x, y, size * (0.12 + r() * 0.34), size * (0.12 + r() * 0.45));
    }
  } else if (style === 3) {
    // leaves / petals fan
    g.save();
    g.translate(size * (0.35 + r() * 0.3), size * (0.35 + r() * 0.3));
    for (let k = 0; k < 7; k++) {
      g.rotate((Math.PI * 2) / 7 + r() * 0.2);
      g.fillStyle = hsl(accentHue + k * 14, 45 + r() * 35, 30 + r() * 38);
      g.beginPath();
      g.ellipse(size * 0.18, 0, size * 0.22, size * 0.075, 0, 0, Math.PI * 2);
      g.fill();
    }
    g.restore();
  } else if (style === 4) {
    // busy stripes
    for (let k = 0; k < 9; k++) {
      g.fillStyle = hsl(hue + k * 30 + r() * 50, 40 + r() * 45, 18 + r() * 62);
      g.save();
      g.translate(size * 0.5, size * 0.5);
      g.rotate(-0.7 + r() * 1.4);
      g.fillRect(-size, -size * 0.5 + k * size * 0.13, size * 2, size * 0.07);
      g.restore();
    }
  } else {
    // tiny mosaic of circles
    for (let k = 0; k < 10; k++) {
      g.fillStyle = hsl(accentHue + k * 26, 35 + r() * 55, 22 + r() * 56);
      g.beginPath();
      g.arc(r() * size, r() * size, size * (0.05 + r() * 0.15), 0, Math.PI * 2);
      g.fill();
    }
  }

  // gentle vignette so every tile looks like a small photograph
  const vg = g.createRadialGradient(size * 0.5, size * 0.5, size * 0.25, size * 0.5, size * 0.5, size * 0.78);
  vg.addColorStop(0, "rgba(0,0,0,0)");
  vg.addColorStop(1, "rgba(0,0,0,0.22)");
  g.fillStyle = vg;
  g.fillRect(0, 0, size, size);
}

/** A drawn person, for trying patterns: a face shows what they can do. */
export async function makeDemoPortrait() {
  const [W, H] = [900, 1125];
  const canvas = makeCanvas(W, H);
  const g = canvas.getContext("2d");
  const fade = (x0, y0, x1, y1, ...stops) => {
    const f = g.createLinearGradient(x0, y0, x1, y1);
    stops.forEach((c, i) => f.addColorStop(i / (stops.length - 1), c));
    return f;
  };
  const oval = (x, y, rx, ry, fill, turn = 0) => {
    g.fillStyle = fill;
    g.beginPath();
    g.ellipse(x, y, rx, ry, turn, 0, Math.PI * 2);
    g.fill();
  };
  const path = (fill, draw) => {
    g.fillStyle = fill;
    g.beginPath();
    draw();
    g.fill();
  };
  const stroke = (colour, width, draw) => {
    g.strokeStyle = colour;
    g.lineWidth = width;
    g.lineCap = "round";
    g.beginPath();
    draw();
    g.stroke();
  };

  // Sea, sky and a hill, out of focus.
  g.fillStyle = fade(0, 0, 0, H, "#8fc3e2", "#cfe5ea", "#e9d9b4");
  g.fillRect(0, 0, W, H);
  path("#6f9f7a", () => {
    g.moveTo(0, 560);
    g.bezierCurveTo(180, 430, 330, 520, 480, 600);
    g.bezierCurveTo(650, 520, 800, 480, W, 590);
    g.lineTo(W, 760);
    g.lineTo(0, 760);
  });
  g.fillStyle = fade(0, 690, 0, H, "#3f8fb0", "#2b6e93");
  g.fillRect(0, 690, W, H - 690);

  // Hair behind, shoulders, neck.
  oval(450, 470, 262, 318, "#2a1b17");
  path("#2a1b17", () => g.roundRect(195, 470, 510, 400, 120));
  path(fade(120, 0, 780, 0, "#d8453a", "#9d2430"), () => {
    g.moveTo(60, H);
    g.bezierCurveTo(80, 900, 250, 860, 370, 830);
    g.lineTo(530, 830);
    g.bezierCurveTo(660, 860, 820, 900, 840, H);
  });
  path(fade(350, 0, 560, 0, "#b87a55", "#8d5638"), () => {
    g.moveTo(365, 660);
    g.lineTo(535, 660);
    g.bezierCurveTo(535, 800, 560, 835, 590, 850);
    g.quadraticCurveTo(450, 960, 310, 850);
    g.bezierCurveTo(345, 835, 365, 800, 365, 660);
  });

  // Face, lit from the left.
  oval(450, 480, 196, 250, fade(255, 0, 650, 0, "#e2ab82", "#cf9068", "#a26a48"));
  oval(345, 560, 62, 48, "rgba(222,120,95,.35)");
  oval(548, 560, 58, 48, "rgba(190,88,70,.32)");
  // Fringe swept to one side.
  path("#33211b", () => {
    g.moveTo(228, 480);
    g.bezierCurveTo(215, 190, 450, 130, 600, 230);
    g.bezierCurveTo(690, 290, 690, 420, 668, 500);
    g.bezierCurveTo(640, 400, 590, 330, 520, 300);
    g.bezierCurveTo(430, 360, 300, 350, 262, 400);
    g.bezierCurveTo(245, 430, 240, 455, 228, 480);
  });
  stroke("rgba(140,95,70,.55)", 12, () => {
    g.moveTo(300, 290);
    g.bezierCurveTo(360, 210, 470, 200, 560, 245);
  });

  for (const x of [370, 530]) {
    stroke("#2f1d17", 15, () => {
      g.moveTo(x - 42, 428);
      g.quadraticCurveTo(x, 402, x + 42, 426);
    });
    oval(x, 475, 41, 21, "#f6f1ea");
    oval(x, 475, 20, 21, "#4a2c1c");
    oval(x, 475, 10, 11, "#120c0a");
    oval(x - 7, 467, 6, 6, "#ffffff");
    stroke("#1f1411", 9, () => {
      g.moveTo(x - 42, 471);
      g.quadraticCurveTo(x, 440, x + 42, 471);
    });
  }
  stroke("rgba(120,66,42,.65)", 11, () => {
    g.moveTo(462, 490);
    g.quadraticCurveTo(488, 560, 470, 578);
    g.quadraticCurveTo(446, 590, 424, 576);
  });
  // A smile, with teeth.
  path("#8c2b30", () => {
    g.moveTo(366, 624);
    g.quadraticCurveTo(450, 648, 534, 624);
    g.quadraticCurveTo(450, 722, 366, 624);
  });
  path("#fbf6ee", () => {
    g.moveTo(386, 635);
    g.quadraticCurveTo(450, 652, 514, 635);
    g.quadraticCurveTo(450, 680, 386, 635);
  });
  stroke("#b5484a", 11, () => {
    g.moveTo(366, 624);
    g.quadraticCurveTo(450, 645, 534, 624);
  });
  const blob = await canvasToBlob(canvas, "image/jpeg", 0.92);
  return new File([blob], "demo-portrait.jpg", { type: "image/jpeg" });
}

export async function makeDemoData(onProgress) {
  const targetCanvas = drawTargetCanvas();
  const targetBlob = await canvasToBlob(targetCanvas, "image/jpeg", 0.92);
  const targetFile = new File([targetBlob], "demo-portrait.jpg", { type: "image/jpeg" });

  const total = 320;
  const perGroup = total / 2;
  const results = new Array(total);
  const batchSize = 20;
  const size = 220;

  for (let start = 0; start < total; start += batchSize) {
    const end = Math.min(total, start + batchSize);
    const jobs = [];
    for (let i = start; i < end; i++) {
      jobs.push(
        (async () => {
          const r = rng(9001 + i * 977);
          const canvas = makeCanvas(size, size);
          const g = canvas.getContext("2d");
          drawDemoTile(g, size, i, r);
          const blob = await canvasToBlob(canvas, "image/jpeg", 0.88);
          const group = i < perGroup ? "family-a" : "family-b";
          const name = `demo-${String(i + 1).padStart(3, "0")}.jpg`;
          const file = new File([blob], name, { type: "image/jpeg" });
          results[i] = { file, path: `Demo/${group}/${name}` };
        })()
      );
    }
    await Promise.all(jobs);
    if (onProgress) onProgress(end, total);
  }

  return { targetFile, sourceItems: results };
}
