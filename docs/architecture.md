# How Design Lab works

The unit of import is **one proof**. Each entry in `variants[]` describes one base item and color, and each nested size row carries its price. The default Shopify variant gives the cart a merchandise ID. Two shoppers can buy different configurations of that same variant because the storefront records their choices as cart-line properties. [Import field reference](artwork-import-api.md) · [Storefront implementation](../extensions/design-lab/assets/artwork.js)

## Where the data lives

| Data | Owner | Readers and writers |
| --- | --- | --- |
| Proof configuration and customer reference | Shopify product, `$app.import_json` | The import writes it. The editor, storefront, pricing Function, and indexer read it. The customer email supports staff lookup. It does not grant or restrict storefront access. |
| Withdrawn selections | Shopify product, `$app.disabled_options` | Staff save item/color or item/color/size rules. The theme filters the choices and the checkout Function checks older carts. The editor detects competing saves. |
| Preview images and target mapping | Shopify Files and product `$app.preview_json` | Processing uploads images. Processing and staff review write the mapping. The product block shows an image for a `READY` item/color. |
| Staff search | SQLite `ArtworkSearch` | The import indexes the shop, product ID, normalized email, filename, and artwork number. Search retrieves matching products from Shopify. Operators can rebuild the index. |
| Preview work and review history | SQLite `ArtworkPreviewJob` and `ArtworkPreviewCandidate` | A job holds the input and status. Candidates record the target, image, detection, and review details. Reprocessing a job can replace its candidates. |
| Service minimums | SQLite `ServiceMinimum` and Shopify shop `$app.service_minimums` | The local table is keyed by service ID and shared by shops using that database. Saving writes a copy to the current shop. Its checkout Function reads that shop’s copy. |
| Shopify sessions | SQLite `Session` | Embedded admin authentication establishes sessions. Integration routes use the saved offline session for the requested shop. |

[Prisma models](../prisma/schema.prisma) · [Shopify configuration](../shopify.app.toml) · [Artwork search and availability](../app/artwork-config.server.js) · [Minimums persistence](../app/service-minimums.server.js)

## How a flattened PDF becomes a preview

The processor downloads the PDF and rasterizes its pages. It asks a vision model to locate each imported item/color on the page. Local image processing uses that location to isolate the object from the original pixels. If segmentation fails, a candidate can retain a rectangular crop. A flattened proof contains no separate object layers, so an overlapping graphic can hide part of an item.

Before auto-approval, the processor checks the cutout and submits eligible candidates for visual verification against the proof. Missing matches, ambiguous detections, clipped edges, and neighboring objects can require staff review. All sizes of the same item/color share the resulting image. [Processing and uploads](../app/artwork-preview.server.js) · [Pixel mask](../app/artwork-preview-mask.server.js) · [Approval checks](../app/artwork-preview-validation.server.js) · [Visual verification](../app/artwork-preview-verification.server.js)

## Code map

| Change | Start here |
| --- | --- |
| Draft creation, template assignment, index write, or enqueue | [Artwork import route](../app/routes/api.artwork.jsx) |
| Staff navigation, search, and product-page entry | [Embedded admin](../app/routes/app.jsx) · [Search screen](../app/routes/app.artworks.jsx) · [Shopify product action](../extensions/edit-artwork-options/shopify.extension.toml) |
| Item selector, preview thumbnail, listing, or cart notice | [Theme blocks](../extensions/design-lab/blocks) · [Shared Liquid availability filter](../extensions/design-lab/snippets/artwork-available-sizes.liquid) · [Theme assets](../extensions/design-lab/assets) |
| Charged unit price or checkout rejection | [Cart transform](../extensions/artwork-price-transform/src/cart_transform_run.js) · [Cart and checkout validation](../extensions/service-minimum-validation/src/cart_validations_generate_run.js) |
| Order fields or webhook handling | [Order read endpoint](../app/routes/api.order.$orderId.jsx) · [Order creation webhook](../app/routes/webhooks.orders.create.jsx) |
| Session scopes or cleanup | [Scope update webhook](../app/routes/webhooks.app.scopes_update.jsx) · [Uninstall handler](../app/routes/webhooks.app.uninstalled.jsx) |

Shopify runs the pricing and validation Functions. They receive cart attributes and metafields via their input queries, so checkout can evaluate a selection without contacting the app server or the AI service. The app server handles imports, previews, staff edits, and order reads. The uninstall handler removes shop search rows and sessions when a session is present. It leaves preview job records and Shopify product cleanup outside that handler. [Pricing input](../extensions/artwork-price-transform/src/cart_transform_run.graphql) · [Validation input](../extensions/service-minimum-validation/src/cart_validations_generate_run.graphql)

[Design Lab documentation](../README.md)
