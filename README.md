# Design Lab

Design Lab turns a customer’s artwork proof into a configurable Shopify product. A single sparring gear PDF, for example, can sell gloves, headgear, and rib guards in several sizes and colors. Shopify holds one product with one default variant. The import JSON describes what the customer can order and how much each selection costs.

## From proof to checkout

```mermaid
flowchart TD
    accTitle: From proof to checkout
    accDescr: A backend sends a proof and its options. Staff review the draft and previews before publishing. Shopify prices the shopper’s selection and checks service minimums at checkout.
    source[Customer backend] -->|POST proof and options| draft[Draft Shopify product]
    draft -->|Process preview job| images[Item and color previews]
    images --> review[Staff review the draft]
    review -->|Publish to Online Store| product[Shopper chooses item, size, and color]
    product --> cart[Cart transform sets the unit price]
    cart --> checkout[Checkout validates availability and service minimums]
```

The import returns immediately after creating the draft and attempting to queue the job. A separate request processes the PDF. Staff can preview the draft before publishing it. For a customer-facing diagram of the request and response, see the [artwork import guide](docs/artwork-import-api.md#what-happens-when-you-send-a-proof).

## Start here

| I want to… | Guide |
| --- | --- |
| Run the app, configure a theme, or deploy a release | [Development and store setup](docs/setup.md) |
| Send my first proof and understand each JSON field | [Artwork import walkthrough](docs/artwork-import-api.md) |
| Process a job, enable the Functions, or fetch an order | [Backend endpoint reference](docs/api.md) |
| Approve a cutout, find a customer’s proof, or withdraw a color | [Staff guide](docs/staff-guide.md) |
| Understand a cart price or a minimum-quantity error | [Cart pricing and checkout](docs/cart-and-checkout.md) |
| Find the code or data behind a feature | [Architecture](docs/architecture.md) |
| Test a release or investigate a failed import or checkout | [Verification and troubleshooting](docs/verification.md) |

## First import

1. Install the app on a development store, add the Artwork block to the product template, and enable pricing and checkout validation. [Setup guide](docs/setup.md)
2. Use the glove fixture for a small first run. It has one glove in three colors. Use the combined sparring gear fixture to exercise five items on one proof. [Choose a fixture and send the request](docs/artwork-import-api.md#1-prepare-the-request)
3. Save the returned product and job IDs. Process the job, review any uncertain images, then open the draft in the theme. A Black / Small glove from the glove fixture should cost **$25.49 USD** with its print service. [Staff guide](docs/staff-guide.md) · [Checkout checks](docs/verification.md)

## Artwork configurations

Staff can search by customer email, proof filename, or artwork number in **Design Lab → Artwork configurations**. From a Shopify product, **More actions → Edit artwork options** opens the same editor. Each proof must retain at least one purchasable combination. For older products or an import that returned `artworkSearchIndexed: false`, use the [search index repair instructions](docs/setup.md#repair-staff-search).

## License

The root npm package is private. Both Shopify Function packages declare `UNLICENSED`. [Root package](package.json) · [Cart transform package](extensions/artwork-price-transform/package.json) · [Validation package](extensions/service-minimum-validation/package.json)
