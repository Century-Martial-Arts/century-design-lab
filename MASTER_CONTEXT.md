# MASTER_CONTEXT

For installation, import examples, staff workflows, and release checks, see the [Design Lab documentation](README.md). The [architecture guide](docs/architecture.md) maps data ownership and source files.

## Project Identity
- App name: `design-lab`
- Shopify Remix/React Router app with Theme App Extension blocks and Shopify Functions.
- Primary storefront purpose: product artwork customization, artwork listing, service-minimum messaging, and cart/checkout enforcement.

## Shopify Architecture
- App config: `shopify.app.toml`
- Embedded app: `embedded = true`
- API versions configured here: webhook subscriptions `2026-07`, Admin client `2025-10`, and Shopify Functions `2026-04`.
- Main app scopes:
  - Products/metaobjects: `write_products`, `write_metaobjects`, `write_metaobject_definitions`
  - Functions: `read_cart_transforms`, `write_cart_transforms`, `read_validations`, `write_validations`
  - Orders/files: `read_all_orders`, `read_orders`, `write_orders`, `read_files`, `write_files`
- Webhooks:
  - `app/uninstalled`
  - `app/scopes_update`
  - `orders/create`
- Product metafield:
  - `$app.import_json`: source artwork/product configuration payload.
  - `$app.preview_json`: generated previews by item and color.
  - `$app.disabled_options`: withdrawn item/color or item/color/size combinations.
- Shop metafield:
  - `$app.service_minimums`: JSON service minimum rules.

## Theme Extension
- Extension path: `extensions/design-lab`
- Theme source directories: `assets`, `blocks`, `locales`, `snippets`.
- Blocks:
  - `blocks/artwork.liquid`
    - Product template block.
    - Reads product `$app.import_json` and `$app.preview_json`.
    - Injects JSON into script tags consumed by `assets/artwork.js`.
    - Renders artwork viewer, item selector, size selector, color selector, quantity, add-to-cart, price breakdown.
  - `blocks/artwork-listing.liquid`
    - Page template block.
    - Displays unique item-description cards from a selected collection.
    - Reads product import/preview metafields for card data.
  - `blocks/service-minimums.liquid`
    - Cart template block.
    - Reads shop `$app.service_minimums`.
    - Shows blocking service-minimum messaging.
- Assets:
  - `assets/artwork.js`, `assets/artwork.css`
  - `assets/artwork-listing.css`
  - `assets/service-minimums.js`, `assets/service-minimums.css`

## Frontend Stack
- Storefront theme extension uses vanilla JavaScript and scoped CSS.
- Admin/app surfaces use React Router 7 / Remix-style routes.
- React version: `18.3.1`
- No Polaris in storefront theme extension.
- Storefront scripts must be self-contained and resilient to Shopify section reloads.

## App Routes And Server Modules
- Shopify auth/session: `app/shopify.server.js`, `app/db.server.js`
- Admin routes:
  - `app/routes/app._index.jsx`
  - `app/routes/app.additional.jsx`
  - `app/routes/app.minimums.jsx`
  - `app/routes/app.previews.jsx`
  - `app/routes/app.artworks.jsx`
  - `app/routes/app.artwork-editor.jsx`
- API routes:
  - `app/routes/api.artwork.jsx`
  - `app/routes/api.artwork-preview.process.jsx`
  - `app/routes/api.cart-transform.enable.jsx`
  - `app/routes/api.service-minimum-validation.enable.jsx`
  - `app/routes/api.order.$orderId.jsx`
- Server helpers:
  - `app/artwork-preview.server.js`
  - `app/artwork-preview-validation.server.js`
  - `app/service-minimums.server.js`

## Shopify Functions
- Cart transform:
  - Path: `extensions/artwork-price-transform`
  - Purpose: custom artwork/service pricing behavior.
- Cart validation:
  - Path: `extensions/service-minimum-validation`
  - Purpose: enforce service minimum quantities.
- Function source lives in each extension `src`; built output lives in `dist`.

## Design System
- Storefront CSS must be scoped to block root classes:
  - `.design-lab-artwork`
  - `.design-lab-artwork-listing`
  - `.design-lab-minimums`
- Use theme typography by default: `font-family: inherit`.
- Avoid global resets outside block roots.
- Artwork UI palette:
  - Ink: `#111111`
  - Muted: `#696969`, `#7a7a74`
  - Surface: `#ffffff`, `#fafaf8`
  - Paper/background: `#f7f7f7`
  - Line: `#d4d4cc`, `#d6d6cf`, `#e0e0d8`
  - Accent red: `#d92531`
- Listing UI:
  - Large uppercase `DESIGN LAB` heading.
  - Product cards use square media, subtle border, minimal typography.
- Product artwork UI:
  - Two-column desktop layout: artwork viewer + configuration panel.
  - Strong uppercase product title.
  - Step-based selector hierarchy.
  - Price and price breakdown must remain clear and accessible.
- Service minimum UI:
  - Compact cart notice.
  - Red badge for blocking minimum state.

## UI Conventions
- Use `data-design-lab-*` attributes for JS hooks.
- Use BEM-like classes for styling.
- Keep JS idempotent:
  - Add ready attributes before initializing blocks.
  - Re-run init on `DOMContentLoaded` and `shopify:section:load`.
- Hidden state:
  - Use `[hidden] { display: none !important; }` inside each scoped block.
- Accessible controls:
  - Buttons need explicit `type`.
  - Use `aria-label`, `aria-pressed`, `aria-live`, and `role="alert"` where applicable.
- Storefront add-to-cart uses Shopify AJAX cart endpoints and redirects to cart.

## Data Conventions
- Import payload source: product `$app.import_json` metafield.
- Preview payload source: product `$app.preview_json` metafield when available.
- Service minimum payload source: shop `$app.service_minimums`.
- Liquid fallbacks also check expanded app namespace `app--354391162881`.
- Cart line properties for custom products include:
  - `isCustomProduct`
  - `customServices`
  - `serviceItemId`
  - `baseitemId`
  - `color`
  - `size`
  - `_designLabTitle`
  - `_previewImageUrl` when preview is ready.

## Coding Standards
- Prefer small, local helper functions over large inline logic.
- Keep storefront JS compatible with normal theme pages and section reloads.
- Do not assume one block instance per page.
- Do not leak selectors/styles globally.
- Keep Liquid JSON script payloads valid with `| json`.
- Preserve existing CSS custom properties and merchant block settings.
- Use `rg` for search.
- Use `apply_patch` for manual file edits.
- Do not manually edit generated Shopify Function `dist` files unless explicitly required.

## Theme Compatibility Requirements
- Theme extension blocks must work in Online Store 2.0 editor.
- Blocks must tolerate missing metafields and show useful empty states.
- Do not depend on external storefront services for core rendering.
- Use Shopify routes root where possible: `window.Shopify?.routes?.root || "/"`.
- Avoid CSS or JS that overrides theme header/cart behavior globally.
- Cart minimum script should fail open if cart fetch fails.

## Developer Workflow
- Run dev server: `npm run dev`
- Build app: `npm run build`
- Typecheck: `npm run typecheck`
- Lint: `npm run lint`
- Shopify deploy: `npm run deploy`
- Function changes should be validated with their extension test/build tooling before deploy.
- After storefront asset changes, hard refresh storefront/theme editor because Shopify/dev CDN caching can preserve old assets.

## Agent Workflow Expectations
- First identify whether a request targets:
  - Remix app/admin route
  - Theme app extension block/assets
  - Shopify Function
  - Shopify config/metafields
- For storefront UI tasks, inspect the relevant Liquid block and scoped asset files before editing.
- Preserve merchant-configurable block settings.
- Keep changes minimal and scoped to the requested surface.
- If changing frontend behavior, update both markup hooks and CSS/JS consistently.
- If adding user-facing copy, keep it short and aligned with the existing utilitarian tone.
