# Cart pricing and checkout

The Artwork block shows a price breakdown before the shopper adds an item. Shopify’s cart transform applies the charge to the cart line. A separate checkout validation Function enforces service minimums and withdrawn selections. Enable both Functions on each store that sells artwork. Shopify limits the `lineUpdate` operation used for this pricing to development stores and Shopify Plus stores. [Function activation](api.md#activate-pricing-and-validation) · [Shopify Cart Transform API](https://shopify.dev/docs/api/functions/latest/cart-transform)

## How a selection gets its price

1. The Artwork block adds the default variant to `cart/add.js` with the chosen quantity. It marks the line `isCustomProduct` and includes `baseitemId`, serialized `color`, `size`, and `customServices`, and a list of service IDs. The `artworkNumber` property carries the proof filename.
2. The transform matches the item, color, and size against `$app.import_json`. The base unit price comes from the selected size row. For each service it adds `customServicePrice × customServiceQuantity`. It uses one application when the quantity is missing or nonpositive. `retailPrice` is the reference MSRP.
3. The transform applies Shopify’s presentment currency rate and sets a fixed unit price. Shopify multiplies this by the line quantity. The transform can also supply a descriptive line title and ready preview image. [Pricing Function](../extensions/artwork-price-transform/src/cart_transform_run.js) · [Storefront cart properties](../extensions/design-lab/assets/artwork.js)

| Fixture and selection | Expected unit price in USD before discounts or tax |
| --- | --- |
| Glove, Black / Small | $22.49 base + one $3.00 `CWSPAR` print = **$25.49**. Two gloves cost **$50.98**. |
| Sling pack, item `2155S`, Black | $9.99 base + one $3.50 `cwprt1` print = **$13.49**. Both size fields are empty strings. |

[Glove fixture](../customs-assets/glove-combined.json) · [Gear bag fixture](../customs-assets/gear-bag-items-combined.json)

## How checkout counts service units

The validation Function reads the `customServices` attributes on artwork lines. For each service code it sums `cart line quantity × service quantity per unit` across the cart. It normalizes codes to uppercase and looks up each service independently in the shop’s minimums. With the seeded minimum of 12 for `CWSPAR`, five gloves on one line plus six on another leave **one more** print to buy. Adding a seventh glove to the second line satisfies this rule, even when the lines are for different proofs. [Initial rules](../customs-assets/service-mimimums.csv) · [Cross-product test fixture](../extensions/service-minimum-validation/tests/fixtures/passes-different-products-same-service.json)

Shoppers can edit a cart below the minimum. The **Service Minimums** cart block explains the shortfall, and the checkout Function enforces it on the checkout steps. A missing or malformed `service_minimums` metafield leaves minimums unenforced. Withdrawn-option checks still run. The validator counts the service details present on the cart lines, so alternate storefronts must preserve those attributes. [Cart notice](../extensions/design-lab/blocks/service-minimums.liquid) · [Checkout validation](../extensions/service-minimum-validation/src/cart_validations_generate_run.js)

[Release checks and troubleshooting](verification.md) · [Design Lab documentation](../README.md)
