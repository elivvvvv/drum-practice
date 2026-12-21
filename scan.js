const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const cross = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
const distance = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
const area = (points) => points.reduce((sum, point, i) => sum + cross(points[0], point,
  points[(i + 1) % points.length]), 0) / 2;

function neighborhood(input, w, h, combine) {
  const output = new Uint8Array(input.length);
  for (let y = 0; y < h; y++) {
    const top = Math.max(y - 1, 0) * w;
    const middle = y * w;
    const bottom = Math.min(y + 1, h - 1) * w;
    for (let x = 0; x < w; x++) {
      const left = Math.max(x - 1, 0), right = Math.min(x + 1, w - 1);
      output[middle + x] = combine(input[top + left], input[top + x], input[top + right],
        input[middle + left], input[middle + x], input[middle + right],
        input[bottom + left], input[bottom + x], input[bottom + right]);
    }
  }
  return output;
}

function otsu(gray) {
  const counts = new Uint32Array(256);
  let total = 0;
  for (const value of gray) {
    counts[value]++;
    total += value;
  }
  let leftN = 0, leftSum = 0, best = 0, threshold = 0, contrast = 0;
  for (let value = 0; value < 255; value++) {
    leftN += counts[value];
    leftSum += value * counts[value];
    const rightN = gray.length - leftN;
    if (!leftN || !rightN) continue;
    const gap = (total - leftSum) / rightN - leftSum / leftN;
    const score = leftN * rightN * gap ** 2;
    if (score <= best) continue;
    best = score;
    threshold = value;
    contrast = gap;
  }
  return { threshold, contrast };
}

function hullOf(points) {
  points.sort((a, b) => a.x - b.x || a.y - b.y);
  const half = (ordered) => {
    const halfHull = [];
    for (const point of ordered) {
      while (halfHull.length >= 2 && cross(halfHull.at(-2), halfHull.at(-1), point) <= 0) halfHull.pop();
      halfHull.push(point);
    }
    halfHull.pop();
    return halfHull;
  };
  return [...half(points), ...half(points.reverse())];
}

function* paperHulls(mask, w, h) {
  const queue = new Int32Array(mask.length);
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start]) continue;
    mask[start] = 0;
    queue[0] = start;
    let size = 1;
    for (let i = 0; i < size; i++) {
      const pos = queue[i], x = pos % w;
      for (const next of [x > 0 ? pos - 1 : -1, x < w - 1 ? pos + 1 : -1, pos - w, pos + w]) {
        if (!mask[next]) continue;
        mask[next] = 0;
        queue[size++] = next;
      }
    }
    if (size < mask.length * 0.1) continue;

    // A row's leftmost and rightmost points suffice for the convex hull.
    const left = new Int32Array(h).fill(w), right = new Int32Array(h).fill(-1);
    for (let i = 0; i < size; i++) {
      const x = queue[i] % w, y = Math.floor(queue[i] / w);
      left[y] = Math.min(left[y], x);
      right[y] = Math.max(right[y], x);
    }
    const points = [];
    for (let y = 0; y < h; y++) {
      if (right[y] < 0) continue;
      points.push({ x: left[y], y });
      if (left[y] !== right[y]) points.push({ x: right[y], y });
    }
    yield hullOf(points);
  }
}

function edgeContrast(quad, gray, w, h) {
  const margin = Math.max(2, Math.min(w, h) * 0.023);
  return quad.map((a, i) => {
    const b = quad[(i + 1) % 4];
    const length = distance(a, b);
    const dx = (a.y - b.y) * margin / length, dy = (b.x - a.x) * margin / length;
    let sum = 0;
    for (let step = 1; step <= 9; step++) {
      const x = a.x + (b.x - a.x) * step / 10;
      const y = a.y + (b.y - a.y) * step / 10;
      const insideX = clamp(Math.round(x + dx), 0, w - 1), insideY = clamp(Math.round(y + dy), 0, h - 1);
      const outsideX = Math.round(x - dx), outsideY = Math.round(y - dy);
      if (outsideX < 0 || outsideX >= w || outsideY < 0 || outsideY >= h) continue;
      sum += gray[insideY * w + insideX] - gray[outsideY * w + outsideX];
    }
    return sum / 9;
  });
}

// Input is a grayscale preview (long side at most 512px); output is TL, TR, BR, BL in 0…1.
export function detectQuad(gray, w, h) {
  const fallback = { automatic: false, quad: [
    { x: 0.05, y: 0.05 }, { x: 0.95, y: 0.05 }, { x: 0.95, y: 0.95 }, { x: 0.05, y: 0.95 },
  ] };
  if (Math.min(w, h) < 8) return fallback;
  const blurred = neighborhood(gray, w, h, (a, b, c, d, e, f, g, i, j) =>
    (a + b + c + d + e + f + g + i + j) / 9);
  const { threshold, contrast } = otsu(blurred);
  if (contrast < 18) return fallback;

  let best = null, bestScore = 0;
  for (const level of [threshold, threshold - contrast * 0.52]) {
    const bright = blurred.map((value) => Number(value > level));
    const closed = neighborhood(neighborhood(bright, w, h, Math.max), w, h, Math.min);
    for (const hull of paperHulls(closed, w, h)) {
      const hullArea = area(hull);
      const quad = hull.slice();
      while (quad.length > 4) {
        let weakest = 0, smallest = Infinity;
        for (let i = 0; i < quad.length; i++) {
          const triangle = cross(quad.at(i - 1), quad[i], quad[(i + 1) % quad.length]);
          if (triangle >= smallest) continue;
          weakest = i;
          smallest = triangle;
        }
        quad.splice(weakest, 1);
      }
      if (!validQuad(quad)) continue;
      const quadArea = area(quad), fit = quadArea / hullArea;
      if (fit < 0.78 || quadArea < 0.12 * w * h) continue;
      const edges = edgeContrast(quad, blurred, w, h);
      if (edges.filter((value) => value >= 12).length < 3 || edges.some((value) => value < -8)) continue;
      const score = Math.sqrt(quadArea) * fit * edges.reduce((sum, value) => sum + clamp(value, 0, 80), 0);
      if (score <= bestScore) continue;
      best = quad;
      bestScore = score;
    }
  }
  if (!best) return fallback;
  const first = best.reduce((index, p, i) => p.x + p.y < best[index].x + best[index].y ? i : index, 0);
  const quad = [...best.slice(first), ...best.slice(0, first)]
    .map(({ x, y }) => ({ x: x / (w - 1), y: y / (h - 1) }));
  return { quad, automatic: true };
}

function validQuad(points) {
  if (points.length !== 4 || points.some(({ x, y }) => !Number.isFinite(x) || !Number.isFinite(y))) return false;
  const scale = Math.max(...points.map((p, i) => distance(p, points[(i + 1) % 4])));
  const turns = points.map((p, i) => cross(p, points[(i + 1) % 4], points[(i + 2) % 4]));
  const minimum = scale ** 2 * 0.001;
  return turns.every((v) => v > minimum) || turns.every((v) => v < -minimum);
}

export function solveHomography(from, to) {
  if (!validQuad(from) || !validQuad(to)) return null;
  const { x: ox, y: oy } = from[0];
  // Fix the denominator to 1 at the first source point, then solve the eight coefficients.
  const rows = from.flatMap((p, i) => {
    const x = p.x - ox, y = p.y - oy, { x: u, y: v } = to[i];
    return [[x, y, 1, 0, 0, 0, -x * u, -y * u, u], [0, 0, 0, x, y, 1, -x * v, -y * v, v]];
  });
  for (let col = 0; col < 8; col++) {
    let pivot = col;
    for (let row = col + 1; row < 8; row++) {
      if (Math.abs(rows[row][col]) > Math.abs(rows[pivot][col])) pivot = row;
    }
    [rows[col], rows[pivot]] = [rows[pivot], rows[col]];
    const divisor = rows[col][col];
    if (Math.abs(divisor) < 1e-12) return null;
    for (let j = col; j < 9; j++) rows[col][j] /= divisor;
    for (let row = 0; row < 8; row++) {
      if (row === col) continue;
      const factor = rows[row][col];
      for (let j = col; j < 9; j++) rows[row][j] -= factor * rows[col][j];
    }
  }
  const [a, b, c, d, e, f, g, h] = rows.map((row) => row[8]);
  return new Float64Array([a, b, c - a * ox - b * oy, d, e, f - d * ox - e * oy, g, h, 1 - g * ox - h * oy]);
}

export function warpPerspective(rgba, w, h, quad, maxSide = 2200) {
  const src = quad.map(({ x, y }) => ({ x: x * (w - 1), y: y * (h - 1) }));
  if (area(src) <= 0) return null;
  const [tl, tr, br, bl] = src;
  const horizontal = 1 + (distance(tl, tr) + distance(bl, br)) / 2;
  const vertical = 1 + (distance(tl, bl) + distance(tr, br)) / 2;
  const scale = Math.min(1, maxSide / Math.max(horizontal, vertical));
  const width = Math.max(2, Math.round(horizontal * scale));
  const height = Math.max(2, Math.round(vertical * scale));
  const matrix = solveHomography([
    { x: 0, y: 0 }, { x: width - 1, y: 0 }, { x: width - 1, y: height - 1 }, { x: 0, y: height - 1 },
  ], src);
  if (!matrix) return null;

  const [a, b, c, d, e, f, g, j, k] = matrix;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      const z = g * x + j * y + k;
      const sx = clamp((a * x + b * y + c) / z, 0, w - 1);
      const sy = clamp((d * x + e * y + f) / z, 0, h - 1);
      const left = Math.floor(sx), top = Math.floor(sy);
      const right = Math.min(left + 1, w - 1), bottom = Math.min(top + 1, h - 1);
      const fx = sx - left, fy = sy - top;
      const p = (top * w + left) * 4, q = (top * w + right) * 4;
      const r = (bottom * w + left) * 4, s = (bottom * w + right) * 4;
      for (let channel = 0; channel < 4; channel++) {
        data[i + channel] = (rgba[p + channel] * (1 - fx) + rgba[q + channel] * fx) * (1 - fy)
          + (rgba[r + channel] * (1 - fx) + rgba[s + channel] * fx) * fy;
      }
    }
  }
  return { data, width, height };
}

export function enhancePaper(rgba, w, h) {
  const cols = Math.ceil(w / 32), rows = Math.ceil(h / 32);
  const background = new Float32Array(cols * rows);
  const histogram = new Uint32Array(256);
  for (let row = 0; row < rows; row++) {
    const top = Math.floor(row * h / rows), bottom = Math.floor((row + 1) * h / rows);
    for (let col = 0; col < cols; col++) {
      const left = Math.floor(col * w / cols), right = Math.floor((col + 1) * w / cols);
      histogram.fill(0);
      for (let y = top; y < bottom; y++) {
        for (let x = left; x < right; x++) {
          const i = (y * w + x) * 4;
          histogram[(77 * rgba[i] + 150 * rgba[i + 1] + 29 * rgba[i + 2]) >> 8]++;
        }
      }
      const rank = Math.ceil((bottom - top) * (right - left) * 0.9);
      let value = 0, count = histogram[0];
      while (count < rank) count += histogram[++value];
      background[row * cols + col] = value;
    }
  }

  const result = new Uint8ClampedArray(rgba.length);
  for (let y = 0, i = 0; y < h; y++) {
    const gy = (y + 0.5) * rows / h - 0.5;
    const top = clamp(Math.floor(gy), 0, Math.max(0, rows - 2)), bottom = Math.min(top + 1, rows - 1);
    for (let x = 0; x < w; x++, i += 4) {
      const gx = (x + 0.5) * cols / w - 0.5;
      const left = clamp(Math.floor(gx), 0, Math.max(0, cols - 2)), right = Math.min(left + 1, cols - 1);
      const fx = gx - left, fy = gy - top;
      const a = background[top * cols + left], b = background[top * cols + right];
      const c = background[bottom * cols + left], d = background[bottom * cols + right];
      const paper = (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy;
      const gain = Math.min(1.8, 247 / Math.max(1, paper));
      result[i] = rgba[i] * gain;
      result[i + 1] = rgba[i + 1] * gain;
      result[i + 2] = rgba[i + 2] * gain;
      result[i + 3] = rgba[i + 3];
    }
  }
  return result;
}
