/* eslint-disable no-undef */
import { validatePreviewAutoApproval } from "./artwork-preview-validation.server";
import {
  buildRasterCutoutPreview,
  getProofAnchors,
} from "./artwork-preview-mask.server";
import { verifyPreviewBatch } from "./artwork-preview-verification.server";
import db from "./db.server";

export const PREVIEW_JOB_STATUS = {
  pending: "PENDING",
  running: "RUNNING",
  completed: "COMPLETED",
  needsReview: "NEEDS_REVIEW",
  failed: "FAILED",
};

export const PREVIEW_CANDIDATE_STATUS = {
  pending: "PENDING",
  autoApproved: "AUTO_APPROVED",
  approved: "APPROVED",
  skipped: "SKIPPED",
  missing: "MISSING",
};

const PREVIEW_VERSION = 3;
const VERIFICATION_BATCH_SIZE = 6;
const CONFIDENCE_THRESHOLD = 0.78;
const MAX_REVIEW_CANDIDATES_PER_TARGET = 3;
const DEFAULT_OPENAI_MODEL = "gpt-4.1-mini";
const PDF_RENDER_SCALE = 1.35;
const MAX_PREVIEW_WIDTH = 900;
const SHOPIFY_IMAGE_MIME_TYPE = "image/png";
const FALLBACK_CROP_RENDER_MODE = "FALLBACK_CROP";
const SOURCE_CROP_PADDING = 0.08;
const SET_PREVIEW_JSON_METAFIELD_MUTATION = `#graphql
  mutation SetArtworkPreviewJson($metafields: [MetafieldsSetInput!]!) {
    metafieldsSet(metafields: $metafields) {
      metafields {
        id
      }
      userErrors {
        field
        message
        code
      }
    }
  }
`;

const GET_PRODUCT_IMPORT_JSON_QUERY = `#graphql
  query GetArtworkImportJson($id: ID!) {
    product(id: $id) {
      importJson: metafield(namespace: "$app", key: "import_json") {
        jsonValue
        value
      }
      previewJson: metafield(namespace: "$app", key: "preview_json") {
        jsonValue
        value
      }
    }
  }
`;

const STAGED_UPLOADS_CREATE_MUTATION = `#graphql
  mutation CreateArtworkPreviewUploadTarget($input: [StagedUploadInput!]!) {
    stagedUploadsCreate(input: $input) {
      stagedTargets {
        url
        resourceUrl
        parameters {
          name
          value
        }
      }
      userErrors {
        field
        message
      }
    }
  }
`;

const FILE_CREATE_MUTATION = `#graphql
  mutation CreateArtworkPreviewFile($files: [FileCreateInput!]!) {
    fileCreate(files: $files) {
      files {
        id
        alt
        fileStatus
        ... on MediaImage {
          image {
            url
          }
        }
      }
      userErrors {
        field
        message
        code
      }
    }
  }
`;

const GET_FILE_IMAGE_QUERY = `#graphql
  query GetArtworkPreviewFile($id: ID!) {
    node(id: $id) {
      ... on MediaImage {
        id
        fileStatus
        image {
          url
        }
      }
    }
  }
`;

export async function enqueueArtworkPreviewJob({
  shop,
  productId,
  artworkFileUrl,
  artworkFileName,
  importJson,
}) {
  const payloadWithPreviewState = markImportJsonPreviewGeneration(
    importJson,
    PREVIEW_JOB_STATUS.pending,
  );

  return db.artworkPreviewJob.create({
    data: {
      shop,
      productId,
      artworkFileUrl: String(artworkFileUrl || ""),
      artworkFileName: artworkFileName || importJson?.artworkFileName || null,
      payloadJson: JSON.stringify(payloadWithPreviewState),
      status: PREVIEW_JOB_STATUS.pending,
    },
  });
}

export async function enqueueArtworkPreviewJobForProduct({
  admin,
  shop,
  productId,
}) {
  const importJson = await loadProductCanonicalImportJson(admin, productId);
  const artworkFileUrl = String(importJson.artworkFileURL || "");

  if (!artworkFileUrl) {
    throw new Error("Product import_json is missing artworkFileURL.");
  }

  const preparedImportJson = markImportJsonPreviewGeneration(
    importJson,
    PREVIEW_JOB_STATUS.pending,
  );

  return enqueueArtworkPreviewJob({
    shop,
    productId,
    artworkFileUrl,
    artworkFileName: importJson.artworkFileName,
    importJson: preparedImportJson,
  });
}

export function prepareImportJsonForPreview(importJson) {
  return importJson;
}

export async function processArtworkPreviewJobs({
  shop,
  admin,
  limit = 1,
  jobId,
}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 1, 1), 5);
  const where = jobId
    ? { id: jobId, shop }
    : { shop, status: PREVIEW_JOB_STATUS.pending };

  const jobs = await db.artworkPreviewJob.findMany({
    where,
    orderBy: { createdAt: "asc" },
    take: safeLimit,
  });

  const results = [];

  for (const job of jobs) {
    try {
      const result = await processArtworkPreviewJob({ job, admin });
      results.push(result);
    } catch (error) {
      console.error("Artwork preview job failed", {
        jobId: job.id,
        productId: job.productId,
        error,
      });
      await markJobFailed(
        job.id,
        error.message || "Unexpected preview failure",
      );
      results.push({
        jobId: job.id,
        status: PREVIEW_JOB_STATUS.failed,
        error: error.message || "Unexpected preview failure",
      });
    }
  }

  return {
    processedCount: results.length,
    results,
  };
}

export async function getPreviewJobsForAdmin(shop) {
  return db.artworkPreviewJob.findMany({
    where: { shop },
    include: {
      candidates: {
        orderBy: [{ targetKey: "asc" }, { confidence: "desc" }],
      },
    },
    orderBy: { updatedAt: "desc" },
    take: 50,
  });
}

export async function approvePreviewCandidate({ admin, candidateId }) {
  const candidate = await db.artworkPreviewCandidate.findUnique({
    where: { id: candidateId },
    include: { job: true },
  });

  if (!candidate) {
    throw new Error("Preview candidate was not found.");
  }

  if (!candidate.imageUrl) {
    throw new Error("Preview candidate does not have an image URL.");
  }

  const importJson = await loadProductImportJson(
    admin,
    candidate.job.productId,
  );
  const candidatePayload = parseJson(candidate.candidateJson);
  const detection = isPlainObject(candidatePayload?.detection)
    ? candidatePayload.detection
    : candidatePayload;
  const segmentation = isPlainObject(candidatePayload?.segmentation)
    ? candidatePayload.segmentation
    : null;
  const nextImportJson = applyPreviewToImportJson(
    importJson,
    candidate.targetKey,
    {
      status: "READY",
      imageUrl: candidate.imageUrl,
      fileId: candidate.fileId,
      confidence: candidate.confidence,
      sourcePage: candidate.sourcePage,
      crop: parseJson(candidate.cropJson),
      focusPoint: detection?.focusPoint,
      renderMode: segmentation?.renderMode,
      version: candidatePayload?.version || 2,
      segmentationStatus: segmentation?.status,
    },
  );

  await updateProductPreviewJsonMetafield(
    admin,
    candidate.job.productId,
    markImportJsonPreviewGeneration(
      nextImportJson,
      PREVIEW_JOB_STATUS.needsReview,
    ),
  );

  await db.artworkPreviewCandidate.updateMany({
    where: {
      jobId: candidate.jobId,
      targetKey: candidate.targetKey,
    },
    data: { status: PREVIEW_CANDIDATE_STATUS.skipped },
  });

  await db.artworkPreviewCandidate.update({
    where: { id: candidate.id },
    data: { status: PREVIEW_CANDIDATE_STATUS.approved },
  });

  await syncJobStatus(candidate.jobId);
}

export async function skipPreviewCandidate({ admin, candidateId }) {
  const candidate = await db.artworkPreviewCandidate.findUnique({
    where: { id: candidateId },
    include: { job: true },
  });

  if (!candidate) {
    throw new Error("Preview candidate was not found.");
  }

  const importJson = await loadProductImportJson(
    admin,
    candidate.job.productId,
  );
  const nextImportJson = applyPreviewToImportJson(
    importJson,
    candidate.targetKey,
    {
      status: "SKIPPED",
    },
  );

  await updateProductPreviewJsonMetafield(
    admin,
    candidate.job.productId,
    markImportJsonPreviewGeneration(
      nextImportJson,
      PREVIEW_JOB_STATUS.needsReview,
    ),
  );

  await db.artworkPreviewCandidate.updateMany({
    where: {
      jobId: candidate.jobId,
      targetKey: candidate.targetKey,
    },
    data: { status: PREVIEW_CANDIDATE_STATUS.skipped },
  });

  await syncJobStatus(candidate.jobId);
}

export async function rerunPreviewJob(jobId) {
  await db.artworkPreviewCandidate.deleteMany({ where: { jobId } });
  return db.artworkPreviewJob.update({
    where: { id: jobId },
    data: {
      status: PREVIEW_JOB_STATUS.pending,
      error: null,
      processedAt: null,
    },
  });
}

export async function markPreviewJobFailed(jobId) {
  return markJobFailed(jobId, "Manually marked failed.");
}

async function processArtworkPreviewJob({ job, admin }) {
  await db.artworkPreviewJob.update({
    where: { id: job.id },
    data: {
      status: PREVIEW_JOB_STATUS.running,
      error: null,
    },
  });

  const rawImportJson = parseJson(job.payloadJson);
  if (!isPlainObject(rawImportJson)) {
    throw new Error("Artwork preview job payload is malformed.");
  }
  const importJson = stripPreviewDataFromImportJson(rawImportJson);

  const targets = getPreviewTargets(importJson);
  if (!targets.length) {
    throw new Error("No item/color preview targets were found in import JSON.");
  }

  if (!isPublicHttpUrl(job.artworkFileUrl)) {
    throw new Error("artworkFileURL must be a public http(s) URL.");
  }

  const pdfBuffer = await fetchPdfBuffer(job.artworkFileUrl);
  const pages = await renderPdfPages(pdfBuffer);
  const detections = await detectPreviewCropsWithOpenAI({
    pages,
    targets,
    artworkFileName: job.artworkFileName || importJson.artworkFileName,
  });

  await db.artworkPreviewCandidate.deleteMany({ where: { jobId: job.id } });

  let nextImportJson = markImportJsonPreviewGeneration(
    importJson,
    PREVIEW_JOB_STATUS.running,
  );
  let needsReview = false;
  let readyCount = 0;

  const pendingVerification = [];
  async function finishCandidate({ target, detection, upload, reasons }) {
    const approved =
      !reasons.length && upload.verification?.status === "PASSED";
    if (approved) readyCount++;
    else needsReview = true;
    nextImportJson = applyPreviewToImportJson(
      nextImportJson,
      target.targetKey,
      {
        status: approved ? "READY" : "NEEDS_REVIEW",
        imageUrl: upload.imageUrl,
        fileId: upload.fileId,
        confidence: roundConfidence(detection.confidence),
        sourcePage: detection.pageNumber,
        crop: detection.crop,
        focusPoint: detection.focusPoint,
        renderMode: upload.segmentation.renderMode,
        version: PREVIEW_VERSION,
        segmentationStatus: upload.segmentation.status,
        reviewReasons: reasons,
      },
    );
    await createPreviewCandidate({
      jobId: job.id,
      target,
      detection,
      upload,
      status: approved
        ? PREVIEW_CANDIDATE_STATUS.autoApproved
        : PREVIEW_CANDIDATE_STATUS.pending,
      reviewReasons: reasons,
    });
  }
  async function flushVerification() {
    const batch = pendingVerification.splice(0);
    if (!batch.length) return;
    const verdicts = await verifyPreviewBatch(batch, requestVisionJson, pages);
    for (const candidate of batch) {
      const verdict = verdicts.get(candidate.target.targetKey);
      candidate.upload.verification = verdict;
      await finishCandidate({
        ...candidate,
        reasons: verdict.status === "PASSED" ? [] : [verdict.reason],
      });
    }
  }
  for (const target of targets) {
    const matches = detections
      .filter((detection) => detection.targetKey === target.targetKey)
      .sort((first, second) => second.confidence - first.confidence);
    const highConfidenceMatches = matches.filter(
      (match) => match.confidence >= CONFIDENCE_THRESHOLD,
    );

    if (highConfidenceMatches.length === 1) {
      const detection = highConfidenceMatches[0];
      const uploadedPreview = await uploadDetectionPreview({
        admin,
        page: pages[detection.pageNumber - 1],
        detection,
        target,
        artworkFileName: job.artworkFileName,
      });
      const autoApproval = validatePreviewAutoApproval({
        target,
        detection,
        upload: uploadedPreview,
        detections,
        targets,
      });

      const candidate = { target, detection, upload: uploadedPreview };
      if (autoApproval.autoApprove) {
        pendingVerification.push(candidate);
        if (pendingVerification.length === VERIFICATION_BATCH_SIZE)
          await flushVerification();
      } else {
        await finishCandidate({ ...candidate, reasons: autoApproval.reasons });
      }
      continue;
    }

    needsReview = true;
    nextImportJson = applyPreviewToImportJson(
      nextImportJson,
      target.targetKey,
      {
        status: matches.length ? "NEEDS_REVIEW" : "MISSING",
      },
    );

    if (!matches.length) {
      await createPreviewCandidate({
        jobId: job.id,
        target,
        status: PREVIEW_CANDIDATE_STATUS.missing,
        reviewReasons: ["No matching detection was returned for this target."],
      });
      continue;
    }

    for (const detection of matches.slice(
      0,
      MAX_REVIEW_CANDIDATES_PER_TARGET,
    )) {
      const page = pages[detection.pageNumber - 1];
      let upload = null;
      if (page) {
        upload = await uploadDetectionPreview({
          admin,
          page,
          detection,
          target,
          artworkFileName: job.artworkFileName,
        });
      }

      await createPreviewCandidate({
        jobId: job.id,
        target,
        detection,
        upload,
        status: PREVIEW_CANDIDATE_STATUS.pending,
        reviewReasons: [
          "Multiple or low-confidence detections require review.",
        ],
      });
    }
  }

  await flushVerification();
  const finalStatus = needsReview
    ? PREVIEW_JOB_STATUS.needsReview
    : PREVIEW_JOB_STATUS.completed;
  nextImportJson = markImportJsonPreviewGeneration(nextImportJson, finalStatus);

  await updateProductPreviewJsonMetafield(admin, job.productId, nextImportJson);
  await db.artworkPreviewJob.update({
    where: { id: job.id },
    data: {
      status: finalStatus,
      payloadJson: JSON.stringify(nextImportJson),
      processedAt: new Date(),
      error: null,
    },
  });

  return {
    jobId: job.id,
    status: finalStatus,
    targetCount: targets.length,
    readyCount,
    needsReviewCount: targets.length - readyCount,
  };
}

async function fetchPdfBuffer(url) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Could not fetch artwork PDF: ${response.status}`);
  }

  const contentType = response.headers.get("content-type") || "";
  if (contentType && !contentType.toLowerCase().includes("pdf")) {
    console.warn("Artwork file response was not served as application/pdf", {
      url,
      contentType,
    });
  }

  const arrayBuffer = await response.arrayBuffer();
  if (!arrayBuffer.byteLength) {
    throw new Error("Fetched artwork PDF was empty.");
  }

  return Buffer.from(arrayBuffer);
}

async function renderPdfPages(pdfBuffer) {
  const canvasModule = await import("@napi-rs/canvas");
  globalThis.DOMMatrix ||= canvasModule.DOMMatrix;
  globalThis.ImageData ||= canvasModule.ImageData;
  globalThis.Path2D ||= canvasModule.Path2D;

  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const pdf = await pdfjs.getDocument({
    data: new Uint8Array(pdfBuffer),
    disableWorker: true,
    useSystemFonts: true,
  }).promise;

  const pages = [];

  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
    const page = await pdf.getPage(pageNumber);
    const viewport = page.getViewport({ scale: PDF_RENDER_SCALE });
    const canvas = canvasModule.createCanvas(viewport.width, viewport.height);
    const canvasContext = canvas.getContext("2d");

    await page.render({ canvasContext, viewport }).promise;

    const pngBuffer = canvas.toBuffer(SHOPIFY_IMAGE_MIME_TYPE);
    const { width, height } = canvas;
    const pixels = canvasContext.getImageData(0, 0, width, height);
    const anchors = getProofAnchors(pixels.data, width, height, 4);
    // Labels are only on the detector's copy. Cutouts use the clean proof.
    canvasContext.font = "bold 16px sans-serif";
    canvasContext.textAlign = "center";
    canvasContext.textBaseline = "middle";
    anchors.forEach(({ point }, index) => {
      const x = point.x * width,
        y = point.y * height;
      canvasContext.fillStyle = "#ffea59";
      canvasContext.strokeStyle = "#111111";
      canvasContext.beginPath();
      canvasContext.arc(x, y, 12, 0, 2 * Math.PI);
      canvasContext.fill();
      canvasContext.stroke();
      canvasContext.fillStyle = "#111111";
      canvasContext.fillText(String(index + 1), x, y);
    });
    pages.push({
      pageNumber,
      width,
      height,
      pngBuffer,
      anchors,
      dataUrl: `data:${SHOPIFY_IMAGE_MIME_TYPE};base64,${canvas.toBuffer(SHOPIFY_IMAGE_MIME_TYPE).toString("base64")}`,
    });
  }

  if (!pages.length) {
    throw new Error("Artwork PDF did not contain any pages.");
  }

  return pages;
}

const normalizedPointSchema = {
  type: "object",
  additionalProperties: false,
  required: ["x", "y"],
  properties: {
    x: { type: "number", minimum: 0, maximum: 1 },
    y: { type: "number", minimum: 0, maximum: 1 },
  },
};

async function detectPreviewCropsWithOpenAI({
  pages,
  targets,
  artworkFileName,
}) {
  const parsed = await requestVisionJson(
    "artwork_preview_detections",
    [
      {
        type: "input_text",
        text: buildOpenAIPreviewPrompt({ targets, artworkFileName }),
      },
      ...pages.map((page) => ({
        type: "input_image",
        image_url: page.dataUrl,
        detail: "high",
      })),
    ],
    {
      type: "object",
      additionalProperties: false,
      required: ["detections"],
      properties: {
        detections: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: [
              "targetKey",
              "pageNumber",
              "anchorId",
              "neighborAnchorIds",
              "confidence",
              "crop",
              "focusPoint",
              "includesMultipleProducts",
              "exclusionPoints",
              "isObscured",
              "notes",
            ],
            properties: {
              targetKey: { type: "string" },
              pageNumber: { type: "integer", minimum: 1 },
              anchorId: { type: "integer", minimum: 0 },
              neighborAnchorIds: {
                type: "array",
                items: { type: "integer", minimum: 1 },
              },
              confidence: { type: "number", minimum: 0, maximum: 1 },
              crop: {
                type: "object",
                additionalProperties: false,
                required: ["x", "y", "width", "height"],
                properties: {
                  x: { type: "number", minimum: 0, maximum: 1 },
                  y: { type: "number", minimum: 0, maximum: 1 },
                  width: { type: "number", minimum: 0, maximum: 1 },
                  height: { type: "number", minimum: 0, maximum: 1 },
                },
              },
              focusPoint: normalizedPointSchema,
              exclusionPoints: { type: "array", items: normalizedPointSchema },
              isObscured: { type: "boolean" },
              includesMultipleProducts: { type: "boolean" },
              notes: { type: "string" },
            },
          },
        },
      },
    },
  );
  if (!Array.isArray(parsed?.detections))
    throw new Error("OpenAI preview detection response was malformed.");
  const targetKeys = new Set(targets.map((target) => target.targetKey));
  const detections = parsed.detections
    .map((value) =>
      normalizeDetection(value, pages[value?.pageNumber - 1]?.anchors || []),
    )
    .filter(
      (detection) =>
        detection &&
        targetKeys.has(detection.targetKey) &&
        detection.pageNumber >= 1 &&
        detection.pageNumber <= pages.length,
    );
  // A localized sibling color is an independent negative seed, even when the
  // detector overlooks it in its list of neighbors.
  for (const detection of detections) {
    const target = targets.find(
      (target) => target.targetKey === detection.targetKey,
    );
    for (const other of detections) {
      if (
        !other.anchorId ||
        other.pageNumber !== detection.pageNumber ||
        other.targetKey === detection.targetKey
      )
        continue;
      const sibling = targets.find((t) => t.targetKey === other.targetKey);
      if (
        sibling.itemId === target.itemId &&
        sibling.itemDescription === target.itemDescription &&
        sibling.itemColor !== target.itemColor
      ) {
        detection.exclusionPoints.push(other.focusPoint);
      }
    }
  }
  return detections;
}

async function requestVisionJson(name, content, schema) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error("Server is missing OPENAI_API_KEY.");
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: process.env.ARTWORK_PREVIEW_OPENAI_MODEL || DEFAULT_OPENAI_MODEL,
      input: [{ role: "user", content }],
      text: { format: { type: "json_schema", name, strict: true, schema } },
    }),
  });
  const json = await response.json();
  if (!response.ok)
    throw new Error(
      `OpenAI ${name} failed: ${json?.error?.code || response.status} ${json?.error?.message || ""}`,
    );
  return parseJson(extractResponseText(json));
}

function buildOpenAIPreviewPrompt({ targets, artworkFileName }) {
  return [
    "You are identifying product preview crops in a martial arts proof PDF.",
    "Each attached image is one proof page, in order. The first image is page 1.",
    "The yellow numbered dots mark known locations. Read the number ON the correct physical product and return anchorId; return 0 when it has no dot. List dot IDs on distinct neighboring objects as neighborAnchorIds. Use numbered neighbors when available. Use exclusionPoints instead when no neighboring dot is available. Never use a dot on another view or on another part of the SAME product as a neighbor.",
    "Identify by shape as well as color: sparring gloves have knuckles and a wrist cuff, headgear has a face opening, boots cover the ankle and foot. Verify the silhouette before choosing an ID.",
    "Return only detections for visible products. Do not guess if the product is not visible.",
    "If several views exist, choose the most complete unobstructed view showing the customization. Keep crop tight to one product silhouette. Set isObscured if any product part is hidden or clipped.",
    "Mark one exclusionPoint well inside each neighboring product in or touching the crop. Use an empty array when there are none. Avoid background, white gaps, lettering and outlines for all points.",
    "Return focusPoint as a point inside the selected product, preferably near the visual center of the selected product.",
    "Set includesMultipleProducts to true when the crop necessarily includes parts of neighboring products or a grouped multi-product view.",
    "Coordinates must be normalized to the page image: x, y, width, height from 0 to 1.",
    `Artwork file: ${artworkFileName || "unknown"}`,
    `Targets: ${JSON.stringify(
      targets.map((target) => ({
        targetKey: target.targetKey,
        itemId: target.itemId,
        itemDescription: target.itemDescription,
        itemColor: target.itemColor,
        itemColorDescription: target.itemColorDescription,
      })),
    )}`,
  ].join("\n\n");
}

function extractResponseText(responseJson) {
  if (typeof responseJson?.output_text === "string") {
    return responseJson.output_text;
  }

  for (const output of responseJson?.output || []) {
    for (const content of output.content || []) {
      if (typeof content.text === "string") {
        return content.text;
      }
      if (content.parsed) {
        return JSON.stringify(content.parsed);
      }
    }
  }

  return "";
}

function normalizeDetection(value, anchors) {
  if (!isPlainObject(value) || !isPlainObject(value.crop)) {
    return null;
  }

  const crop = {
    x: clamp01(Number(value.crop.x)),
    y: clamp01(Number(value.crop.y)),
    width: clamp01(Number(value.crop.width)),
    height: clamp01(Number(value.crop.height)),
  };
  const anchor = anchors[value.anchorId - 1];
  const focusPoint = isPlainObject(value.focusPoint)
    ? {
        x: clamp01(Number(value.focusPoint.x)),
        y: clamp01(Number(value.focusPoint.y)),
      }
    : {
        x: clamp01(crop.x + crop.width / 2),
        y: clamp01(crop.y + crop.height / 2),
      };

  const validPoint = (point) =>
    point &&
    [point.x, point.y].every((n) => Number.isFinite(n) && n >= 0 && n <= 1);
  if (
    !validPoint(value.focusPoint) ||
    (value.anchorId !== 0 && !anchor) ||
    !Array.isArray(value.neighborAnchorIds) ||
    value.neighborAnchorIds.some((id) => !anchors[id - 1]) ||
    !Array.isArray(value.exclusionPoints) ||
    !value.exclusionPoints.every(validPoint) ||
    typeof value.isObscured !== "boolean" ||
    crop.width <= 0 ||
    crop.height <= 0
  ) {
    return null;
  }

  return {
    targetKey: String(value.targetKey || ""),
    pageNumber: Number.parseInt(value.pageNumber, 10),
    confidence: clamp01(Number(value.confidence)),
    crop: anchor
      ? {
          x: Math.min(crop.x, anchor.crop.x),
          y: Math.min(crop.y, anchor.crop.y),
          width:
            Math.max(crop.x + crop.width, anchor.crop.x + anchor.crop.width) -
            Math.min(crop.x, anchor.crop.x),
          height:
            Math.max(crop.y + crop.height, anchor.crop.y + anchor.crop.height) -
            Math.min(crop.y, anchor.crop.y),
        }
      : crop,
    anchorBounds: anchor?.crop,
    focusPoint: anchor?.point || focusPoint,
    anchorId: value.anchorId,
    exclusionPoints: value.neighborAnchorIds?.length
      ? value.neighborAnchorIds.map((id) => anchors[id - 1].point)
      : value.exclusionPoints,
    isObscured: value.isObscured,
    includesMultipleProducts: Boolean(value.includesMultipleProducts),
    notes: typeof value.notes === "string" ? value.notes : "",
  };
}

async function uploadDetectionPreview({
  admin,
  page,
  detection,
  target,
  artworkFileName,
}) {
  if (!page) {
    throw new Error("Detection referenced a PDF page that was not rendered.");
  }

  const previewImage = await cropPagePreview(page, detection, target);
  const filename = buildPreviewFilename({ artworkFileName, target });
  const alt = `${target.itemDescription || "Artwork item"} ${
    target.itemColorDescription || ""
  } preview`.trim();

  const upload = await uploadBufferToShopifyFiles(admin, {
    buffer: previewImage.buffer,
    filename,
    alt,
  });

  return {
    ...upload,
    buffer: previewImage.buffer,
    segmentation: previewImage.segmentation,
  };
}

async function cropPagePreview(page, detection, target) {
  const sharp = (await import("sharp")).default;
  const metadata = await sharp(page.pngBuffer).metadata();
  const imageWidth = Number(metadata.width);
  const imageHeight = Number(metadata.height);

  if (
    !Number.isInteger(imageWidth) ||
    imageWidth < 1 ||
    !Number.isInteger(imageHeight) ||
    imageHeight < 1
  ) {
    throw new Error(
      `Rendered PDF page ${page.pageNumber} has invalid image metadata.`,
    );
  }

  const crop = detection.crop;
  const padding = SOURCE_CROP_PADDING;
  const leftRatio = clamp01(crop.x - padding);
  const topRatio = clamp01(crop.y - padding);
  const rightRatio = clamp01(crop.x + crop.width + padding);
  const bottomRatio = clamp01(crop.y + crop.height + padding);

  const left = clampInteger(
    Math.floor(leftRatio * imageWidth),
    0,
    imageWidth - 1,
  );
  const top = clampInteger(
    Math.floor(topRatio * imageHeight),
    0,
    imageHeight - 1,
  );
  const right = clampInteger(
    Math.ceil(rightRatio * imageWidth),
    left + 1,
    imageWidth,
  );
  const bottom = clampInteger(
    Math.ceil(bottomRatio * imageHeight),
    top + 1,
    imageHeight,
  );
  const extractArea = {
    left,
    top,
    width: right - left,
    height: bottom - top,
  };

  if (extractArea.width < 1 || extractArea.height < 1) {
    console.warn("Invalid preview crop, using full page fallback", {
      pageNumber: page.pageNumber,
      crop,
      imageWidth,
      imageHeight,
    });
    return {
      buffer: await buildPreviewImage(sharp, page.pngBuffer),
      segmentation: {
        status: "FALLBACK_INVALID_CROP",
        renderMode: FALLBACK_CROP_RENDER_MODE,
        autoApprove: false,
      },
    };
  }

  try {
    return await buildRasterCutoutPreview({
      sharp,
      pngBuffer: page.pngBuffer,
      extractArea,
      focusPoint: detection.focusPoint,
      exclusionPoints: detection.exclusionPoints,
      target,
      maxPreviewWidth: MAX_PREVIEW_WIDTH,
      imageWidth,
      imageHeight,
    });
  } catch (error) {
    console.warn("Preview cutout failed, using crop fallback", {
      pageNumber: page.pageNumber,
      crop,
      extractArea,
      imageWidth,
      imageHeight,
      error: error.message,
    });

    return {
      buffer: await buildFallbackPreviewImage(
        sharp,
        page.pngBuffer,
        extractArea,
      ),
      segmentation: {
        status: "FALLBACK_SEGMENTATION_FAILED",
        renderMode: FALLBACK_CROP_RENDER_MODE,
        autoApprove: false,
        error: error.message,
      },
    };
  }
}

function buildPreviewImage(sharp, pngBuffer, extractArea) {
  const image = sharp(pngBuffer);
  const preview = extractArea ? image.extract(extractArea) : image;

  return preview
    .trim({ background: "#ffffff", threshold: 12 })
    .resize({
      width: MAX_PREVIEW_WIDTH,
      height: MAX_PREVIEW_WIDTH,
      fit: "inside",
      withoutEnlargement: true,
    })
    .png({ compressionLevel: 9 })
    .toBuffer();
}

async function buildFallbackPreviewImage(sharp, pngBuffer, extractArea) {
  try {
    return await buildPreviewImage(sharp, pngBuffer, extractArea);
  } catch (error) {
    if (!String(error?.message || error).includes("extract_area")) {
      throw error;
    }

    return buildPreviewImage(sharp, pngBuffer);
  }
}

async function uploadBufferToShopifyFiles(admin, { buffer, filename, alt }) {
  const stagedResponse = await admin.graphql(STAGED_UPLOADS_CREATE_MUTATION, {
    variables: {
      input: [
        {
          resource: "IMAGE",
          filename,
          mimeType: SHOPIFY_IMAGE_MIME_TYPE,
          httpMethod: "POST",
        },
      ],
    },
  });
  const stagedJson = await stagedResponse.json();
  throwIfGraphQLErrors(stagedJson, "Shopify staged upload target failed");

  const stagedUpload = stagedJson.data?.stagedUploadsCreate;
  const stagedErrors = stagedUpload?.userErrors || [];
  if (stagedErrors.length) {
    throw new Error(
      `Shopify rejected staged upload: ${JSON.stringify(stagedErrors)}`,
    );
  }

  const target = stagedUpload?.stagedTargets?.[0];
  if (!target?.url || !target?.resourceUrl) {
    throw new Error("Shopify did not return a staged upload target.");
  }

  const formData = new FormData();
  for (const parameter of target.parameters || []) {
    formData.append(parameter.name, parameter.value);
  }
  formData.append(
    "file",
    new Blob([buffer], { type: SHOPIFY_IMAGE_MIME_TYPE }),
    filename,
  );

  const uploadResponse = await fetch(target.url, {
    method: "POST",
    body: formData,
  });
  if (!uploadResponse.ok) {
    throw new Error(
      `Shopify staged file upload failed: ${uploadResponse.status}`,
    );
  }

  const fileResponse = await admin.graphql(FILE_CREATE_MUTATION, {
    variables: {
      files: [
        {
          originalSource: target.resourceUrl,
          contentType: "IMAGE",
          filename,
          alt,
          duplicateResolutionMode: "APPEND_UUID",
        },
      ],
    },
  });
  const fileJson = await fileResponse.json();
  throwIfGraphQLErrors(fileJson, "Shopify fileCreate failed");

  const fileCreate = fileJson.data?.fileCreate;
  const fileErrors = fileCreate?.userErrors || [];
  if (fileErrors.length) {
    throw new Error(
      `Shopify rejected fileCreate: ${JSON.stringify(fileErrors)}`,
    );
  }

  const file = fileCreate?.files?.[0];
  if (!file?.id) {
    throw new Error("Shopify did not return a created file.");
  }

  const imageUrl =
    file.image?.url || (await pollShopifyImageUrl(admin, file.id));
  if (!imageUrl) {
    throw new Error("Shopify file was created but no image URL was available.");
  }

  return {
    fileId: file.id,
    imageUrl,
  };
}

async function pollShopifyImageUrl(admin, fileId) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await sleep(700 + attempt * 500);
    const response = await admin.graphql(GET_FILE_IMAGE_QUERY, {
      variables: { id: fileId },
    });
    const responseJson = await response.json();
    throwIfGraphQLErrors(responseJson, "Shopify file polling failed");

    const imageUrl = responseJson.data?.node?.image?.url;
    if (imageUrl) {
      return imageUrl;
    }
  }

  return null;
}

async function createPreviewCandidate({
  jobId,
  target,
  detection,
  upload,
  status,
  reviewReasons = [],
}) {
  return db.artworkPreviewCandidate.create({
    data: {
      jobId,
      targetKey: target.targetKey,
      itemId: target.itemId || null,
      itemDescription: target.itemDescription || null,
      itemColor: target.itemColor || null,
      itemColorDescription: target.itemColorDescription || null,
      status,
      confidence:
        typeof detection?.confidence === "number"
          ? roundConfidence(detection.confidence)
          : null,
      sourcePage: detection?.pageNumber || null,
      cropJson: detection?.crop ? JSON.stringify(detection.crop) : null,
      imageUrl: upload?.imageUrl || null,
      fileId: upload?.fileId || null,
      candidateJson: detection
        ? JSON.stringify({
            version: PREVIEW_VERSION,
            detection,
            segmentation: upload?.segmentation || null,
            verification: upload?.verification || null,
            reviewReasons,
          })
        : JSON.stringify({ reviewReasons }),
    },
  });
}

async function updateProductPreviewJsonMetafield(admin, productId, importJson) {
  const previewJson = buildPreviewJsonFromImportJson(importJson);
  const response = await admin.graphql(SET_PREVIEW_JSON_METAFIELD_MUTATION, {
    variables: {
      metafields: [
        {
          ownerId: productId,
          namespace: "$app",
          key: "preview_json",
          type: "json",
          value: JSON.stringify(previewJson),
        },
      ],
    },
  });
  const responseJson = await response.json();
  throwIfGraphQLErrors(
    responseJson,
    "Shopify preview_json metafield update failed",
  );

  const userErrors = responseJson.data?.metafieldsSet?.userErrors || [];
  if (userErrors.length) {
    throw new Error(
      `Shopify rejected preview_json metafield update: ${JSON.stringify(
        userErrors,
      )}`,
    );
  }
}

async function loadProductImportJson(admin, productId) {
  const { importJson, previewJson } = await loadProductPreviewMetafields(
    admin,
    productId,
  );

  return mergePreviewJsonIntoImportJson(importJson, previewJson);
}

async function loadProductCanonicalImportJson(admin, productId) {
  const { importJson } = await loadProductPreviewMetafields(admin, productId);
  return stripPreviewDataFromImportJson(importJson);
}

async function loadProductPreviewMetafields(admin, productId) {
  const response = await admin.graphql(GET_PRODUCT_IMPORT_JSON_QUERY, {
    variables: { id: productId },
  });
  const responseJson = await response.json();
  throwIfGraphQLErrors(responseJson, "Shopify import_json lookup failed");

  const importMetafield = responseJson.data?.product?.importJson;
  const previewMetafield = responseJson.data?.product?.previewJson;
  let importJson = null;

  if (isPlainObject(importMetafield?.jsonValue)) {
    importJson = importMetafield.jsonValue;
  } else {
    const parsed = parseJson(importMetafield?.value);
    if (isPlainObject(parsed)) {
      importJson = parsed;
    }
  }

  if (!isPlainObject(importJson)) {
    throw new Error("Product import_json metafield is missing or malformed.");
  }

  const previewJson = isPlainObject(previewMetafield?.jsonValue)
    ? previewMetafield.jsonValue
    : parseJson(previewMetafield?.value);

  return {
    importJson: stripPreviewDataFromImportJson(importJson),
    previewJson,
  };
}

async function syncJobStatus(jobId) {
  const candidates = await db.artworkPreviewCandidate.findMany({
    where: { jobId },
  });
  const hasPending = candidates.some(
    (candidate) =>
      candidate.status === PREVIEW_CANDIDATE_STATUS.pending ||
      candidate.status === PREVIEW_CANDIDATE_STATUS.missing,
  );
  const status = hasPending
    ? PREVIEW_JOB_STATUS.needsReview
    : PREVIEW_JOB_STATUS.completed;

  await db.artworkPreviewJob.update({
    where: { id: jobId },
    data: {
      status,
      processedAt: new Date(),
    },
  });
}

function getPreviewTargets(importJson) {
  const targetsByKey = new Map();
  for (const variant of Array.isArray(importJson?.variants)
    ? importJson.variants
    : []) {
    const target = {
      itemId: normalizeString(variant.itemId),
      itemDescription: normalizeString(variant.itemDescription),
      itemColor: normalizeString(variant.itemColor),
      itemColorDescription: normalizeString(variant.itemColorDescription),
    };
    target.targetKey = createPreviewTargetKey(target);
    if (!targetsByKey.has(target.targetKey)) {
      targetsByKey.set(target.targetKey, target);
    }
  }

  return Array.from(targetsByKey.values());
}

function applyPreviewToImportJson(importJson, targetKey, preview) {
  return {
    ...importJson,
    variants: (Array.isArray(importJson?.variants)
      ? importJson.variants
      : []
    ).map((variant) => {
      const variantTargetKey = createPreviewTargetKey({
        itemId: variant.itemId,
        itemDescription: variant.itemDescription,
        itemColor: variant.itemColor,
        itemColorDescription: variant.itemColorDescription,
      });

      if (variantTargetKey !== targetKey) {
        return variant;
      }

      return {
        ...variant,
        preview,
      };
    }),
  };
}

function markImportJsonPreviewGeneration(importJson, status) {
  return {
    ...importJson,
    previewGeneration: {
      status,
      version: PREVIEW_VERSION,
      updatedAt: new Date().toISOString(),
    },
  };
}

function buildPreviewJsonFromImportJson(importJson) {
  const previewGeneration = isPlainObject(importJson?.previewGeneration)
    ? importJson.previewGeneration
    : {
        status: PREVIEW_JOB_STATUS.pending,
        version: PREVIEW_VERSION,
        updatedAt: new Date().toISOString(),
      };

  const variants = (
    Array.isArray(importJson?.variants) ? importJson.variants : []
  )
    .filter(
      (variant) => isPlainObject(variant) && isPlainObject(variant.preview),
    )
    .map((variant) => ({
      itemId: variant.itemId || "",
      itemDescription: variant.itemDescription || "",
      itemColor: variant.itemColor || "",
      itemColorDescription: variant.itemColorDescription || "",
      preview: variant.preview,
    }));

  return {
    previewGeneration,
    variants,
  };
}

function mergePreviewJsonIntoImportJson(importJson, previewJson) {
  if (!isPlainObject(importJson) || !Array.isArray(previewJson?.variants)) {
    return importJson;
  }

  const previewsByKey = new Map();
  for (const variant of previewJson.variants) {
    if (isPlainObject(variant?.preview)) {
      previewsByKey.set(
        createPreviewTargetKey({
          itemId: variant.itemId,
          itemDescription: variant.itemDescription,
          itemColor: variant.itemColor,
          itemColorDescription: variant.itemColorDescription,
        }),
        variant.preview,
      );
    }
  }

  return {
    ...importJson,
    previewGeneration: isPlainObject(previewJson.previewGeneration)
      ? previewJson.previewGeneration
      : importJson.previewGeneration,
    variants: (Array.isArray(importJson.variants)
      ? importJson.variants
      : []
    ).map((variant) => {
      if (!isPlainObject(variant)) {
        return variant;
      }

      const preview = previewsByKey.get(
        createPreviewTargetKey({
          itemId: variant.itemId,
          itemDescription: variant.itemDescription,
          itemColor: variant.itemColor,
          itemColorDescription: variant.itemColorDescription,
        }),
      );

      return preview ? { ...variant, preview } : variant;
    }),
  };
}

function stripPreviewDataFromImportJson(importJson) {
  if (!isPlainObject(importJson)) {
    return importJson;
  }

  const { previewGeneration: _previewGeneration, ...rest } = importJson;
  return {
    ...rest,
    variants: (Array.isArray(importJson.variants)
      ? importJson.variants
      : []
    ).map((variant) => {
      if (!isPlainObject(variant)) {
        return variant;
      }

      const { preview: _preview, ...variantWithoutPreview } = variant;
      return variantWithoutPreview;
    }),
  };
}

function createPreviewTargetKey({
  itemId,
  itemDescription,
  itemColor,
  itemColorDescription,
}) {
  return [
    normalizeString(itemId),
    normalizeString(itemDescription),
    normalizeString(itemColor),
    normalizeString(itemColorDescription),
  ].join("::");
}

function buildPreviewFilename({ artworkFileName, target }) {
  const baseName = [artworkFileName, target.itemId, target.itemColor]
    .filter(Boolean)
    .join("-");
  return `${slugify(baseName || target.targetKey)}.png`;
}

function throwIfGraphQLErrors(responseJson, message) {
  if (responseJson.errors?.length) {
    throw new Error(`${message}: ${JSON.stringify(responseJson.errors)}`);
  }
}

async function markJobFailed(jobId, error) {
  return db.artworkPreviewJob.update({
    where: { id: jobId },
    data: {
      status: PREVIEW_JOB_STATUS.failed,
      error,
      processedAt: new Date(),
    },
  });
}

function parseJson(value) {
  if (isPlainObject(value)) {
    return value;
  }

  if (typeof value !== "string") {
    return null;
  }

  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPublicHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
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

function clampInteger(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function roundConfidence(value) {
  return Math.round(Number(value) * 1000) / 1000;
}

function slugify(value) {
  return String(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 90);
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
