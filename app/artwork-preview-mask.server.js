/* eslint-disable no-undef */
import {
  addPixelToColorProfile,
  createEmptyColorProfile,
  finalizeColorProfile,
  getExpectedPreviewColor,
} from "./artwork-preview-validation.server.js";

const SEGMENTATION_WHITE_THRESHOLD = 244;
const SEGMENTATION_MIN_COMPONENT_RATIO = 0.0015;
const SEGMENTATION_MAX_COMPONENT_RATIO = 0.82;
const SEGMENTATION_MAX_EDGE_TOUCH_RATIO = 0.2;

export async function buildRasterCutoutPreview({
  sharp,
  maxPreviewWidth = 900,
  pngBuffer,
  extractArea,
  focusPoint,
  exclusionPoints = [],
  target,
  imageWidth,
  imageHeight,
}) {
  const { data, info } = await sharp(pngBuffer)
    .extract(extractArea)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const width = info.width;
  const height = info.height;
  const channels = info.channels;
  const foregroundMask = buildForegroundMask(data, width, height, channels);

  // Points use full-page coordinates, even when the source crop is padded.
  function pixelAt(point) {
    const x = Math.floor(point.x * imageWidth) - extractArea.left;
    const y = Math.floor(point.y * imageHeight) - extractArea.top;
    return x >= 0 && x < width && y >= 0 && y < height ? y * width + x : -1;
  }

  const { components, labels } = findMaskComponents(
    foregroundMask,
    width,
    height,
  );
  const focus = pixelAt(focusPoint);
  const selectedComponent = components[labels[focus] - 1];
  if (
    !selectedComponent ||
    selectedComponent.pixelCount <
      Math.max(25, width * height * SEGMENTATION_MIN_COMPONENT_RATIO)
  ) {
    throw new Error("The target point missed the product foreground.");
  }

  const exclusions = exclusionPoints.map(pixelAt).filter((index) => index >= 0);
  if (
    exclusions.includes(focus) ||
    exclusions.some((index) => !labels[index])
  ) {
    throw new Error(
      "Neighbor points could not be distinguished from the target or background.",
    );
  }
  const touching = exclusions.filter(
    (index) => labels[index] === selectedComponent.id,
  );
  const owners = touching.length
    ? splitTouchingProducts({
        data,
        channels,
        width,
        height,
        labels,
        focus,
        touching,
      })
    : null;
  const selectedMask = new Uint8Array(width * height);
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let selectedPixels = 0;
  let selectedEdgePixels = 0;
  const colorProfile = createEmptyColorProfile();

  for (let index = 0; index < foregroundMask.length; index += 1) {
    if (
      !foregroundMask[index] ||
      labels[index] !== selectedComponent.id ||
      (owners && owners[index] !== 1)
    ) {
      continue;
    }

    selectedMask[index] = 1;
    selectedPixels += 1;
    addPixelToColorProfile(colorProfile, data, index, channels);
    const x = index % width;
    const y = Math.floor(index / width);
    if (x === 0 || y === 0 || x === width - 1 || y === height - 1)
      selectedEdgePixels++;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }

  if (!selectedPixels) {
    throw new Error(
      "Selected foreground component did not contain source pixels.",
    );
  }

  const padding = Math.max(
    18,
    Math.round(Math.max(maxX - minX + 1, maxY - minY + 1) * 0.08),
  );
  const outputLeft = Math.max(minX - padding, 0);
  const outputTop = Math.max(minY - padding, 0);
  const outputRight = Math.min(maxX + padding + 1, width);
  const outputBottom = Math.min(maxY + padding + 1, height);
  const outputWidth = outputRight - outputLeft;
  const outputHeight = outputBottom - outputTop;
  const output = Buffer.alloc(outputWidth * outputHeight * 4);

  for (let y = outputTop; y < outputBottom; y += 1) {
    for (let x = outputLeft; x < outputRight; x += 1) {
      const sourceIndex = y * width + x;
      if (!selectedMask[sourceIndex]) {
        continue;
      }

      const sourceOffset = sourceIndex * channels;
      const outputOffset =
        ((y - outputTop) * outputWidth + (x - outputLeft)) * 4;
      output[outputOffset] = data[sourceOffset];
      output[outputOffset + 1] = data[sourceOffset + 1];
      output[outputOffset + 2] = data[sourceOffset + 2];
      output[outputOffset + 3] = data[sourceOffset + 3];
    }
  }

  const componentAreaRatio = selectedPixels / (width * height);
  const edgeTouchRatio = selectedEdgePixels / selectedPixels;
  const autoApprove =
    componentAreaRatio <= SEGMENTATION_MAX_COMPONENT_RATIO &&
    edgeTouchRatio <= SEGMENTATION_MAX_EDGE_TOUCH_RATIO;
  const segmentationStatus = autoApprove
    ? "READY"
    : edgeTouchRatio > SEGMENTATION_MAX_EDGE_TOUCH_RATIO
      ? "NEEDS_REVIEW_EDGE_TOUCH"
      : "NEEDS_REVIEW_COMPONENT_SIZE";
  const buffer = await sharp(output, {
    raw: {
      width: outputWidth,
      height: outputHeight,
      channels: 4,
    },
  })
    .resize({
      width: maxPreviewWidth,
      height: maxPreviewWidth,
      fit: "inside",
      withoutEnlargement: true,
    })
    .png({ compressionLevel: 9 })
    .toBuffer();

  return {
    buffer,
    segmentation: {
      status: segmentationStatus,
      renderMode: "RASTER_CUTOUT",
      autoApprove,
      componentAreaRatio: Number(componentAreaRatio.toFixed(4)),
      edgeTouchRatio: Number(edgeTouchRatio.toFixed(4)),
      expectedColor: getExpectedPreviewColor(target),
      colorProfile: finalizeColorProfile(colorProfile),
      selectedPixels,
      bounds: {
        x: (extractArea.left + minX) / imageWidth,
        y: (extractArea.top + minY) / imageHeight,
        width: (maxX - minX + 1) / imageWidth,
        height: (maxY - minY + 1) / imageHeight,
      },
    },
  };
}

// Close narrow white strokes only when their ends have similar ink colors.
// Preserve the original RGBA pixels, including white printing inside the outline.
function buildForegroundMask(data, width, height, channels) {
  const blocked = new Uint8Array(width * height);
  const sourceInk = (index) => !isNearWhitePixel(data, index, channels);
  function bridge(start, length, step) {
    let previous = -1;
    for (let j = 0; j < length; j++) {
      const i = start + j * step;
      if (!sourceInk(i)) continue;
      const gap = j - previous - 1;
      if (previous >= 0 && gap > 0 && gap <= 6) {
        const left = start + previous * step;
        // Use ink just inside each edge to avoid comparing pale antialiasing.
        const a =
          (previous > 0 && sourceInk(left - step) ? left - step : left) *
          channels;
        const b =
          (j + 1 < length && sourceInk(i + step) ? i + step : i) * channels;
        const difference = Math.max(
          ...[0, 1, 2].map((c) => Math.abs(data[a + c] - data[b + c])),
        );
        if (difference <= 38) {
          for (let k = left + step; k < i; k += step) blocked[k] = 1;
        }
      }
      previous = j;
    }
  }
  for (let y = 0; y < height; y++) bridge(y * width, width, 1);
  for (let x = 0; x < width; x++) bridge(x, height, width);
  const background = buildEdgeBackgroundMask(
    data,
    width,
    height,
    channels,
    blocked,
  );
  return background.map((outside, index) =>
    !outside && data[index * channels + 3] > 0 ? 1 : 0,
  );
}

// Show the detector stable numbered locations. Coordinates from the model alone
// can land on the adjacent item on a dense proof.
export function getProofAnchors(data, width, height, channels) {
  const mask = buildForegroundMask(data, width, height, channels);
  // Separate neighboring dominant inks when locating labels; the final mask still
  // uses all original colors, including printing, highlights and white seams.
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const off = i * channels,
      r = data[off],
      g = data[off + 1],
      b = data[off + 2];
    const max = Math.max(r, g, b),
      range = max - Math.min(r, g, b);
    if (max > 215 && range < 30) mask[i] = 0;
    else if (range > 25) {
      const hue =
        max === r
          ? (g - b) / range
          : max === g
            ? 2 + (b - r) / range
            : 4 + (r - g) / range;
      mask[i] = 2 + (Math.round(hue + 6) % 6);
    }
  }
  const ink = mask.slice();
  function connectStrokes(start, length, step) {
    let previous = -10;
    for (let j = 0; j < length; j++) {
      const i = start + j * step;
      if (!ink[i]) continue;
      if (j - previous <= 8 && ink[start + previous * step] === ink[i]) {
        for (let k = previous + 1; k < j; k++) mask[start + k * step] = ink[i];
      }
      previous = j;
    }
  }
  for (let y = 0; y < height; y++) connectStrokes(y * width, width, 1);
  for (let x = 0; x < width; x++) connectStrokes(x, height, width);
  const { components, labels } = findMaskComponents(mask, width, height);
  const candidates = components
    .filter(
      (c) =>
        c.pixelCount >= Math.max(25, width * height * 0.0015) &&
        c.maxX - c.minX < width * 0.85 &&
        c.maxY - c.minY < height * 0.85,
    )
    .sort((a, b) => b.pixelCount - a.pixelCount)
    .slice(0, 60)
    .sort((a, b) => a.id - b.id);
  return candidates.map((c) => {
    const midX = (c.minX + c.maxX) / 2,
      midY = (c.minY + c.maxY) / 2;
    let distance = Infinity,
      bestX,
      bestY;
    for (let y = c.minY; y <= c.maxY; y++) {
      for (let x = c.minX; x <= c.maxX; x++) {
        const i = y * width + x;
        const d = (midX - x) ** 2 + (midY - y) ** 2;
        if (
          d < distance &&
          labels[i] === c.id &&
          !isNearWhitePixel(data, i, channels)
        ) {
          distance = d;
          bestX = x;
          bestY = y;
        }
      }
    }
    return {
      point: { x: (bestX + 0.5) / width, y: (bestY + 0.5) / height },
      crop: {
        x: c.minX / width,
        y: c.minY / height,
        width: (c.maxX - c.minX + 1) / width,
        height: (c.maxY - c.minY + 1) / height,
      },
    };
  });
}

function buildEdgeBackgroundMask(data, width, height, channels, blocked) {
  const pixelCount = width * height;
  const backgroundMask = new Uint8Array(pixelCount);
  const queue = new Int32Array(pixelCount);
  let queueStart = 0;
  let queueEnd = 0;

  const enqueueIfBackground = (x, y) => {
    if (x < 0 || x >= width || y < 0 || y >= height) {
      return;
    }

    const index = y * width + x;
    if (
      blocked[index] ||
      backgroundMask[index] ||
      !isNearWhitePixel(data, index, channels)
    ) {
      return;
    }

    backgroundMask[index] = 1;
    queue[queueEnd] = index;
    queueEnd += 1;
  };

  for (let x = 0; x < width; x += 1) {
    enqueueIfBackground(x, 0);
    enqueueIfBackground(x, height - 1);
  }

  for (let y = 1; y < height - 1; y += 1) {
    enqueueIfBackground(0, y);
    enqueueIfBackground(width - 1, y);
  }

  while (queueStart < queueEnd) {
    const index = queue[queueStart];
    queueStart += 1;
    const x = index % width;
    const y = Math.floor(index / width);

    enqueueIfBackground(x + 1, y);
    enqueueIfBackground(x - 1, y);
    enqueueIfBackground(x, y + 1);
    enqueueIfBackground(x, y - 1);
  }

  return backgroundMask;
}

function isNearWhitePixel(data, index, channels) {
  const offset = index * channels;
  const red = data[offset];
  const green = data[offset + 1];
  const blue = data[offset + 2];
  const alpha = channels > 3 ? data[offset + 3] : 255;

  return (
    alpha < 16 ||
    (red >= SEGMENTATION_WHITE_THRESHOLD &&
      green >= SEGMENTATION_WHITE_THRESHOLD &&
      blue >= SEGMENTATION_WHITE_THRESHOLD)
  );
}

function findMaskComponents(mask, width, height) {
  const labels = new Int32Array(mask.length);
  const queue = new Int32Array(mask.length);
  const components = [];
  let nextId = 1;

  for (let start = 0; start < mask.length; start += 1) {
    if (!mask[start] || labels[start]) {
      continue;
    }

    const component = {
      id: nextId,
      minX: width,
      minY: height,
      maxX: -1,
      maxY: -1,
      pixelCount: 0,
    };
    let queueStart = 0;
    let queueEnd = 0;
    labels[start] = nextId;
    queue[queueEnd] = start;
    queueEnd += 1;

    while (queueStart < queueEnd) {
      const index = queue[queueStart];
      queueStart += 1;
      const x = index % width;
      const y = Math.floor(index / width);

      component.pixelCount += 1;
      component.minX = Math.min(component.minX, x);
      component.minY = Math.min(component.minY, y);
      component.maxX = Math.max(component.maxX, x);
      component.maxY = Math.max(component.maxY, y);
      if (x < width - 1) {
        const neighbor = index + 1;
        if (mask[neighbor] === mask[start] && !labels[neighbor]) {
          labels[neighbor] = nextId;
          queue[queueEnd] = neighbor;
          queueEnd += 1;
        }
      }
      if (x > 0) {
        const neighbor = index - 1;
        if (mask[neighbor] === mask[start] && !labels[neighbor]) {
          labels[neighbor] = nextId;
          queue[queueEnd] = neighbor;
          queueEnd += 1;
        }
      }
      if (y < height - 1) {
        const neighbor = index + width;
        if (mask[neighbor] === mask[start] && !labels[neighbor]) {
          labels[neighbor] = nextId;
          queue[queueEnd] = neighbor;
          queueEnd += 1;
        }
      }
      if (y > 0) {
        const neighbor = index - width;
        if (mask[neighbor] === mask[start] && !labels[neighbor]) {
          labels[neighbor] = nextId;
          queue[queueEnd] = neighbor;
          queueEnd += 1;
        }
      }
    }

    components.push(component);
    nextId += 1;
  }

  return { components, labels };
}

// Seeded watershed. Expand both sides across small color changes before crossing
// stronger outlines. Equal-cost pixels are visited in breadth-first order.
function splitTouchingProducts({
  data,
  channels,
  width,
  height,
  labels,
  focus,
  touching,
}) {
  const owners = new Uint8Array(labels.length);
  const costs = new Uint16Array(labels.length).fill(256);
  const buckets = Array.from({ length: 256 }, () => []);
  const component = labels[focus];

  function seed(index, owner) {
    if (owners[index]) return;
    owners[index] = owner;
    costs[index] = 0;
    buckets[0].push(index);
  }
  seed(focus, 1);
  for (const index of touching) seed(index, 2);

  function contrast(first, second) {
    const a = first * channels;
    const b = second * channels;
    return Math.max(
      Math.abs(data[a] - data[b]),
      Math.abs(data[a + 1] - data[b + 1]),
      Math.abs(data[a + 2] - data[b + 2]),
    );
  }
  function expand(from, to, level) {
    if (labels[to] !== component) return;
    const cost = Math.max(level, contrast(from, to));
    if (cost >= costs[to]) return;
    costs[to] = cost;
    owners[to] = owners[from];
    buckets[cost].push(to);
  }
  for (let level = 0; level < buckets.length; level++) {
    for (const index of buckets[level]) {
      if (costs[index] !== level) continue;
      const x = index % width;
      if (x > 0) expand(index, index - 1, level);
      if (x + 1 < width) expand(index, index + 1, level);
      if (index >= width) expand(index, index - width, level);
      if (index + width < width * height) expand(index, index + width, level);
    }
  }

  // A flat-color seam is an arbitrary split. Leave it for staff.
  let edges = 0;
  let strongEdges = 0;
  function inspectEdge(a, b) {
    if (owners[b] && owners[a] !== owners[b]) {
      edges++;
      if (contrast(a, b) >= 24) strongEdges++;
    }
  }
  for (let i = 0; i < owners.length; i++) {
    if (!owners[i]) continue;
    if ((i % width) + 1 < width) inspectEdge(i, i + 1);
    if (i + width < owners.length) inspectEdge(i, i + width);
  }
  if (!edges || strongEdges / edges < 0.65) {
    throw new Error("The touching products have no distinct visible boundary.");
  }
  return owners;
}
