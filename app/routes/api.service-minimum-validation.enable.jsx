import {
  getServiceMinimumRows,
  seedMinimumsIfEmpty,
  syncServiceMinimumsMetafield,
} from "../service-minimums.server";
import { unauthenticated } from "../shopify.server";

const IMPORT_SECRET_ENV_VAR = "ARTWORK_IMPORT_SECRET";
const IMPORT_SECRET_HEADER = "X-Import-Secret";
const SHOP_DOMAIN_PATTERN = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i;
const SERVICE_MINIMUM_VALIDATION_HANDLE = "service-minimum-validation";

const CREATE_VALIDATION_MUTATION = `#graphql
  mutation CreateServiceMinimumValidation($validation: ValidationCreateInput!) {
    validationCreate(validation: $validation) {
      validation {
        id
        title
        enabled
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
    await seedMinimumsIfEmpty();
    const minimums = await getServiceMinimumRows();
    await syncServiceMinimumsMetafield(admin, minimums);

    const response = await admin.graphql(CREATE_VALIDATION_MUTATION, {
      variables: {
        validation: {
          functionHandle: SERVICE_MINIMUM_VALIDATION_HANDLE,
          enable: true,
          blockOnFailure: true,
          title: "Service minimum validation",
        },
      },
    });
    const responseJson = await response.json();

    if (responseJson.errors?.length) {
      console.error("Shopify GraphQL errors while creating validation", {
        shop,
        errors: responseJson.errors,
      });

      return errorResponse(500, "Shopify GraphQL request failed", {
        shopifyErrors: responseJson.errors,
      });
    }

    const validationCreate = responseJson.data?.validationCreate;
    const userErrors = validationCreate?.userErrors || [];

    if (hasAlreadyRegisteredError(userErrors)) {
      return Response.json({
        functionHandle: SERVICE_MINIMUM_VALIDATION_HANDLE,
        alreadyRegistered: true,
        shopifyUserErrors: userErrors,
      });
    }

    if (userErrors.length > 0) {
      return errorResponse(422, "Shopify rejected the validation request", {
        shopifyUserErrors: userErrors,
      });
    }

    const validation = validationCreate?.validation;

    if (!validation?.id) {
      console.error("Validation create response was incomplete", {
        shop,
        responseJson,
      });

      return errorResponse(
        500,
        "Shopify returned an incomplete validation payload",
      );
    }

    return Response.json(
      {
        functionHandle: SERVICE_MINIMUM_VALIDATION_HANDLE,
        alreadyRegistered: false,
        validation,
      },
      {
        status: 201,
      },
    );
  } catch (error) {
    console.error("Unexpected service minimum validation enable failure", {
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
      userError?.code === "TAKEN" ||
      userError?.message?.toLowerCase().includes("already"),
  );
}

function isSessionNotFoundError(error) {
  return (
    error?.name === "SessionNotFoundError" ||
    error?.message?.includes("Could not find a session for shop")
  );
}
