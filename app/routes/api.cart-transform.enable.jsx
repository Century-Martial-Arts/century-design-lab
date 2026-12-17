import { unauthenticated } from "../shopify.server";

const IMPORT_SECRET_ENV_VAR = "ARTWORK_IMPORT_SECRET";
const IMPORT_SECRET_HEADER = "X-Import-Secret";
const SHOP_DOMAIN_PATTERN = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i;
const ARTWORK_PRICE_TRANSFORM_HANDLE = "artwork-price-transform";

const CREATE_CART_TRANSFORM_MUTATION = `#graphql
  mutation CreateArtworkCartTransform(
    $functionHandle: String!
    $blockOnFailure: Boolean!
  ) {
    cartTransformCreate(
      functionHandle: $functionHandle
      blockOnFailure: $blockOnFailure
    ) {
      cartTransform {
        id
        blockOnFailure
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

  if (
    typeof payload.shop !== "string" ||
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
    const response = await admin.graphql(CREATE_CART_TRANSFORM_MUTATION, {
      variables: {
        functionHandle: ARTWORK_PRICE_TRANSFORM_HANDLE,
        blockOnFailure: true,
      },
    });
    const responseJson = await response.json();

    if (responseJson.errors?.length) {
      console.error("Shopify GraphQL errors while creating cart transform", {
        shop,
        errors: responseJson.errors,
      });

      return errorResponse(500, "Shopify GraphQL request failed", {
        shopifyErrors: responseJson.errors,
      });
    }

    const cartTransformCreate = responseJson.data?.cartTransformCreate;
    const userErrors = cartTransformCreate?.userErrors || [];

    if (hasAlreadyRegisteredError(userErrors)) {
      return Response.json({
        functionHandle: ARTWORK_PRICE_TRANSFORM_HANDLE,
        alreadyRegistered: true,
        shopifyUserErrors: userErrors,
      });
    }

    if (userErrors.length > 0) {
      return errorResponse(422, "Shopify rejected the cart transform request", {
        shopifyUserErrors: userErrors,
      });
    }

    const cartTransform = cartTransformCreate?.cartTransform;

    if (!cartTransform?.id) {
      console.error("Cart transform create response was incomplete", {
        shop,
        responseJson,
      });

      return errorResponse(
        500,
        "Shopify returned an incomplete cart transform payload",
      );
    }

    return Response.json(
      {
        functionHandle: ARTWORK_PRICE_TRANSFORM_HANDLE,
        alreadyRegistered: false,
        cartTransform,
      },
      {
        status: 201,
      },
    );
  } catch (error) {
    console.error("Unexpected cart transform enable failure", {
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

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasAlreadyRegisteredError(userErrors) {
  return userErrors.some(
    (userError) =>
      userError?.code === "FUNCTION_ALREADY_REGISTERED" ||
      userError?.message?.toLowerCase().includes("already"),
  );
}

function isSessionNotFoundError(error) {
  return (
    error?.name === "SessionNotFoundError" ||
    error?.message?.includes("Could not find a session for shop")
  );
}
