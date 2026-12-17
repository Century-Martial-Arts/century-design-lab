/* eslint-env node, es2021 */
import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import sharp from "sharp";
import * as canvas from "@napi-rs/canvas";
import {
  buildRasterCutoutPreview,
  getProofAnchors,
} from "./artwork-preview-mask.server.js";
import { verifyPreviewBatch } from "./artwork-preview-verification.server.js";

async function rectangles({ gap, neighbor }) {
  const width = 80,
    height = 50;
  const raw = Buffer.alloc(width * height * 4, 255);
  function paint(x1, y1, x2, y2, rgb) {
    for (let y = y1; y < y2; y++)
      for (let x = x1; x < x2; x++) {
        raw.set(rgb, (y * width + x) * 4);
      }
  }
  paint(8, 8, 35, 42, [20, 25, 28]);
  paint(35 + gap, 8, 62 + gap, 42, neighbor);
  paint(16, 15, 21, 22, [255, 255, 255]);
  const pngBuffer = await sharp(raw, { raw: { width, height, channels: 4 } })
    .png()
    .toBuffer();
  return buildRasterCutoutPreview({
    sharp,
    pngBuffer,
    imageWidth: width,
    imageHeight: height,
    extractArea: { left: 0, top: 0, width, height },
    focusPoint: { x: 14 / width, y: 25 / height },
    exclusionPoints: [{ x: 48 / width, y: 25 / height }],
    target: { itemColor: "010" },
  });
}

for (const gap of [0, 2]) {
  test(`isolate products separated by ${gap} pixels and preserve white printing`, async () => {
    const output = await rectangles({ gap, neighbor: [201, 26, 24] });
    assert.equal(output.segmentation.colorProfile.redRatio, 0);
    assert.equal(output.segmentation.selectedPixels, 27 * 34);
    const { data, info } = await sharp(output.buffer)
      .raw()
      .toBuffer({ resolveWithObject: true });
    const pixel = (x, y) =>
      Array.from(
        data.subarray((y * info.width + x) * 4, (y * info.width + x + 1) * 4),
      );
    assert.deepEqual(pixel(0, 0), [0, 0, 0, 0]);
    assert.deepEqual(pixel(18, 17), [255, 255, 255, 255]);
    assert.deepEqual(pixel(12, 17), [20, 25, 28, 255]);
  });
}

test("touching products of identical ink have no reliable dividing edge", async () => {
  await assert.rejects(
    rectangles({ gap: 0, neighbor: [20, 25, 28] }),
    /no distinct visible boundary/,
  );
});

const batch = ["black", "blue", "red"].map((targetKey) => ({
  target: { targetKey },
  detection: { confidence: 0.99 },
  upload: { buffer: Buffer.from(targetKey) },
}));
function verdict(targetKey, changes = {}) {
  return {
    targetKey,
    correctItem: true,
    correctColor: true,
    complete: true,
    onlyOneProduct: true,
    certain: true,
    reason: "",
    ...changes,
  };
}

test("verification binds exact thumbnails and fails closed for each missing or rejected verdict", async () => {
  const results = await verifyPreviewBatch(batch, async (_name, content) => {
    assert.deepEqual(
      content.filter((c) => c.type === "input_image").map((c) => c.image_url),
      batch.map(
        (c) => "data:image/png;base64," + c.upload.buffer.toString("base64"),
      ),
    );
    return {
      verdicts: [
        verdict("red"),
        verdict("black", {
          onlyOneProduct: false,
          reason: "Includes another glove.",
        }),
      ],
    };
  });
  assert.equal(results.get("red").status, "PASSED");
  assert.equal(results.get("blue").status, "UNAVAILABLE");
  assert.equal(results.get("black").reason, "Includes another glove.");
  assert.equal(results.get("black").status, "NEEDS_REVIEW");
});

test("ambiguous, malformed and unavailable verdicts require review", async () => {
  const duplicate = await verifyPreviewBatch(batch, async () => ({
    verdicts: [
      verdict("red"),
      verdict("red"),
      { targetKey: "blue" },
      verdict("black", { certain: false }),
    ],
  }));
  assert.equal(duplicate.get("black").status, "NEEDS_REVIEW");
  assert.equal(duplicate.get("red").status, "UNAVAILABLE");
  assert.equal(duplicate.get("blue").status, "UNAVAILABLE");
  const unavailable = await verifyPreviewBatch(batch, async () => {
    throw new Error("Fixture outage");
  });
  assert.ok([...unavailable.values()].every((r) => r.status === "UNAVAILABLE"));
});

test("separate all three visible glove silhouettes in the synthetic glove proof", async () => {
  for (const key of ["DOMMatrix", "ImageData", "Path2D"])
    globalThis[key] ||= canvas[key];
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const bytes = await readFile(
    new URL(
      "../customs-assets/20001 Gloves.pdf",
      import.meta.url,
    ),
  );
  const pdf = await getDocument({ data: new Uint8Array(bytes) }).promise;
  try {
    const page = await pdf.getPage(1),
      viewport = page.getViewport({ scale: 1.35 });
    const image = canvas.createCanvas(viewport.width, viewport.height),
      ctx = image.getContext("2d");
    await page.render({ canvasContext: ctx, viewport }).promise;
    const { width, height } = image;
    const pngBuffer = image.toBuffer("image/png");
    const anchors = getProofAnchors(
      ctx.getImageData(0, 0, width, height).data,
      width,
      height,
      4,
    );
    const gloves = [
      ["010", 1030],
      ["600", 1162],
      ["900", 1306],
    ].map(([itemColor, x]) => {
      const anchor = anchors.find(
        (a) =>
          Math.abs(a.point.x * width - x) < 10 &&
          Math.abs(a.point.y * height - 417) < 10,
      );
      assert.ok(anchor, `missing ${itemColor} glove anchor`);
      return { itemColor, anchor };
    });
    for (const { itemColor, anchor } of gloves) {
      const output = await buildRasterCutoutPreview({
        sharp,
        pngBuffer,
        imageWidth: width,
        imageHeight: height,
        extractArea: { left: 900, top: 180, width: 620, height: 440 },
        focusPoint: anchor.point,
        exclusionPoints: gloves
          .filter((g) => g.itemColor !== itemColor)
          .map((g) => g.anchor.point),
        target: { itemColor },
      });
      const { colorProfile, bounds } = output.segmentation;
      assert.ok(
        colorProfile[
          { "010": "darkRatio", 600: "blueRatio", 900: "redRatio" }[itemColor]
        ] > 0.9,
      );
      assert.ok(
        Math.abs(bounds.height * height - 285) < 4 &&
          Math.abs(bounds.width - anchor.crop.width) < 0.004,
      );
      assert.ok(
        output.segmentation.selectedPixels > 29500 &&
          output.segmentation.selectedPixels < 31500,
      );
    }
  } finally {
    await pdf.destroy();
  }
});
