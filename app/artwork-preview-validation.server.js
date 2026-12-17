const PREVIEW_MAX_DUPLICATE_CROP_IOU = 0.62;
const PREVIEW_MAX_SAME_ITEM_COLOR_CROP_IOU = 0.18;
const PREVIEW_BLACK_MIN_DARK_RATIO = 0.28;
const PREVIEW_BLACK_MAX_RED_RATIO = 0.16;
const PREVIEW_RED_MIN_RED_RATIO = 0.24;

export function validatePreviewAutoApproval({
  target,
  detection,
  upload,
  detections,
  targets,
}) {
  const reasons = [];

  if (detection.targetKey !== target.targetKey) {
    reasons.push("Detection target key does not match the import JSON target.");
  }

  if (detection.isObscured) {
    reasons.push(
      "Part of the target product is hidden or clipped on the proof.",
    );
  }

  if (!upload?.segmentation?.autoApprove) {
    reasons.push(
      `Segmentation requires review: ${
        upload?.segmentation?.error ||
        upload?.segmentation?.status ||
        "unknown status"
      }.`,
    );
  }

  const colorReason = getColorSanityReviewReason({
    target,
    colorProfile: upload?.segmentation?.colorProfile,
  });
  if (colorReason) {
    reasons.push(colorReason);
  }

  reasons.push(
    ...getDetectionOverlapReviewReasons({
      bounds: upload?.segmentation?.bounds,
      target,
      detection,
      detections,
      targets,
    }),
  );

  return {
    autoApprove: reasons.length === 0,
    reasons,
  };
}

export function getExpectedPreviewColor(target) {
  const colorCode = normalizeString(target?.itemColor).toLowerCase();
  const colorDescription = normalizeString(
    target?.itemColorDescription,
  ).toLowerCase();

  if (colorCode === "010" || colorDescription.includes("black")) {
    return "black";
  }

  if (colorCode === "600" || colorDescription.includes("blue")) return "blue";

  if (colorCode === "900" || colorDescription.includes("red")) {
    return "red";
  }

  return null;
}

export function createEmptyColorProfile() {
  return {
    foregroundPixels: 0,
    nonLightPixels: 0,
    darkPixels: 0,
    redPixels: 0,
    bluePixels: 0,
  };
}

export function addPixelToColorProfile(profile, data, index, channels) {
  const offset = index * channels;
  const red = data[offset];
  const green = data[offset + 1];
  const blue = data[offset + 2];
  const alpha = channels > 3 ? data[offset + 3] : 255;

  if (alpha < 16) {
    return;
  }

  profile.foregroundPixels += 1;
  const brightness = (red * 299 + green * 587 + blue * 114) / 1000;
  if (brightness >= 235) {
    return;
  }

  profile.nonLightPixels += 1;
  if (red < 90 && green < 90 && blue < 90) {
    profile.darkPixels += 1;
  }
  if (blue >= 55 && blue > red * 1.3 && blue > green * 1.2)
    profile.bluePixels++;
  if (red >= 130 && red > green * 1.25 && red > blue * 1.25) {
    profile.redPixels += 1;
  }
}

export function finalizeColorProfile(profile) {
  const denominator = Math.max(1, profile.nonLightPixels);
  return {
    foregroundPixels: profile.foregroundPixels,
    nonLightPixels: profile.nonLightPixels,
    darkRatio: roundRatio(profile.darkPixels / denominator),
    blueRatio: roundRatio(profile.bluePixels / denominator),
    redRatio: roundRatio(profile.redPixels / denominator),
  };
}

function getDetectionOverlapReviewReasons({
  bounds,
  target,
  detection,
  detections,
  targets,
}) {
  const reasons = [];
  const targetsByKey = new Map(
    targets.map((previewTarget) => [previewTarget.targetKey, previewTarget]),
  );

  let touchesSibling = false;
  let widerSibling = false;
  for (const otherDetection of detections) {
    if (
      otherDetection === detection ||
      otherDetection.targetKey === detection.targetKey ||
      otherDetection.pageNumber !== detection.pageNumber
    ) {
      continue;
    }

    const otherTarget = targetsByKey.get(otherDetection.targetKey);
    if (!otherTarget) {
      continue;
    }

    const iou = calculateCropIou(
      bounds || detection.crop,
      otherDetection.anchorBounds || otherDetection.crop,
    );
    if (iou >= PREVIEW_MAX_DUPLICATE_CROP_IOU) {
      reasons.push(
        `Crop overlaps another target too much (${roundRatio(iou)} IoU).`,
      );
      continue;
    }

    const sameItemDifferentColor =
      normalizeString(target.itemId) === normalizeString(otherTarget.itemId) &&
      normalizeString(target.itemDescription) ===
        normalizeString(otherTarget.itemDescription) &&
      normalizeString(target.itemColor) !==
        normalizeString(otherTarget.itemColor);

    // Aligned colorways at the same scale can hide each other's side edges.
    // A narrower outline in a touching row merits human inspection.
    const reference = otherDetection.anchorBounds;
    if (
      sameItemDifferentColor &&
      bounds &&
      reference &&
      Math.abs(bounds.height - reference.height) <= 0.05 * bounds.height &&
      Math.abs(bounds.y - reference.y) <= 0.05 * bounds.height
    ) {
      const gap = Math.max(
        reference.x - (bounds.x + bounds.width),
        bounds.x - (reference.x + reference.width),
        0,
      );
      if (gap <= 0.015 * bounds.width) touchesSibling = true;
      if (gap < 2 * bounds.width && bounds.width < 0.9 * reference.width)
        widerSibling = true;
    }
    if (sameItemDifferentColor && iou >= PREVIEW_MAX_SAME_ITEM_COLOR_CROP_IOU) {
      reasons.push(
        `Same item has another color crop nearby/overlapping (${roundRatio(
          iou,
        )} IoU).`,
      );
    }
  }

  if (touchesSibling && widerSibling) {
    reasons.push(
      "This color touches another item and has a narrower outline than the same product in another color. Check for a hidden edge.",
    );
  }
  return reasons;
}

function getColorSanityReviewReason({ target, colorProfile }) {
  const expectedColor = getExpectedPreviewColor(target);
  if (!expectedColor || !isPlainObject(colorProfile)) {
    return null;
  }

  if (expectedColor === "blue" && !(colorProfile.blueRatio >= 0.24))
    return "Blue target has too little blue foreground.";
  if (expectedColor === "black") {
    if (colorProfile.blueRatio > 0.16)
      return "Black target contains too much blue foreground.";
    if (Number(colorProfile.darkRatio) < PREVIEW_BLACK_MIN_DARK_RATIO) {
      return `Black target has too little dark foreground (${colorProfile.darkRatio}).`;
    }

    if (Number(colorProfile.redRatio) > PREVIEW_BLACK_MAX_RED_RATIO) {
      return `Black target crop contains too much red foreground (${colorProfile.redRatio}).`;
    }
  }

  if (
    expectedColor === "red" &&
    Number(colorProfile.redRatio) < PREVIEW_RED_MIN_RED_RATIO
  ) {
    return `Red target has too little red foreground (${colorProfile.redRatio}).`;
  }

  return null;
}

function calculateCropIou(firstCrop, secondCrop) {
  if (!isPlainObject(firstCrop) || !isPlainObject(secondCrop)) {
    return 0;
  }

  const first = normalizeCropBox(firstCrop);
  const second = normalizeCropBox(secondCrop);
  const left = Math.max(first.left, second.left);
  const top = Math.max(first.top, second.top);
  const right = Math.min(first.right, second.right);
  const bottom = Math.min(first.bottom, second.bottom);
  const intersectionWidth = Math.max(0, right - left);
  const intersectionHeight = Math.max(0, bottom - top);
  const intersectionArea = intersectionWidth * intersectionHeight;
  const unionArea =
    (first.right - first.left) * (first.bottom - first.top) +
    (second.right - second.left) * (second.bottom - second.top) -
    intersectionArea;

  return unionArea > 0 ? intersectionArea / unionArea : 0;
}

function normalizeCropBox(crop) {
  const left = clamp01(Number(crop.x));
  const top = clamp01(Number(crop.y));
  return {
    left,
    top,
    right: clamp01(left + clamp01(Number(crop.width))),
    bottom: clamp01(top + clamp01(Number(crop.height))),
  };
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function clamp01(value) {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(Math.max(value, 0), 1);
}

function roundRatio(value) {
  return Math.round(value * 1000) / 1000;
}
