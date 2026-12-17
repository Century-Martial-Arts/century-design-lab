# Backend endpoint reference

Send requests from the calling backend to the running app’s HTTPS origin. All five endpoints require `X-Import-Secret` matching `ARTWORK_IMPORT_SECRET` on the server and an offline session for the specified shop. POST requests require `Content-Type: application/json`. A Shopify admin browser session alone cannot authenticate these requests. [Installation and environment](setup.md)

| Method and path | Input | Result |
| --- | --- | --- |
| `POST /api/artwork` | Combined proof JSON including `shop`, `artworkFileName`, and `variants` | Creates a draft and returns product and variant IDs, search index status, and a preview job ID when queued. [Field guide and curl example](artwork-import-api.md) |
| `POST /api/artwork-preview/process` | `shop` and optionally `jobId`, `productId`, or queue `limit` | Processes jobs and returns their individual outcomes. [Route](../app/routes/api.artwork-preview.process.jsx) |
| `POST /api/cart-transform/enable` | `shop` | Registers artwork pricing for the shop. [Route](../app/routes/api.cart-transform.enable.jsx) |
| `POST /api/service-minimum-validation/enable` | `shop` | Syncs minimums to Shopify and registers checkout validation. [Route](../app/routes/api.service-minimum-validation.enable.jsx) |
| `GET /api/order/:orderId?shop=…` | Numeric Shopify order ID in the path, shop domain in the query | Returns the Shopify order object, or `404` when no order matches. [Route and selected fields](../app/routes/api.order.$orderId.jsx) |

## Set up the caller

Use a shell with `jq` and `curl`. Set `APP_URL`, `SHOP_DOMAIN`, and `ARTWORK_IMPORT_SECRET` in that shell. Define this helper once for the POST examples below. The body comes from standard input.

```sh
post_json() {
  curl --silent --show-error --fail-with-body \
    --header 'Content-Type: application/json' \
    --header "X-Import-Secret: ${ARTWORK_IMPORT_SECRET:?}" \
    --data-binary @- "${APP_URL%/}$1"
}
```

## Process a preview job

Set `JOB_ID` to the `artworkPreviewJobId` from the import. The call waits for rendering, model requests, and uploads. Read each entry in `results` even when the HTTP status is `200`.

```sh
jq -n --arg shop "${SHOP_DOMAIN:?}" --arg jobId "${JOB_ID:?}" \
  '{shop: $shop, jobId: $jobId}' | post_json /api/artwork-preview/process
```

| Response or input | Meaning |
| --- | --- |
| `results[].status` is `COMPLETED` or `NEEDS_REVIEW` | Processing finished. For `NEEDS_REVIEW`, open the job in **Design Lab → Previews**. |
| `results[].status` is `FAILED` | Read `results[].error`. Correct the cause and rerun the existing job. |
| `processedCount` is `0` | No job matched the supplied shop and ID, or the pending queue was empty. |
| Send `shop` and `productId` | Queue and process a job for an existing product, for example when the import returned a null job ID. Accepts a numeric product ID as a string or a Shopify product GID. |
| Send only `shop`, optionally with `limit` | Process the oldest pending jobs for that shop, one by default and up to five per call. |

An explicit `jobId` reprocesses a matching job regardless of status and can replace reviewed candidates and incur new model calls. Use **Previews** to check progress. The repository has no scheduled queue consumer. [Queue selection and processing](../app/artwork-preview.server.js)

## Activate pricing and validation

With the Function extensions available on the destination shop, run each call once. New registrations return `201`. A recognized duplicate returns `alreadyRegistered: true`. The validation endpoint also writes the current rules to the shop metafield. Verify the outcome with a [checkout test](verification.md#walk-one-proof-through-the-store).

```sh
jq -n --arg shop "${SHOP_DOMAIN:?}" '{shop: $shop}' | post_json /api/cart-transform/enable
jq -n --arg shop "${SHOP_DOMAIN:?}" '{shop: $shop}' | post_json /api/service-minimum-validation/enable
```

## Read an order

Set `ORDER_ID` to the numeric Shopify order ID. The display name such as `#1001` is a different identifier. Inspect each line’s `customAttributes` to recover the configured item, size, color, services, and artwork reference.

```sh
curl --silent --show-error --fail-with-body --get \
  --header "X-Import-Secret: ${ARTWORK_IMPORT_SECRET:?}" \
  --data-urlencode "shop=${SHOP_DOMAIN:?}" "${APP_URL%/}/api/order/${ORDER_ID:?}"
```

The route returns `lineItems.edges[].node`, shop-currency totals, addresses, and shipping lines. Its query requests the first 250 line items, 50 shipping lines, and 100 order metafields. The response contains customer information. The `orders/create` webhook separately authenticates the Shopify delivery and logs its payload. A downstream integration can read the order through this endpoint. [Order query](../app/routes/api.order.$orderId.jsx) · [Webhook handler](../app/routes/webhooks.orders.create.jsx)

For `401`, check the shared secret on both sides. For `422`, read the message to distinguish a missing offline session from a Shopify user error. Before repeating a timed-out import, look up the draft by filename because each import can create another product. [Import errors](artwork-import-api.md#import-errors)

[Design Lab documentation](../README.md)
