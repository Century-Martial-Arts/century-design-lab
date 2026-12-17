import db from "./db.server.js";
import {
  artworkGroups,
  matchesImportedOption,
  validateRules,
} from "./artwork-options.js";

const importField =
  'source: metafield(namespace: "$app", key: "import_json") { jsonValue compareDigest }';
const fields = `id title status createdAt ${importField}
  previews: metafield(namespace: "$app", key: "preview_json") { jsonValue }
  featuredImage { url }`;
const pageSize = 20;

async function query(admin, document, variables) {
  const response = await admin.graphql(document, { variables, retries: 2 });
  const { data, errors } = await response.json();
  if (errors?.length)
    throw new Error(errors.map((error) => error.message).join(", "));
  return data;
}

export function indexArtwork(shop, product, source) {
  const identity = { shop, productId: product.id };
  const fields = {
    normalizedEmail:
      typeof source.customerEmail === "string"
        ? source.customerEmail.trim().toLowerCase() || null
        : null,
    filename: String(source.artworkFileName || product.title),
    artworkNumber: String(source.artworkNumber || ""),
    createdAt: new Date(product.createdAt),
  };
  return db.artworkSearch.upsert({
    where: { shop_productId: identity },
    update: fields,
    create: { ...identity, ...fields },
  });
}

export async function backfillArtwork({ admin, shop, productId }) {
  if (productId) {
    const { product } = await query(
      admin,
      `query RepairArtworkIndex($id: ID!) { product(id: $id) { id title createdAt ${importField} } }`,
      { id: productId },
    );
    if (!product?.source?.jsonValue)
      throw new Error("This product has no artwork import in this shop.");
    await indexArtwork(shop, product, product.source.jsonValue);
    return 1;
  }
  let after = null;
  let indexed = 0;
  do {
    const { products } = await query(
      admin,
      `query ArtworkIndexPage($after: String) {
      products(first: 50, after: $after, sortKey: ID) {
        nodes { id title createdAt ${importField} } pageInfo { hasNextPage endCursor }
      }
    }`,
      { after },
    );
    for (const product of products.nodes) {
      if (!product.source?.jsonValue) continue;
      await indexArtwork(shop, product, product.source.jsonValue);
      indexed++;
    }
    after = products.pageInfo.hasNextPage ? products.pageInfo.endCursor : null;
  } while (after);
  return indexed;
}

export async function searchArtwork(admin, shop, term, page) {
  const where = term.includes("@")
    ? { shop, normalizedEmail: term.toLowerCase() }
    : {
        shop,
        OR: [
          { filename: { contains: term } },
          { artworkNumber: { contains: term } },
        ],
      };
  const matches = await db.artworkSearch.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { productId: "desc" }],
    skip: page * pageSize,
    take: pageSize + 1,
    select: { productId: true },
  });
  if (!matches.length) return { results: [], more: false };
  const ids = matches.slice(0, pageSize).map((row) => row.productId);
  const { nodes } = await query(
    admin,
    `query ArtworkSearchResults($ids: [ID!]!) {
    nodes(ids: $ids) { ... on Product { ${fields} } }
  }`,
    { ids },
  );
  const results = [];
  for (const product of nodes) {
    const source = product?.source?.jsonValue;
    if (!source) continue;
    if (
      term.includes("@") &&
      String(source.customerEmail || "")
        .trim()
        .toLowerCase() !== term.toLowerCase()
    )
      continue;
    const ready = [
      ...(product.previews?.jsonValue?.variants || []),
      ...(source.variants || []),
    ].find(
      (variant) =>
        variant?.preview?.status === "READY" && variant.preview.imageUrl,
    );
    results.push({
      id: product.id.split("/").pop(),
      filename: source.artworkFileName || product.title,
      number: source.artworkNumber,
      status: product.status,
      image: ready?.preview.imageUrl || product.featuredImage?.url,
    });
  }
  return { results, more: matches.length > pageSize };
}

export async function loadArtwork(admin, id) {
  if (!/^\d+$/.test(id || ""))
    throw new Response("Invalid product ID", { status: 400 });
  const { product } = await query(
    admin,
    `query ArtworkEditor($id: ID!) {
    product(id: $id) { id title ${importField}
      overrides: metafield(namespace: "$app", key: "disabled_options") { jsonValue compareDigest }
    }
  }`,
    { id: `gid://shopify/Product/${id}` },
  );
  if (!product) throw new Response("Product not found", { status: 404 });
  if (!product.source) return { title: product.title, imported: false };
  const groups = artworkGroups(product.source.jsonValue);
  const rules = product.overrides?.jsonValue ?? [];
  if (!Array.isArray(rules))
    throw new Error("Invalid disabled options metafield.");
  return {
    id: product.id,
    title: product.source.jsonValue.artworkFileName || product.title,
    imported: true,
    groups,
    rules: rules.filter((rule) => matchesImportedOption(groups, rule)),
    dormantRules: rules.filter((rule) => !matchesImportedOption(groups, rule)),
    digest: product.overrides?.compareDigest ?? null,
    sourceDigest: product.source.compareDigest,
  };
}

export async function saveArtwork(admin, id, input) {
  const artwork = await loadArtwork(admin, id);
  const conflict = {
    error: "This artwork changed. Reload it and review your choices.",
    status: 409,
  };
  if (!artwork.imported)
    return { error: "This product has no artwork configuration.", status: 400 };
  if (
    input?.digest !== artwork.digest ||
    input?.sourceDigest !== artwork.sourceDigest
  )
    return conflict;
  const error = validateRules(artwork.groups, input.rules);
  if (error) return { error, status: 422 };
  const rules = input.rules.map(({ itemId, color, sizeCode }) => ({
    itemId,
    color,
    sizeCode,
  }));
  const value = JSON.stringify([...rules, ...artwork.dormantRules]);
  // Shopify Functions omit metafields larger than 10,000 bytes from input.
  if (Buffer.byteLength(value, "utf8") > 10000) {
    return {
      error:
        "These rules exceed Shopify’s checkout limit. Withdraw whole colors where possible.",
      status: 422,
    };
  }
  const { metafieldsSet } = await query(
    admin,
    `mutation SaveArtworkOptions($fields: [MetafieldsSetInput!]!) {
    metafieldsSet(metafields: $fields) { userErrors { code message } }
  }`,
    {
      fields: [
        {
          ownerId: artwork.id,
          namespace: "$app",
          key: "disabled_options",
          type: "json",
          value,
          compareDigest: artwork.digest,
        },
      ],
    },
  );
  const errors = metafieldsSet.userErrors;
  if (
    errors.some((error) =>
      ["INVALID_COMPARE_DIGEST", "STALE_OBJECT"].includes(error.code),
    )
  )
    return conflict;
  if (errors.length)
    return {
      error: errors.map((error) => error.message).join(" "),
      status: 422,
    };
  return { ok: true };
}
