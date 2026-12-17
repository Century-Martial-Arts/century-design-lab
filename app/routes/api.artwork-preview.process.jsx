import {
  enqueueArtworkPreviewJobForProduct,
  processArtworkPreviewJobs,
} from "../artwork-preview.server";
import { unauthenticated } from "../shopify.server";

const IMPORT_SECRET_ENV_VAR = "ARTWORK_IMPORT_SECRET";
const IMPORT_SECRET_HEADER = "X-Import-Secret";
const SHOP_DOMAIN_PATTERN = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i;

export const loader = async () => {
  return Response.json(
    { error: "Method not allowed" },
    {
      status: 405,
      headers: {
        Allow: "POST",
      },
    },
  );
};

export const action = async ({ request }) => {
  // eslint-disable-next-line no-undef
  const importSecret = process.env[IMPORT_SECRET_ENV_VAR];

  if (!importSecret) {
    return errorResponse(
      500,
      `Server is missing ${IMPORT_SECRET_ENV_VAR} configuration`,
    );
  }

  const headerSecret = request.headers.get(IMPORT_SECRET_HEADER);
  if (!headerSecret || headerSecret !== importSecret) {
    return errorResponse(401, "Unauthorized");
  }

  const contentType = request.headers.get("content-type") || "";
  if (!contentType.toLowerCase().startsWith("application/json")) {
    return errorResponse(400, "Request body must be application/json");
  }

  let payload;
  try {
    payload = await request.json();
  } catch {
    return errorResponse(400, "Malformed JSON request body");
  }

  if (
    typeof payload?.shop !== "string" ||
    !SHOP_DOMAIN_PATTERN.test(payload.shop.trim())
  ) {
    return errorResponse(400, "shop must be a valid .myshopify.com domain");
  }

  const shop = payload.shop.trim().toLowerCase();

  let admin;
  try {
    ({ admin } = await unauthenticated.admin(shop));
  } catch (error) {
    if (isSessionNotFoundError(error)) {
      return errorResponse(422, `No offline session found for shop ${shop}`);
    }

    console.error("Failed to create unauthenticated admin context", error);
    return errorResponse(500, "Failed to initialize Shopify admin client");
  }

  try {
    let jobId =
      typeof payload.jobId === "string" && payload.jobId.trim().length > 0
        ? payload.jobId.trim()
        : undefined;

    if (!jobId && typeof payload.productId === "string" && payload.productId.trim()) {
      const job = await enqueueArtworkPreviewJobForProduct({
        admin,
        shop,
        productId: normalizeProductId(payload.productId.trim()),
      });
      jobId = job.id;
    }

    const result = await processArtworkPreviewJobs({
      shop,
      admin,
      limit: payload.limit,
      jobId,
    });

    return Response.json(result);
  } catch (error) {
    console.error("Unexpected artwork preview processing failure", {
      shop,
      error,
    });
    return errorResponse(500, "Unexpected server error");
  }
};

function errorResponse(status, error, extra = {}) {
  return Response.json(
    {
      error,
      ...extra,
    },
    { status },
  );
}

function isSessionNotFoundError(error) {
  return (
    error?.name === "SessionNotFoundError" ||
    error?.message?.includes("Could not find a session for shop")
  );
}

function normalizeProductId(productId) {
  if (productId.startsWith("gid://shopify/Product/")) {
    return productId;
  }

  if (/^\d+$/.test(productId)) {
    return `gid://shopify/Product/${productId}`;
  }

  return productId;
}
