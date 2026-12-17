import { unauthenticated } from "../shopify.server";

const IMPORT_SECRET_ENV_VAR = "ARTWORK_IMPORT_SECRET";
const IMPORT_SECRET_HEADER = "X-Import-Secret";
const SHOP_DOMAIN_PATTERN = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i;
const ORDER_ID_PATTERN = /^\d+$/;

const ORDER_QUERY = `#graphql
  query GetOrder($id: ID!) {
    order(id: $id) {
      id
      name
      createdAt
      updatedAt
      closedAt
      cancelledAt
      cancelReason
      confirmationNumber
      currencyCode
      currentSubtotalPriceSet {
        shopMoney {
          amount
          currencyCode
        }
      }
      currentTotalDiscountsSet {
        shopMoney {
          amount
          currencyCode
        }
      }
      currentTotalTaxSet {
        shopMoney {
          amount
          currencyCode
        }
      }
      currentTotalPriceSet {
        shopMoney {
          amount
          currencyCode
        }
      }
      shippingAddress {
        firstName
        lastName
        company
        address1
        address2
        city
        province
        zip
        country
        phone
      }
      billingAddress {
        firstName
        lastName
        company
        address1
        address2
        city
        province
        zip
        country
        phone
      }
      lineItems(first: 250) {
        edges {
          node {
            id
            name
            sku
            quantity
            currentQuantity
            originalTotalSet {
              shopMoney {
                amount
                currencyCode
              }
            }
            discountedTotalSet {
              shopMoney {
                amount
                currencyCode
              }
            }
            taxLines {
              title
              rate
              priceSet {
                shopMoney {
                  amount
                  currencyCode
                }
              }
            }
            variant {
              id
              sku
              title
            }
            product {
              id
              title
              handle
            }
            customAttributes {
              key
              value
            }
          }
        }
      }
      shippingLines(first: 50) {
        edges {
          node {
            title
            code
            currentDiscountedPriceSet {
              shopMoney {
                amount
                currencyCode
              }
            }
            taxLines {
              title
              rate
              priceSet {
                shopMoney {
                  amount
                  currencyCode
                }
              }
            }
          }
        }
      }
      note
      customAttributes {
        key
        value
      }
      tags
      displayFinancialStatus
      displayFulfillmentStatus
      fulfillments {
        id
        createdAt
        status
        trackingInfo {
          company
          number
          url
        }
      }
      metafields(first: 100) {
        edges {
          node {
            namespace
            key
            type
            value
          }
        }
      }
    }
  }
`;

export const action = async () => {
  return Response.json(
    { error: "Method not allowed" },
    {
      status: 405,
      headers: {
        Allow: "GET",
      },
    },
  );
};

export const loader = async ({ request, params }) => {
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

  const url = new URL(request.url);
  const rawShop = url.searchParams.get("shop");

  if (typeof rawShop !== "string" || !SHOP_DOMAIN_PATTERN.test(rawShop.trim())) {
    return errorResponse(400, "shop must be a valid .myshopify.com domain");
  }

  const orderIdParam = params.orderId;

  if (
    typeof orderIdParam !== "string" ||
    !ORDER_ID_PATTERN.test(orderIdParam.trim())
  ) {
    return errorResponse(400, "orderId route param must be a numeric ID");
  }

  const shop = rawShop.trim().toLowerCase();
  const orderGid = `gid://shopify/Order/${orderIdParam.trim()}`;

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
    const response = await admin.graphql(ORDER_QUERY, {
      variables: {
        id: orderGid,
      },
    });
    const responseJson = await response.json();

    if (responseJson.errors?.length) {
      console.error("Shopify GraphQL errors while fetching order", {
        shop,
        orderGid,
        errors: responseJson.errors,
      });

      return errorResponse(500, "Shopify GraphQL request failed", {
        shopifyErrors: responseJson.errors,
      });
    }

    const order = responseJson.data?.order;

    if (!order) {
      return errorResponse(404, "Order not found");
    }

    return Response.json(order);
  } catch (error) {
    console.error("Unexpected order fetch failure", {
      shop,
      orderGid,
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
