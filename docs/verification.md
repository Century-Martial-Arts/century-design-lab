# Verification and troubleshooting

## Run the project checks

From the repository root after setup, run the following checks. The Node tests cover artwork options and preview generation, including masks and verification decisions. The Function suites build their WebAssembly modules and run input/output fixtures with the Shopify Function test runner. They require Shopify CLI and its build tooling. [Pricing fixtures](../extensions/artwork-price-transform/tests/fixtures) · [Validation fixtures](../extensions/service-minimum-validation/tests/fixtures)

```sh
node --test app/*.test.mjs
npm run typecheck
npm run build
npm test --workspace artwork-price-transform -- --run
npm test --workspace service-minimum-validation -- --run
```

## Walk one proof through the store

Use a development store with the theme blocks and both Functions active. Use the glove fixture in USD with the seeded `CWSPAR` minimum of 12 for these expected values. [Setup](setup.md) · [Import request](artwork-import-api.md#2-send-the-full-glove-example)

1. Import the fixture once. Expect `201`, one default variant, and a draft product. Search by its customer email in **Artwork configurations**. Keep the product and job IDs.
2. Process the job and examine the result and thumbnails. Confirm the item, color, and edges for each image you approve. Refresh the product preview and switch colors. Only ready previews should show an image. [Processing request](api.md#process-a-preview-job)
3. Confirm that Black / Small shows **$25.49**. Check the draft before publishing. Make the test product available on the development storefront for the cart and checkout steps.
4. Add one Black / Small through the Artwork block. Expect a **$25.49** cart line before discounts and tax. With this as the only line, checkout should request 11 more `CWSPAR` units. Increase the quantity to 12 and confirm this minimum clears.
5. With that cart open, withdraw Black / Small in the staff editor. A fresh product page should omit that combination. Checkout with the old cart should report the selection as unavailable. Restore the option after testing. [Staff procedure](staff-guide.md#withdraw-or-restore-a-color-or-size)
6. If order integration is in scope for the release, complete a test order and read it using its numeric ID. Confirm that `lineItems.edges[].node.customAttributes` identifies the proof, glove, color, size, and service. [Order read example](api.md#read-an-order)

## Diagnose by symptom

| Symptom | Check first |
| --- | --- |
| Import times out or the response lacks a job ID | Look for the draft by filename before sending another import. Use `productId` with the processor for an existing product. |
| `401` or `422` on backend calls | Verify the server secret, current app origin, and destination shop. For a missing offline session, open the installed app on that shop and retry. Read Shopify user errors when returned. |
| Preview job stays `PENDING` | Call the processor. **Rerun** only queues the job. An HTTP `200` can still carry a `FAILED` result. |
| Preview error includes `credit_balance_exhausted` | Check API billing for the OpenAI project that owns the server’s key. After changing the key, restart or redeploy the app process, then retry the existing job. |
| Full PDF appears but an item preview is pending or clipped | Check the job’s target and review reasons. Verify the PDF is reachable by the processor, then approve an accurate candidate or skip that target. |
| Item picker is empty | Check the assigned product template, Artwork block, import metafield, and at least one available size row with a positive price. If the raw data is present, check the theme’s app namespace and browser console for a script error. |
| Product page shows a price but cart shows **Free** | Check store eligibility for `lineUpdate`, transform activation, and that the shopper used the Artwork block. Compare the cart’s `baseitemId`, `color`, and `size` with the import. [Pricing calculation](cart-and-checkout.md#how-a-selection-gets-its-price) |
| No cart notice, or checkout allows a quantity below the minimum | Check the cart block for the notice. For checkout, verify validation registration, the saved shop minimum, and the service code and quantity on the cart lines. |
| Email search misses an older proof | Confirm the full email in its import, then rebuild that product’s search record. [Index repair](setup.md#repair-staff-search) |

[Design Lab documentation](../README.md)
