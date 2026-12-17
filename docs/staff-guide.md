# Manage an artwork proof

A proof has three independent settings. Its **product status** controls publication. Its **previews** show shoppers what an item and color look like. Its **available options** control which combinations shoppers can order. Use the corresponding control below for the change the customer requested.

## Review and publish a new proof

1. In Shopify **Products**, open the draft named after the PDF. Confirm the filename, revision, and assigned `artwork` template. Use **Preview** to open the product in the theme before it goes on sale.
2. Open **Design Lab → Previews** and find the job with the same filename and product ID. A `PENDING` job is waiting for the backend to call the [preview processor](api.md#process-a-preview-job). A `FAILED` job shows an error on its card.
3. Compare each proposed image with its item, color, and source page. On a sparring proof, check that a glove thumbnail shows the whole glove in the requested color. A confident detection can still include a neighboring piece of gear.
4. **Approve** chooses that image for the item and color across its sizes. **Skip** skips that target, including its other candidates. An `AUTO_APPROVED` image is already available. A `MISSING` target has no detected match. Shoppers can still order an available combination without a ready thumbnail.
5. Refresh the product preview, select representative combinations, and check the price breakdown. Once ready, set the product to **Active** and make it available to the **Online Store** sales channel in Shopify.

**Rerun** removes the job’s existing candidate records and queues it again. Ask the backend to process that job ID when new previews are needed. An approval or a product publication does not trigger a new AI run. [Preview review screen](../app/routes/app.previews.jsx) · [Preview processor](../app/artwork-preview.server.js)

## Withdraw or restore a color or size

For a customer who no longer wants red gloves, change the artwork configuration once. The original proof, its other items, and the Shopify product ID stay available.

1. Open **Design Lab → Artwork configurations**. Enter the customer’s full email address. Search ignores email case and surrounding spaces. You can also use part of the proof filename or artwork number.
2. If several proofs match, use the filename, revision, and artwork number to select the right result. If you already have the product open in Shopify, choose **More actions → Edit artwork options**.
3. Find the glove item and clear **Offer Red** to withdraw every red size, or leave the color enabled and clear just one size. To restore an option, select it again. Only positively priced selections can be offered, and at least one combination must remain available on the proof.
4. Save, refresh the storefront preview, and check the selector. With checkout validation active, a shopper who already added the withdrawn combination must remove or replace it before completing checkout. If another staff member saved first, reload the editor and reapply your change to the latest version.

If a proof is missing from search, open its Shopify product directly and ask the app operator to [repair its search index](setup.md#repair-staff-search). [Artwork search](../app/routes/app.artworks.jsx) · [Availability editor](../app/routes/app.artwork-editor.jsx)

## Change a service minimum

Open **Design Lab → Minimums**, edit the row for the service code, enter a whole number of at least one, and save. This sets the required service quantity for carts using that code. Check a cart just below the new minimum and another at the threshold. [How service units are counted](cart-and-checkout.md#how-checkout-counts-service-units) · [Minimums screen](../app/routes/app.minimums.jsx)

[Design Lab documentation](../README.md)
