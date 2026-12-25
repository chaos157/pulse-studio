import { P, n, clamp, hash, copyOf, remap, getTmp } from './fx-core.js';

function rippleRemap(data, w, h, p, t) {
  const amp = (n(p, 'amplitude', 35) / 100) * h * 0.055;
  const waves = 1.5 + (n(p, 'frequency', 35) / 100) * 5;
  const sp = n(p, 'speed', 40) / 100;
  remap(data, w, h, (x, y, nx, ny, out) => {
    out[0] = x + Math.sin(ny * waves + t * sp * 5) * amp;
    out[1] = y + Math.cos(nx * waves * 0.8 - t * sp * 4) * amp * 0.5;
  });
}

function waveRemap(data, w, h, p, t) {
  const amp = (n(p, 'amplitude', 35) / 100) * h * 0.07;
  const wl = 1 + (n(p, 'wavelength', 40) / 100) * 6;
  const sp = n(p, 'speed', 40) / 100;
  remap(data, w, h, (x, y, nx, ny, out) => {
    out[0] = x + Math.sin(ny * wl + t * sp * 3.5) * amp;
    out[1] = y + Math.cos(nx * wl * 0.9 + t * sp * 2.8) * amp * 0.75;
  });
}

function radialMagnify(data, w, h, strength) {
  const k = clamp(strength, -0.85, 1.8);
  remap(data, w, h, (x, y, nx, ny, out) => {
    const r = Math.hypot(nx, ny);
    if (r > 1.25) {
      out[0] = x; out[1] = y; return;
    }
    const rr = Math.max(0.0001, Math.min(1, r));
    const f = k >= 0 ? Math.pow(rr, 1 + k) : Math.pow(rr, 1 / (1 - k));
    const scale = r > 0.0001 ? f / r : 1;
    const half = Math.min(w, h) / 2;
    out[0] = w / 2 + nx * scale * half;
    out[1] = h / 2 + ny * scale * half;
  });
}

function fisheyeRemap(data, w, h, amount) {
  const k = clamp(amount / 100, 0, 1) * 0.85;
  remap(data, w, h, (x, y, nx, ny, out) => {
    const r = Math.hypot(nx, ny);
    if (r < 0.0001) {
      out[0] = x; out[1] = y; return;
    }
    const rs = r * (1 - k + k * r * r);
    const half = Math.min(w, h) / 2;
    out[0] = w / 2 + (nx / r) * rs * half;
    out[1] = h / 2 + (ny / r) * rs * half;
  });
}

function opticsRemap(data, w, h, amount) {
  const k = clamp(amount / 100, -0.8, 1.4);
  remap(data, w, h, (x, y, nx, ny, out) => {
    const r = Math.hypot(nx, ny);
    if (r < 0.0001) {
      out[0] = x; out[1] = y; return;
    }
    const rs = k >= 0 ? r * (1 + k * (1 - Math.min(1, r))) : r * (1 + k * (1 - Math.min(1, r * r)));
    const half = Math.min(w, h) / 2;
    out[0] = w / 2 + (nx / r) * rs * half;
    out[1] = h / 2 + (ny / r) * rs * half;
  });
}

function polarRemap(data, w, h, p) {
  const rot = (n(p, 'rotation', 0) * Math.PI) / 180;
  const zoom = 0.45 + n(p, 'zoom', 40) / 100 * 0.55;
  remap(data, w, h, (x, y, nx, ny, out) => {
    const r = Math.hypot(nx, ny);
    let ang = Math.atan2(ny, nx) + rot;
    ang = ((ang % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    out[0] = (ang / (Math.PI * 2)) * w * 1.15;
    out[1] = clamp(r * zoom, 0, 1.05) * h;
  });
}

function kaleidoRemap(data, w, h, p, t) {
  const seg = Math.max(3, Math.round(n(p, 'segments', 6)));
  const rot = (n(p, 'rotation', 0) * Math.PI) / 180 + t * 0.12;
  const sector = (Math.PI * 2) / seg;
  const srcCx = w / 2;
  const srcCy = h / 2;
  remap(data, w, h, (x, y, nx, ny, out) => {
    const r = Math.hypot(nx, ny);
    const a = Math.atan2(ny, nx) + rot;
    let m = ((a % sector) + sector) % sector;
    m = Math.abs(m - sector / 2);
    const ang = m + rot * 0.35;
    const rr = Math.min(1, r) * Math.min(w, h) * 0.62;
    out[0] = srcCx + Math.cos(ang) * rr;
    out[1] = srcCy + Math.sin(ang) * rr;
  });
}

function twirlRemap(data, w, h, p) {
  const strength = (n(p, 'angle', 120) * Math.PI) / 180;
  const radius = clamp(n(p, 'radius', 60) / 100, 0.05, 1.3);
  remap(data, w, h, (x, y, nx, ny, out) => {
    const r = Math.hypot(nx, ny);
    if (r >= radius) {
      out[0] = x; out[1] = y; return;
    }
    const f = 1 - r / radius;
    const a = strength * f * f;
    const c = Math.cos(a), s = Math.sin(a);
    const rx = nx * c - ny * s;
    const ry = nx * s + ny * c;
    const half = Math.min(w, h) / 2;
    out[0] = w / 2 + rx * half;
    out[1] = h / 2 + ry * half;
  });
}

function turbulentRemap(data, w, h, p, t) {
  const amp = (n(p, 'amount', 35) / 100) * h * 0.08;
  const size = 1.5 + n(p, 'size', 45) / 100 * 7;
  const evo = n(p, 'evolution', 40) / 100;
  remap(data, w, h, (x, y, nx, ny, out) => {
    const a = Math.sin(ny * size + t * evo * 2.2) * Math.cos(nx * size * 1.3 - t * evo * 1.7);
    const b = Math.sin(nx * size * 2.1 + t * evo * 1.9 + 1.7) * Math.cos(ny * size * 0.7 + t * evo * 1.3);
    out[0] = x + a * amp;
    out[1] = y + b * amp;
  });
}

function shatterPost(data, w, h, pieces, gap, t) {
  const src = copyOf(data);
  const cols = Math.max(2, Math.round(pieces));
  const rows = Math.max(2, Math.round(cols * (h / w) * 1.1));
  const cw = w / cols;
  const ch = h / rows;
  data.fill(0);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const id = r * 13.7 + c * 5.3;
      const dx = (hash(id + Math.floor(t * 3)) - 0.5) * gap * (cw * 0.12);
      const dy = (hash(id * 2.1 + Math.floor(t * 3)) - 0.5) * gap * (ch * 0.12);
      const x0 = Math.round(c * cw);
      const y0 = Math.round(r * ch);
      const x1 = Math.round((c + 1) * cw);
      const y1 = Math.round((r + 1) * ch);
      const ox = Math.round(dx);
      const oy = Math.round(dy);
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          if (x < 1 || y < 1 || x >= w - 1 || y >= h - 1) continue;
          const sx = clamp(x + ox, 0, w - 1);
          const sy = clamp(y + oy, 0, h - 1);
          const si = (sy * w + sx) * 4;
          const di = (y * w + x) * 4;
          data[di] = src[si]; data[di + 1] = src[si + 1]; data[di + 2] = src[si + 2]; data[di + 3] = src[si + 3];
        }
      }
    }
  }
}

export const DISTORT_EFFECTS = [
  {
    id: 'mirror', name: 'Mirror', cat: 'distort',
    desc: 'Mirrors one half across a movable seam.',
    params: [P('position', 'Seam Position', 20, 80, 50, 1, '%'), P('flip', 'Mirror Side', 0, 1, 0, 1, '')],
    post: (data, p, t, w, h) => {
      const src = copyOf(data);
      const pos = Math.round((n(p, 'position', 50) / 100) * w);
      const flip = n(p, 'flip', 0) >= 0.5;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const useRight = flip ? x < pos : x >= pos;
          let sx = x;
          if (useRight) {
            sx = flip ? pos + (pos - x) - 1 : pos - (x - pos) - 1;
            sx = clamp(sx, 0, w - 1);
          }
          const di = (y * w + x) * 4;
          const si = (y * w + sx) * 4;
          data[di] = src[si]; data[di + 1] = src[si + 1]; data[di + 2] = src[si + 2]; data[di + 3] = src[si + 3];
        }
      }
    },
  },
  {
    id: 'kaleidoscope', previewOnly: true, name: 'Kaleidoscope', cat: 'distort',
    desc: 'Radial mirror symmetry that turns footage into patterns.',
    params: [P('segments', 'Segments', 3, 14, 6, 1, ''), P('rotation', 'Rotation', 0, 360, 0, 1, '°'), P('speed', 'Drift', 0, 100, 25, 1, '')],
    post: (data, p, t, w, h) => kaleidoRemap(data, w, h, p, t * (n(p, 'speed', 25) / 100)),
  },
  {
    id: 'twirl', previewOnly: true, name: 'Twirl', cat: 'distort',
    desc: 'Spirals the center of the image like a vortex.',
    params: [P('angle', 'Twirl Angle', -360, 360, 135, 1, '°'), P('radius', 'Radius', 10, 120, 62, 1, '%')],
    post: (data, p, t, w, h) => twirlRemap(data, w, h, p),
  },
  {
    id: 'bulge', previewOnly: true, name: 'Bulge', cat: 'distort',
    desc: 'Magnifies the center like a glass lens.',
    params: [P('strength', 'Strength', 0, 100, 50, 1, '%')],
    post: (data, p, t, w, h) => radialMagnify(data, w, h, n(p, 'strength', 50) / 100),
  },
  {
    id: 'pinch', previewOnly: true, name: 'Pinch', cat: 'distort',
    desc: 'Squeezes the center inward for a funhouse warp.',
    params: [P('strength', 'Strength', 0, 100, 55, 1, '%')],
    post: (data, p, t, w, h) => radialMagnify(data, w, h, -(n(p, 'strength', 55) / 100) * 0.82),
  },
  {
    id: 'ripple', previewOnly: true, name: 'Ripple', cat: 'distort',
    desc: 'Liquid ripples spreading across the frame.',
    params: [P('amplitude', 'Amplitude', 0, 100, 35, 1, '%'), P('frequency', 'Frequency', 0, 100, 38, 1, ''), P('speed', 'Speed', 0, 100, 40, 1, '')],
    post: (data, p, t, w, h) => rippleRemap(data, w, h, p, t),
  },
  {
    id: 'wave-warp', previewOnly: true, name: 'Wave Warp', cat: 'distort',
    desc: 'Smooth sinusoidal waves flowing through the footage.',
    params: [P('amplitude', 'Amplitude', 0, 100, 38, 1, '%'), P('wavelength', 'Wavelength', 0, 100, 42, 1, ''), P('speed', 'Speed', 0, 100, 38, 1, '')],
    post: (data, p, t, w, h) => waveRemap(data, w, h, p, t),
  },
  {
    id: 'fisheye', previewOnly: true, name: 'Fisheye', cat: 'distort',
    desc: 'Wide-angle lens distortion with a bulging center.',
    params: [P('amount', 'Amount', 0, 100, 62, 1, '%')],
    post: (data, p, t, w, h) => fisheyeRemap(data, w, h, n(p, 'amount', 62)),
  },
  {
    id: 'squeeze', previewOnly: true, name: 'Squeeze', cat: 'distort',
    desc: 'Squeezes the image horizontally for a stylized stretch.',
    params: [P('amount', 'Amount', 0, 100, 45, 1, '%')],
    post: (data, p, t, w, h) => {
      const f = 1 + (n(p, 'amount', 45) / 100) * 0.55;
      remap(data, w, h, (x, y, nx, ny, out) => {
        out[0] = w / 2 + (x - w / 2) * f;
        out[1] = y;
      });
    },
  },
  {
    id: 'stretch', previewOnly: true, name: 'Stretch', cat: 'distort',
    desc: 'Stretches the image vertically for tall, dramatic subjects.',
    params: [P('amount', 'Amount', 0, 100, 45, 1, '%')],
    post: (data, p, t, w, h) => {
      const f = 1 / (1 + (n(p, 'amount', 45) / 100) * 0.55);
      remap(data, w, h, (x, y, nx, ny, out) => {
        out[0] = x;
        out[1] = h / 2 + (y - h / 2) * f;
      });
    },
  },
  {
    id: 'venetian-blinds', previewOnly: true, name: 'Venetian Blinds', cat: 'distort',
    desc: 'Casts slatted shadow bands across the picture.',
    params: [P('width', 'Slat Width', 4, 80, 22, 1, '%'), P('angle', 'Angle', -45, 45, 0, 1, '°'), P('opacity', 'Opacity', 0, 100, 62, 1, '%')],
    overlay: (ctx, w, h, p) => {
      const slat = Math.max(2, (n(p, 'width', 22) / 100) * h * 0.14);
      const alpha = n(p, 'opacity', 62) / 100;
      ctx.save();
      ctx.translate(w / 2, h / 2);
      ctx.rotate((n(p, 'angle', 0) * Math.PI) / 180);
      ctx.fillStyle = `rgba(4,6,10,${(alpha * 0.86).toFixed(3)})`;
      const span = Math.hypot(w, h);
      for (let y = -span / 2; y < span / 2; y += slat * 2) {
        ctx.fillRect(-span / 2, y, span, slat);
      }
      ctx.restore();
    },
  },
  {
    id: 'bad-tv', name: 'Bad TV', cat: 'distort',
    desc: 'Wobbly analog signal with jittery, tearing scanlines.',
    params: [P('strength', 'Strength', 0, 100, 55, 1, '%'), P('speed', 'Speed', 0, 100, 50, 1, '')],
    post: (data, p, t, w, h) => {
      const src = copyOf(data);
      const amp = (n(p, 'strength', 55) / 100) * w * 0.08;
      const sp = n(p, 'speed', 50) / 100;
      for (let y = 0; y < h; y++) {
        const band = Math.floor(y / Math.max(2, Math.round(h / 70)));
        const shift = Math.sin(y * 0.13 + t * sp * 6) * amp * 0.6 + (hash(band * 3.1 + Math.floor(t * sp * 9)) - 0.5) * amp * 0.8;
        const ox = Math.round(shift);
        for (let x = 0; x < w; x++) {
          const sx = clamp(x + ox, 0, w - 1);
          const di = (y * w + x) * 4;
          const si = (y * w + sx) * 4;
          data[di] = src[si]; data[di + 1] = src[si + 1]; data[di + 2] = src[si + 2]; data[di + 3] = src[si + 3];
        }
      }
    },
    overlay: (ctx, w, h, p) => {
      const a = n(p, 'strength', 55) / 100;
      ctx.save();
      ctx.fillStyle = `rgba(0,0,0,${(0.24 * a).toFixed(3)})`;
      for (let y = 0; y < h; y += 4) ctx.fillRect(0, y, w, 2);
      ctx.restore();
    },
  },
  {
    id: 'liquid', previewOnly: true, name: 'Liquid', cat: 'distort',
    desc: 'Organic, flowing warp like looking through moving water.',
    params: [P('amount', 'Amount', 0, 100, 45, 1, '%'), P('scale', 'Scale', 10, 100, 45, 1, '%'), P('speed', 'Speed', 0, 100, 38, 1, '')],
    post: (data, p, t, w, h) => {
      const amp = (n(p, 'amount', 45) / 100) * h * 0.085;
      const sc = 1.5 + (n(p, 'scale', 45) / 100) * 5;
      const sp = n(p, 'speed', 38) / 100;
      remap(data, w, h, (x, y, nx, ny, out) => {
        const a = Math.sin(ny * sc + t * sp * 2.1) + 0.5 * Math.sin(ny * sc * 2.3 - nx * sc * 0.8 + t * sp * 3.1) + 0.35 * Math.cos(nx * sc * 1.4 + t * sp * 1.4);
        const b = Math.cos(nx * sc * 0.9 - t * sp * 2.4) + 0.5 * Math.cos(nx * sc * 2.1 + ny * sc * 1.1 + t * sp * 2.7) + 0.3 * Math.sin(ny * sc * 1.6 - t * sp * 1.9);
        out[0] = x + a * amp * 0.6;
        out[1] = y + b * amp * 0.6;
      });
    },
  },
  {
    id: 'melt', previewOnly: true, name: 'Melt', cat: 'distort',
    desc: 'Drippy vertical smears like paint running down the frame.',
    params: [P('amount', 'Amount', 0, 100, 48, 1, '%'), P('speed', 'Speed', 0, 100, 30, 1, '')],
    post: (data, p, t, w, h) => {
      const amp = (n(p, 'amount', 48) / 100) * h * 0.1;
      const sp = n(p, 'speed', 30) / 100;
      remap(data, w, h, (x, y, nx, ny, out) => {
        const drip = Math.pow(Math.max(0, Math.sin(nx * 5.2 + 0.8) * 0.5 + 0.5 + Math.sin(nx * 13.7) * 0.25), 2);
        const flow = 0.55 + 0.45 * Math.sin(t * sp * 1.8 + nx * 4);
        out[0] = x + Math.sin(y * 0.035 + t * sp * 2) * amp * 0.18;
        out[1] = y - drip * flow * amp * (0.35 + 0.65 * Math.max(0, ny + 0.2));
      });
    },
  },
  {
    id: 'perspective-tilt', previewOnly: true, name: 'Perspective Tilt', cat: 'distort',
    desc: 'Keystone perspective that tilts the whole frame.',
    params: [P('tilt', 'Horizontal Tilt', -60, 60, 34, 1, ''), P('lean', 'Vertical Lean', -60, 60, 18, 1, '')],
    post: (data, p, t, w, h) => {
      const kx = n(p, 'tilt', 34) / 100;
      const ky = n(p, 'lean', 18) / 100;
      remap(data, w, h, (x, y, nx, ny, out) => {
        out[0] = w / 2 + (x - w / 2) * (1 - kx * ny * 0.85);
        out[1] = h / 2 + (y - h / 2) * (1 - ky * nx * 0.85);
      });
    },
  },
  {
    id: 'turbulent-displace', previewOnly: true, name: 'Turbulent Displace', cat: 'distort',
    desc: 'Noisy, painterly displacement with evolving turbulence.',
    params: [P('amount', 'Amount', 0, 100, 38, 1, '%'), P('size', 'Size', 0, 100, 45, 1, '%'), P('evolution', 'Evolution', 0, 100, 40, 1, '')],
    post: (data, p, t, w, h) => turbulentRemap(data, w, h, p, t),
  },
  {
    id: 'optics-compensation', previewOnly: true, name: 'Optics Compensation', cat: 'distort',
    desc: 'Lens correction that bends straight lines in or out.',
    params: [P('amount', 'Amount', -80, 100, 48, 1, '%')],
    post: (data, p, t, w, h) => opticsRemap(data, w, h, n(p, 'amount', 48)),
  },
  {
    id: 'polar-coordinates', previewOnly: true, name: 'Polar Coordinates', cat: 'distort',
    desc: 'Wraps the picture into a rotating polar projection.',
    params: [P('rotation', 'Rotation', 0, 360, 0, 1, '°'), P('zoom', 'Zoom', 0, 100, 42, 1, '%')],
    post: (data, p, t, w, h) => polarRemap(data, w, h, p),
  },
  {
    id: 'shatter', previewOnly: true, name: 'Shatter', cat: 'distort',
    desc: 'Breaks the image into shifting glass-like tiles.',
    params: [P('pieces', 'Pieces', 2, 10, 5, 1, ''), P('gap', 'Separation', 0, 100, 35, 1, '%'), P('speed', 'Speed', 0, 100, 25, 1, '')],
    post: (data, p, t, w, h) => shatterPost(data, w, h, n(p, 'pieces', 5), n(p, 'gap', 35), t * (n(p, 'speed', 25) / 100)),
    overlay: (ctx, w, h, p) => {
      const pieces = Math.max(2, Math.round(n(p, 'pieces', 5)));
      const rows = Math.max(2, Math.round(pieces * (h / w) * 1.1));
      const cw = w / pieces;
      const ch = h / rows;
      ctx.save();
      ctx.strokeStyle = 'rgba(225,240,255,0.22)';
      ctx.lineWidth = Math.max(1, w / 640);
      for (let r = 0; r < rows; r++) {
        ctx.beginPath();
        ctx.moveTo(0, r * ch);
        ctx.lineTo(w, r * ch);
        ctx.stroke();
      }
      for (let c = 0; c < pieces; c++) {
        ctx.beginPath();
        ctx.moveTo(c * cw, 0);
        ctx.lineTo(c * cw, h);
        ctx.stroke();
      }
      ctx.restore();
    },
  },
];
