# Import an artwork proof into Design Lab

`POST /api/artwork` turns one proof and its ordering options into **one draft Shopify product with one default Shopify variant**. A proof can cover several items, colors, and sizes. Design Lab stores those choices on the product and records the shopper’s selection on the cart line.

## What happens when you send a proof

```mermaid
sequenceDiagram
    accTitle: Import and review a proof
    accDescr: The backend sends one proof to Design Lab and receives a draft product ID. A separate job generates previews for review before staff publish the product.
    participant Source as Customer's backend
    participant App as Design Lab
    participant Shop as Shopify
    participant Staff as Store staff
    Source->>App: POST /api/artwork with proof URL, options, and prices
    App->>App: Check the import secret and required fields
    App->>Shop: Create a draft product and store its configuration
    Shop-->>App: Return product and default variant IDs
    App->>App: Index the proof for staff search and queue a preview job
    App-->>Source: 201 Created with IDs, index status, and preview job ID if queued
    opt When preview processing is triggered
        App->>App: Render the PDF and find candidate images for each item and color
        App->>Shop: Upload preview images and record their status
        opt A match needs review
            Staff->>App: Review the suggested preview
        end
    end
    Staff->>Shop: Publish the product when ready to sell
```

## 1. Prepare the request

Start with the [full glove example](../customs-assets/glove-combined.json). It describes **Century Glove Blank** in Black, Blue, and Red with a single-color print service. The [complete-with-preview example](../customs-assets/complete-with-preview.json) shows a different proof after processing. For a fresh import, the caller supplies the proof and options. Design Lab generates the preview fields.

| Sample | When to use it |
| --- | --- |
| [Glove combined](../customs-assets/glove-combined.json) | First import. Proof `20001` offers three glove colors. Only gloves appear in its JSON even if other items are visible on the PDF. |
| [Sparring gear combined](../customs-assets/sparring-gear-items-combined.json) | Multi-item import. Proof `20003` has gloves, headgear, rib guards, hi kicks, and shin guards in black and red, for ten item/color entries. |
| [Gear bags combined](../customs-assets/gear-bag-items-combined.json) | Test four bag items, including a priced item with empty size fields. |
| [Complete with preview](../customs-assets/complete-with-preview.json) | Inspect an example of the sparring gear data with preview fields already populated. Use the preceding sparring gear input to generate fresh images. |

Below is a shortened request with one Black / Small glove. The PDF URL and customer details are illustrative. Supply a reachable PDF and the email staff will use to find the proof.

```json
{
  "shop": "your-store.myshopify.com",
  "artworkFileName": "20001 Gloves.pdf",
  "artworkFileURL": "https://assets.example.com/proofs/20001.pdf",
  "artworkNumber": "DEMO-20001",
  "category": "",
  "customerEmail": "buyer@example.com",
  "customerId": "C-1042",
  "customServices": [
    {
      "customServiceItem": "CWSPAR",
      "customServiceItemDescription": "SPAR SINGLE COLOR PRINT",
      "customServicePrice": 3,
      "customServiceQuantity": 1
    }
  ],
  "variants": [
    {
      "itemId": "1153SS",
      "itemDescription": "Century Glove Blank",
      "itemColor": "010",
      "itemColorDescription": "Black",
      "itemSizeVariants": [
        {
          "itemSize": "212",
          "itemSizeDescription": "Small",
          "price": 22.49,
          "retailPrice": 41.99
        }
      ]
    }
  ]
}
```

### Proof and customer fields

The import route checks three body fields before creating the draft: a valid `shop`, a nonblank `artworkFileName`, and a `variants` array. These checks allow an empty array. To produce a configuration shoppers can buy, supply at least one item/color entry with a positively priced size.

| Top-level field | What to send | Where it goes |
| --- | --- | --- |
| `shop` | The installed store’s `.myshopify.com` domain, without a URL scheme or path. Required. | Selects the shop’s saved offline session and the destination store. |
| `artworkFileName` | The proof filename, including its revision and extension. Required. | Becomes the initial Shopify product title. Staff can search by filename. |
| `artworkFileURL` | A URL from which the browser and preview processor can fetch the actual PDF. Preserve the uppercase `URL`. | The storefront displays the proof. The processor later downloads it to generate previews. A draft can be created even if the URL is missing or inaccessible. |
| `artworkNumber` | Your proof or artwork reference as a string. | Stored in the import and searchable in staff admin. The current storefront populates the cart property also named `artworkNumber` from **`artworkFileName`**. Use the product’s import JSON to recover the original artwork number. |
| `customerEmail` | The email associated with this proof. Supply it for staff lookup. | Staff search uses an exact match after trimming spaces and lowercasing. Multiple proofs can share one email. |
| `customerId` | Your source system’s customer reference as a string. | Retained in the import for reference. The import does not create a Shopify customer or restrict who can buy the product. |
| `category` | Optional source-system category. The glove example uses an empty string. | Retained in the import. The route sets Shopify product type to `Custom` independently. |
| `customServices` | An array of services that apply to every offered unit. Use `[]` for no services. | Supplies the service charges and cart-line service details. |
| `variants` | One entry per item and color, each with its own sizes. Required. | Supplies the storefront selectors, staff availability controls, and cart price lookup. |

### Items, colors, and sizes

Keep identifiers as **JSON strings**, including leading zeros such as `"010"`. Supply consistent codes and descriptions because the cart price lookup matches the selected item, color, and size against the stored import.

| Field within `variants[]` | Glove example | What reads it |
| --- | --- | --- |
| `itemId` | `"1153SS"` | The base item identifier. The storefront sends it as the cart-line property `baseitemId`. |
| `itemDescription` | `"Century Glove Blank"` | The item label in the configurator, listing, and cart title. |
| `itemColor` / `itemColorDescription` | `"010"` / `"Black"` | The color code and shopper-facing label. Together with the item fields, they identify the preview shared by that color’s sizes. |
| `itemSizeVariants` | Array of size rows | Defines the sizes and prices available for this item in this color. |
| `itemSizeVariants[].itemSize` / `itemSizeDescription` | `"212"` / `"Small"` | The size code and label sent with the cart line. For a sizeless item, supply one priced size row with both strings empty, as in the [gear bag example](../customs-assets/gear-bag-items-combined.json). |
| `itemSizeVariants[].price` | `22.49` | Base unit price in shop currency, before services. Send a number in currency units. A zero-priced size is excluded from the purchasable choices. |
| `itemSizeVariants[].retailPrice` | `41.99` | Reference price displayed as MSRP. Checkout uses `price` plus service charges. |

The full glove example illustrates per-color availability. Black 2XL has a positive price and is offered. Blue 2XL and Red 2XL each have a price of zero and are omitted.

### Custom service fields

| Field within `customServices[]` | Glove example | What reads it |
| --- | --- | --- |
| `customServiceItem` | `"CWSPAR"` | Service code carried onto the cart line. Checkout uses it to look up the shop’s configured minimum. |
| `customServiceItemDescription` | `"SPAR SINGLE COLOR PRINT"` | Human-readable service label included in the cart line’s serialized service details. |
| `customServicePrice` | `3` | Charge per application of this service, in shop currency. Only positive charges contribute to the unit price. |
| `customServiceQuantity` | `1` | Service applications **per purchased unit**. Pricing and minimum counting use a default of one for a missing or nonpositive quantity. |

For one Black / Small glove, the unit price is **$22.49 + ($3.00 × 1 print) = $25.49**. With the pricing and validation Functions active, buying two gives a $50.98 line before discounts and tax and counts as two prints toward the configured service minimum. The shopper chooses the purchase quantity in the storefront.

## 2. Send the full glove example

Run this from the repo root with `jq` and `curl`. Set `APP_URL` to the running Design Lab app’s HTTPS origin and load `ARTWORK_IMPORT_SECRET` from your backend environment. The app must already be installed on the destination shop. Keep the secret on the server.

```sh
: "${APP_URL:?Set APP_URL to the running Design Lab app origin}"
: "${ARTWORK_IMPORT_SECRET:?Set the import secret in your backend environment}"
: "${SHOP_DOMAIN:?Set SHOP_DOMAIN to your installed .myshopify.com domain}"

jq --arg shop "$SHOP_DOMAIN" '.shop = $shop' customs-assets/glove-combined.json |
  curl --silent --show-error --include \
    --request POST "${APP_URL%/}/api/artwork" \
    --header 'Content-Type: application/json' \
    --header "X-Import-Secret: $ARTWORK_IMPORT_SECRET" \
    --data-binary @-
```

The shared fixtures use synthetic customer details and example asset URLs. Before sending a fixture, set `artworkFileURL` to your reachable proof PDF. A synthetic glove PDF is included in `customs-assets` for local tests. For a customer-specific import, update those values in your payload before sending. **Each successful POST creates a new product.** If a request times out or returns an error after creation starts, look up the product in Shopify by proof filename before retrying. The route has no idempotency key or automatic rollback.

## 3. Read the response and verify the import

A successful request returns **HTTP 201**. The IDs below are illustrative.

```json
{
  "shopifyProductId": "gid://shopify/Product/123456789",
  "shopifyProductVariants": [
    {
      "id": "gid://shopify/ProductVariant/987654321",
      "details": {
        "inventoryPolicy": "CONTINUE",
        "tracksInventory": false,
        "templateSuffix": "artwork",
        "templateFallbackUsed": false,
        "productType": "Custom"
      }
    }
  ],
  "artworkPreviewJobId": "example-preview-job-id",
  "artworkSearchIndexed": true
}
```

1. **Save the product and variant IDs** alongside your source proof. In Shopify **Products**, find the draft by filename. Its `$app.import_json` product metafield holds the submitted configuration. If Shopify rejected the requested template, the response shows `templateFallbackUsed: true` and `templateSuffix: null`. Check the assigned template and artwork block before publishing.
2. **Check staff lookup.** In **Design Lab → Artwork configurations**, search for the submitted email. Staff can disable or restore an option there. Design Lab stores those changes in `$app.disabled_options`. If `artworkSearchIndexed` is `false`, repair the index using the existing product ID. [Index repair instructions](../README.md#artwork-configurations)
3. **Process the queued previews.** Send the same headers to `POST /api/artwork-preview/process` with `{"shop":"your-store.myshopify.com","jobId":"<artworkPreviewJobId>"}`. Inspect the returned `results` for job status. If the import returned a null job ID, send `productId` with the returned Shopify product ID in place of `jobId` to queue and process previews for the existing product. Generated images live in Shopify Files and their item/color mapping lives in `$app.preview_json`. Staff review uncertain matches in **Design Lab → Previews**.
4. **Check one selection before publishing.** With the artwork block on the product template, preview Black / Small. The full glove fixture should show $22.49 base, $3.00 in services, and $25.49 per unit in USD. Adding it to the cart uses the default variant ID plus line properties for the base item, color, size, and services. Publishing the draft is a separate merchant action.

### Import errors

| HTTP status | What to check |
| --- | --- |
| `400` | Send a JSON **object** with the JSON content type. Check the spelling and types of the three required fields. The response’s `error` identifies the failed check. |
| `401` | Verify that `X-Import-Secret` matches the secret configured on this app deployment. |
| `405` | Use POST. Opening the endpoint in a browser sends GET. |
| `422` | Check the returned message for a missing offline shop session or Shopify rejecting the product or default variant. Shopify validation details appear in `shopifyUserErrors` when provided. |
| `500` | Check app configuration and server logs. A draft can already exist if a later Shopify operation failed. |

For the next steps, use the [preview processor request](api.md#process-a-preview-job), [staff review guide](staff-guide.md), and [checkout walkthrough](verification.md#walk-one-proof-through-the-store).

[Import route](../app/routes/api.artwork.jsx) · [Storefront product block](../extensions/design-lab/blocks/artwork.liquid) · [Cart pricing Function](../extensions/artwork-price-transform/src/cart_transform_run.js) · [Design Lab documentation](../README.md)
