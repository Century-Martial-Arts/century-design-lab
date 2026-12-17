import { existsSync } from "node:fs";
import process from "node:process";

const [shop, product] = process.argv.slice(2);
if (
  !/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(shop || "") ||
  (product && !/^(gid:\/\/shopify\/Product\/)?\d+$/.test(product))
) {
  console.error(
    "Usage: npm run artworks:index -- SHOP.myshopify.com [PRODUCT_ID]",
  );
  process.exit(1);
}
if (existsSync(".env")) process.loadEnvFile(".env");
// The offline Admin client needs an app URL at startup. This command never
// starts an OAuth redirect or serves HTTP, including outside "shopify app dev".
process.env.SHOPIFY_APP_URL ||= "http://localhost";
const { unauthenticated } = await import("../app/shopify.server.js");
const { backfillArtwork } = await import("../app/artwork-config.server.js");
const productId =
  product && `gid://shopify/Product/${product.split("/").pop()}`;
try {
  const { admin } = await unauthenticated.admin(shop);
  const count = await backfillArtwork({ admin, shop, productId });
  console.log(`Indexed ${count} artwork product(s) for ${shop}.`);
} catch (error) {
  const reason =
    error instanceof Response
      ? `Shopify session request returned HTTP ${error.status}. Open the installed app to renew its session, then retry.`
      : error.message;
  console.error(`Artwork indexing failed for ${shop}: ${reason}`);
  process.exitCode = 1;
}
