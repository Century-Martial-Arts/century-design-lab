# Development and store setup

Use a Shopify development store and a theme you can edit. Have Node 22.12 or later, npm, and Shopify CLI installed. The endpoint examples also use `curl` and `jq`. Run the commands from the repository root. [Node version and npm scripts](../package.json) · [Shopify CLI installation](https://shopify.dev/docs/apps/tools/cli/getting-started)

## Run the app locally

1. Install dependencies with `npm ci`. If using another Shopify app identity, run `npm run config:link` and select that app before starting development. Review the selected app configuration and requested scopes. [Shopify app configuration](../shopify.app.toml)
2. Set `ARTWORK_IMPORT_SECRET` and `OPENAI_API_KEY` in your local app environment. Keep the import secret on the calling backend as well. Preview processing uses the OpenAI key on the app server. Restart the running app after changing either value.
3. Run the commands below. Follow the CLI’s install link and open the embedded app once so it can save the store’s offline session. Use the `.myshopify.com` domain of the destination store.

```sh
npm run setup
npm run dev -- --store your-store.myshopify.com
```

For API calls, set `APP_URL` in the caller’s shell to the HTTPS app origin from the current CLI session and set `SHOP_DOMAIN` to the installed shop. A new dev session can have a different tunnel URL. The Shopify admin URL and storefront URL serve different applications. [CLI development commands](../shopify.web.toml) · [Session configuration](../app/shopify.server.js)

## Configure the storefront

| Theme editor location | What to save |
| --- | --- |
| Product template named `artwork` | Add the **Artwork** app block in a section that accepts app blocks. Use its item picker and Add to cart button for custom orders. Check that imported products have the `artwork` template assigned. |
| Page template for an artwork catalog (optional) | Add **Artwork Listing**, select the collection containing the artwork products, and assign the template to a page. |
| Cart template | Add **Service Minimums** to show how many more units a customer needs. The checkout validation runs separately. |

Install or release the extensions for this store, then call both Function activation endpoints. A theme block alone can show a price breakdown while Shopify still charges the default variant price. If using a separate app identity, check the expanded metafield namespace fallbacks in Liquid when a populated product renders empty. [Theme blocks](../extensions/design-lab/blocks) · [Activate pricing and validation](api.md#activate-pricing-and-validation)

## Deploy a hosted installation

| App server setting | Used for |
| --- | --- |
| `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET` | Credentials for the selected Shopify app. |
| `SHOPIFY_APP_URL`, `SCOPES` | Public HTTPS app origin and comma-separated Shopify scopes. Match the active app configuration. |
| `ARTWORK_IMPORT_SECRET` | Authenticates integration requests, including order reads. |
| `OPENAI_API_KEY` | Calls the OpenAI Responses API during preview processing. Use a project with API billing available. |
| `ARTWORK_PREVIEW_OPENAI_MODEL` | Optional vision model override. The default is `gpt-4.1-mini`. |

Build the web app with `npm run build`. On the host, `npm run docker-start` generates the Prisma client, applies migrations, and starts the built server. Retain `prisma/dev.sqlite` across releases. The checked-in schema uses a file URL, so setting `DATABASE_URL` alone does not switch databases. Multiple app instances need a storage design that keeps sessions, search records, and jobs consistent. [Dockerfile](../Dockerfile) · [Prisma schema](../prisma/schema.prisma)

Set the application URL and OAuth redirect URLs for the hosted app, then use `npm run deploy` to release the Shopify configuration and extensions. Deploy the web server through your host as a separate step. Install or update the app on the shop, activate the Functions, and run the [release walkthrough](verification.md). [Shopify hosting guide](https://shopify.dev/docs/apps/launch/deployment/deploy-to-hosting-service)

## Repair staff search

Run these from the app environment that holds the destination shop’s offline session. Use the first command to backfill older proofs. Use the second with the product GID from an import response to repair one result. Both commands can be rerun against existing products. [Index script](../scripts/index-artworks.mjs)

```sh
npm run artworks:index -- "$SHOP_DOMAIN"
npm run artworks:index -- "$SHOP_DOMAIN" "$PRODUCT_GID"
```

[Design Lab documentation](../README.md)
