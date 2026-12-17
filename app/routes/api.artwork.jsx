import { unauthenticated } from "../shopify.server";
import { indexArtwork } from "../artwork-config.server";
import {
  enqueueArtworkPreviewJob,
  prepareImportJsonForPreview,
} from "../artwork-preview.server";

const IMPORT_SECRET_ENV_VAR = "ARTWORK_IMPORT_SECRET";
const IMPORT_SECRET_HEADER = "X-Import-Secret";
const SHOP_DOMAIN_PATTERN = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i;
const ARTWORK_PRODUCT_TYPE = "Custom";
const ARTWORK_TEMPLATE_SUFFIX = "artwork";

const CREATE_ARTWORK_PRODUCT_MUTATION = `#graphql
  mutation CreateArtworkProduct($product: ProductCreateInput!) {
    productCreate(product: $product) {
      product {
        id
        title
        createdAt
        status
        productType
        templateSuffix
        importJson: metafield(namespace: "$app", key: "import_json") {
          id
        }
        variants(first: 1) {
          edges {
            node {
              id
              inventoryPolicy
              inventoryItem {
                tracked
              }
            }
          }
        }
      }
      userErrors {
        field
        message
      }
    }
  }
`;

const UPDATE_ARTWORK_VARIANT_MUTATION = `#graphql
  mutation UpdateArtworkVariantInventory($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
    productVariantsBulkUpdate(productId: $productId, variants: $variants) {
      productVariants {
        id
        inventoryPolicy
        inventoryItem {
          tracked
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

  if (!isPlainObject(payload)) {
    return errorResponse(400, "Request body must be a JSON object");
  }

  const validationError = validatePayload(payload);

  if (validationError) {
    return errorResponse(400, validationError);
  }

  const shop = payload.shop.trim().toLowerCase();
  const importJson = prepareImportJsonForPreview(payload);
  const productInput = {
    title: importJson.artworkFileName.trim(),
    status: "DRAFT",
    productType: ARTWORK_PRODUCT_TYPE,
    templateSuffix: ARTWORK_TEMPLATE_SUFFIX,
    metafields: [
      {
        namespace: "$app",
        key: "import_json",
        type: "json",
        value: JSON.stringify(importJson),
      },
    ],
  };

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
    const createResult = await createArtworkProductWithTemplateFallback({
      admin,
      shop,
      productInput,
    });
    const product = createResult.product;
    const defaultVariantId = product?.variants?.edges?.[0]?.node?.id;

    if (!product?.id || !defaultVariantId || !product.importJson?.id) {
      console.error("Artwork product create response was incomplete", {
        shop,
        product,
      });

      return errorResponse(
        500,
        "Shopify returned an incomplete product payload",
      );
    }

    const variantUpdateResult = await updateArtworkDefaultVariant({
      admin,
      shop,
      productId: product.id,
      variantId: defaultVariantId,
    });

    let searchIndexed = true;
    try {
      await indexArtwork(shop, product, importJson);
    } catch (error) {
      searchIndexed = false;
      console.error("Artwork search indexing failed; repair using artworks:index", { shop, productId: product.id, error: error.name });
    }
    let previewJob = null;
    try {
      previewJob = await enqueueArtworkPreviewJob({
        shop,
        productId: product.id,
        artworkFileUrl: importJson.artworkFileURL,
        artworkFileName: importJson.artworkFileName,
        importJson,
      });
    } catch (error) {
      console.error("Failed to enqueue artwork preview job", {
        shop,
        productId: product.id,
        error,
      });
    }

    return Response.json(
      {
        shopifyProductId: product.id,
        shopifyProductVariants: [
          {
            id: defaultVariantId,
            details: {
              inventoryPolicy: variantUpdateResult.inventoryPolicy,
              tracksInventory: variantUpdateResult.tracksInventory,
              templateSuffix: createResult.templateSuffix,
              templateFallbackUsed: createResult.templateFallbackUsed,
              productType: product.productType || ARTWORK_PRODUCT_TYPE,
            },
          },
        ],
        artworkPreviewJobId: previewJob?.id || null,
        artworkSearchIndexed: searchIndexed,
      },
      {
        status: 201,
      },
    );
  } catch (error) {
    if (error?.httpStatus) {
      return errorResponse(error.httpStatus, error.message, error.extra);
    }

    console.error("Unexpected artwork import failure", {
      shop,
      error,
    });

    return errorResponse(500, "Unexpected server error");
  }
};

async function createArtworkProductWithTemplateFallback({
  admin,
  shop,
  productInput,
}) {
  const firstResult = await executeProductCreate({
    admin,
    shop,
    productInput,
  });

  if (!firstResult.userErrors.length) {
    return {
      product: firstResult.product,
      templateSuffix: ARTWORK_TEMPLATE_SUFFIX,
      templateFallbackUsed: false,
    };
  }

  if (!isTemplateSuffixUserError(firstResult.userErrors)) {
    throw createShopifyUserError(
      "Shopify rejected the product create request",
      firstResult.userErrors,
      422,
    );
  }

  const fallbackProductInput = { ...productInput };
  delete fallbackProductInput.templateSuffix;
  const fallbackResult = await executeProductCreate({
    admin,
    shop,
    productInput: fallbackProductInput,
  });

  if (fallbackResult.userErrors.length) {
    throw createShopifyUserError(
      "Shopify rejected the product create fallback request",
      fallbackResult.userErrors,
      422,
    );
  }

  return {
    product: fallbackResult.product,
    templateSuffix: null,
    templateFallbackUsed: true,
  };
}

async function executeProductCreate({ admin, shop, productInput }) {
  const response = await admin.graphql(CREATE_ARTWORK_PRODUCT_MUTATION, {
    variables: {
      product: productInput,
    },
  });
  const responseJson = await response.json();

  if (responseJson.errors?.length) {
    console.error("Shopify GraphQL errors while creating artwork product", {
      shop,
      errors: responseJson.errors,
    });

    throw createShopifyGraphqlError("Shopify GraphQL request failed", {
      shopifyErrors: responseJson.errors,
    });
  }

  const productCreate = responseJson.data?.productCreate;
  return {
    product: productCreate?.product,
    userErrors: productCreate?.userErrors || [],
  };
}

async function updateArtworkDefaultVariant({ admin, shop, productId, variantId }) {
  const response = await admin.graphql(UPDATE_ARTWORK_VARIANT_MUTATION, {
    variables: {
      productId,
      variants: [
        {
          id: variantId,
          inventoryPolicy: "CONTINUE",
          inventoryItem: {
            tracked: false,
          },
        },
      ],
    },
  });
  const responseJson = await response.json();

  if (responseJson.errors?.length) {
    console.error("Shopify GraphQL errors while updating artwork variant", {
      shop,
      productId,
      variantId,
      errors: responseJson.errors,
    });

    throw createShopifyGraphqlError("Shopify variant update failed", {
      shopifyErrors: responseJson.errors,
    });
  }

  const variantUpdate = responseJson.data?.productVariantsBulkUpdate;
  const userErrors = variantUpdate?.userErrors || [];
  if (userErrors.length > 0) {
    throw createShopifyUserError(
      "Shopify rejected the default variant update request",
      userErrors,
      422,
    );
  }

  const variant = variantUpdate?.productVariants?.[0];
  if (!variant?.id) {
    throw createHttpError(500, "Shopify returned an incomplete variant payload");
  }

  return {
    inventoryPolicy: variant.inventoryPolicy || "CONTINUE",
    tracksInventory: Boolean(variant.inventoryItem?.tracked),
  };
}

function createHttpError(status, message, extra = {}) {
  const error = new Error(message);
  error.httpStatus = status;
  error.extra = extra;
  return error;
}

function createShopifyGraphqlError(message, extra = {}) {
  return createHttpError(500, message, extra);
}

function createShopifyUserError(message, userErrors, status = 422) {
  return createHttpError(status, message, {
    shopifyUserErrors: userErrors,
  });
}

function isTemplateSuffixUserError(userErrors) {
  return userErrors.some((userError) => {
    const field = Array.isArray(userError.field)
      ? userError.field.join(".")
      : String(userError.field || "");
    const message = String(userError.message || "").toLowerCase();

    return (
      field.toLowerCase().includes("templatesuffix") ||
      message.includes("template")
    );
  });
}

function errorResponse(status, error, extra = {}) {
  return Response.json(
    {
      error,
      ...extra,
    },
    { status },
  );
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validatePayload(payload) {
  if (
    typeof payload.shop !== "string" ||
    !SHOP_DOMAIN_PATTERN.test(payload.shop.trim())
  ) {
    return "shop must be a valid .myshopify.com domain";
  }

  if (
    typeof payload.artworkFileName !== "string" ||
    payload.artworkFileName.trim().length === 0
  ) {
    return "artworkFileName must be a non-empty string";
  }

  if (!Array.isArray(payload.variants)) {
    return "variants must be an array";
  }

  return null;
}

function isSessionNotFoundError(error) {
  return (
    error?.name === "SessionNotFoundError" ||
    error?.message?.includes("Could not find a session for shop")
  );
}
