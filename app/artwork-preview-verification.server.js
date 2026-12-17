const checks = [
  "correctItem",
  "correctColor",
  "complete",
  "onlyOneProduct",
  "certain",
];
const verdictSchema = {
  type: "object",
  additionalProperties: false,
  required: ["verdicts"],
  properties: {
    verdicts: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["targetKey", ...checks, "reason"],
        properties: {
          targetKey: { type: "string" },
          reason: { type: "string" },
          ...Object.fromEntries(
            checks.map((key) => [key, { type: "boolean" }]),
          ),
        },
      },
    },
  },
};

export async function verifyPreviewBatch(batch, requestVisionJson, pages = []) {
  const content = [
    {
      type: "input_text",
      text: "First use the numbered source proof to check identity and occlusion. Compare adjacent color versions: if a thumb, tip, or other edge ends at its neighbor, the cutout is incomplete even if it looks clean in isolation. Then inspect each finished thumbnail independently against its preceding target label. Return exactly one verdict for that targetKey. Require one complete product of the requested type and color, with intact outlines, no clipping and no parts of neighboring products, labels or proof graphics. Check the silhouette against the requested equipment: a glove has a wrist and knuckles, headgear has a face opening, a boot has an ankle and foot. Printed logos on the product are allowed. If uncertain set certain=false. Give staff a short specific reason for any failed check.",
    },
  ];
  const pageNumbers = new Set(
    batch.map((candidate) => candidate.detection?.pageNumber),
  );
  for (const page of pages.filter((page) => pageNumbers.has(page.pageNumber))) {
    content.push(
      {
        type: "input_text",
        text: `Reference proof page ${page.pageNumber}. Yellow labels are location markers.`,
      },
      { type: "input_image", detail: "high", image_url: page.dataUrl },
    );
  }
  for (const { target, upload, detection } of batch) {
    content.push(
      {
        type: "input_text",
        text: JSON.stringify({
          ...target,
          page: detection?.pageNumber,
          anchorId: detection?.anchorId,
        }),
      },
      {
        type: "input_image",
        detail: "high",
        image_url: `data:image/png;base64,${upload.buffer.toString("base64")}`,
      },
    );
  }

  let rows;
  try {
    const result = await requestVisionJson(
      "artwork_cutout_verification",
      content,
      verdictSchema,
    );
    rows = Array.isArray(result?.verdicts) ? result.verdicts : [];
  } catch (error) {
    console.warn("Artwork cutout verification unavailable", error.message);
    rows = [];
  }

  const verdicts = new Map();
  for (const { target } of batch) {
    const matches = rows.filter((row) => row?.targetKey === target.targetKey);
    const row = matches[0];
    let status = "UNAVAILABLE";
    let reason =
      "A reliable cutout verdict was unavailable. Inspect this preview.";
    if (
      matches.length === 1 &&
      typeof row.reason === "string" &&
      checks.every((key) => typeof row[key] === "boolean")
    ) {
      const passed = checks.every((key) => row[key]);
      status = passed ? "PASSED" : "NEEDS_REVIEW";
      reason = passed
        ? ""
        : row.reason?.trim() || "The cutout did not pass visual verification.";
    }
    verdicts.set(target.targetKey, { status, reason });
  }
  return verdicts;
}
