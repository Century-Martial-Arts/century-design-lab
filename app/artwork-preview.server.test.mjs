import assert from "node:assert/strict";
import test from "node:test";
import { validatePreviewAutoApproval } from "./artwork-preview-validation.server.js";

const blackTarget = {
  targetKey: "11663SS::Rib Guard Custom::010::Black",
  itemId: "11663SS",
  itemDescription: "Rib Guard Custom",
  itemColor: "010",
  itemColorDescription: "Black",
};

const redTarget = {
  targetKey: "11663SS::Rib Guard Custom::900::Red",
  itemId: "11663SS",
  itemDescription: "Rib Guard Custom",
  itemColor: "900",
  itemColorDescription: "Red",
};

function uploadWithColorProfile(colorProfile) {
  return {
    segmentation: {
      autoApprove: true,
      status: "READY",
      colorProfile,
    },
  };
}

function detectionFor(
  target,
  crop = { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
) {
  return {
    targetKey: target.targetKey,
    pageNumber: 1,
    confidence: 0.92,
    crop,
    includesMultipleProducts: false,
  };
}

test("exact target key with matching black color profile auto-approves", () => {
  const detection = detectionFor(blackTarget);
  const result = validatePreviewAutoApproval({
    target: blackTarget,
    detection,
    upload: uploadWithColorProfile({
      darkRatio: 0.72,
      redRatio: 0.02,
    }),
    detections: [detection],
    targets: [blackTarget],
  });

  assert.equal(result.autoApprove, true);
  assert.deepEqual(result.reasons, []);
});

test("same item and different color overlapping crop routes to review", () => {
  const blackDetection = detectionFor(blackTarget, {
    x: 0.1,
    y: 0.1,
    width: 0.3,
    height: 0.3,
  });
  const redDetection = detectionFor(redTarget, {
    x: 0.14,
    y: 0.14,
    width: 0.3,
    height: 0.3,
  });
  const result = validatePreviewAutoApproval({
    target: blackTarget,
    detection: blackDetection,
    upload: uploadWithColorProfile({
      darkRatio: 0.7,
      redRatio: 0.04,
    }),
    detections: [blackDetection, redDetection],
    targets: [blackTarget, redTarget],
  });

  assert.equal(result.autoApprove, false);
  assert.match(result.reasons.join(" "), /Same item has another color crop/);
});

test("black target with red-dominant crop routes to review", () => {
  const detection = detectionFor(blackTarget);
  const result = validatePreviewAutoApproval({
    target: blackTarget,
    detection,
    upload: uploadWithColorProfile({
      darkRatio: 0.18,
      redRatio: 0.64,
    }),
    detections: [detection],
    targets: [blackTarget],
  });

  assert.equal(result.autoApprove, false);
  assert.match(result.reasons.join(" "), /too little dark|too much red/);
});

test("red target with red-dominant crop auto-approves", () => {
  const detection = detectionFor(redTarget);
  const result = validatePreviewAutoApproval({
    target: redTarget,
    detection,
    upload: uploadWithColorProfile({
      darkRatio: 0.08,
      redRatio: 0.66,
    }),
    detections: [detection],
    targets: [redTarget],
  });

  assert.equal(result.autoApprove, true);
  assert.deepEqual(result.reasons, []);
});

test("an obscured target requires staff review even at high detection confidence", () => {
  const detection = {
    ...detectionFor(redTarget),
    confidence: 0.99,
    isObscured: true,
  };
  const result = validatePreviewAutoApproval({
    target: redTarget,
    detection,
    upload: uploadWithColorProfile({ redRatio: 0.97 }),
    detections: [detection],
    targets: [redTarget],
  });
  assert.equal(result.autoApprove, false);
  assert.match(result.reasons.join(" "), /hidden or clipped/);
});

test("a crowded source crop can qualify for thumbnail verification after isolation", () => {
  const detection = {
    ...detectionFor(redTarget),
    includesMultipleProducts: true,
  };
  const result = validatePreviewAutoApproval({
    target: redTarget,
    detection,
    upload: uploadWithColorProfile({ redRatio: 0.95 }),
    detections: [detection],
    targets: [redTarget],
  });
  assert.equal(result.autoApprove, true);
});

test("the blue target rejects a black crop", () => {
  const target = {
    ...blackTarget,
    itemColor: "600",
    itemColorDescription: "Blue",
  };
  const detection = detectionFor(target);
  const result = validatePreviewAutoApproval({
    target,
    detection,
    upload: uploadWithColorProfile({ darkRatio: 0.9, blueRatio: 0 }),
    detections: [detection],
    targets: [target],
  });
  assert.match(result.reasons.join(" "), /too little blue/);
});

test("a narrower silhouette in a touching row of aligned colorways requires review", () => {
  const crop = { x: 0.54, y: 0.23, width: 0.089, height: 0.245 };
  const black = detectionFor(blackTarget, crop);
  const blueTarget = { ...redTarget, itemColor: "600", targetKey: "blue" };
  const blue = {
    ...detectionFor(blueTarget),
    anchorBounds: { ...crop, x: 0.62 },
  };
  const red = {
    ...detectionFor(redTarget),
    anchorBounds: { ...crop, x: 0.7, width: 0.102 },
  };
  const upload = uploadWithColorProfile({
    darkRatio: 0.9,
    redRatio: 0,
    blueRatio: 0,
  });
  upload.segmentation.bounds = crop;
  assert.match(
    validatePreviewAutoApproval({
      target: blackTarget,
      detection: black,
      upload,
      detections: [black, blue, red],
      targets: [blackTarget, blueTarget, redTarget],
    }).reasons.join(" "),
    /hidden edge/,
  );
});
