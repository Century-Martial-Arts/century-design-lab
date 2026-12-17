import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { artworkGroups, availableCount } from "./artwork-options.js";

const glove = JSON.parse(
  await readFile(
    new URL("../customs-assets/glove-combined.json", import.meta.url),
  ),
);
const bags = JSON.parse(
  await readFile(
    new URL("../customs-assets/gear-bag-items-combined.json", import.meta.url),
  ),
);
const smallBlack = { itemId: "1153SS", color: "010", sizeCode: "212" };
const black = { itemId: "1153SS", color: "010" };
const folder = await mkdtemp(path.join(tmpdir(), "artwork-index-"));
const db = new PrismaClient({
  datasourceUrl: "file:" + path.join(folder, "test.sqlite"),
});
globalThis.prismaGlobal = db;
const {
  indexArtwork,
  loadArtwork,
  saveArtwork,
  searchArtwork,
  backfillArtwork,
} = await import("./artwork-config.server.js");

before(async () => {
  const sql = await readFile(
    new URL(
      "../prisma/migrations/20261217000000_add_artwork_search/migration.sql",
      import.meta.url,
    ),
    "utf8",
  );
  for (const statement of sql.split(";").filter((part) => part.trim()))
    await db.$executeRawUnsafe(statement);
});
after(async () => {
  await db.$disconnect();
  await rm(folder, { recursive: true, force: true });
});

function makeProduct(number, payload, day = 1) {
  return {
    id: "gid://shopify/Product/" + number,
    title: "Proof",
    status: "DRAFT",
    createdAt: new Date(Date.UTC(2026, 0, day)).toISOString(),
    source: { jsonValue: payload, compareDigest: "import-1" },
  };
}

function adminReturning(handler) {
  return {
    graphql: async (document, { variables }) =>
      Response.json({ data: await handler(document, variables) }),
  };
}

test("backfill paginates, can be repeated, and searches within the current shop", async () => {
  const email = "Staff.Test@example.test";
  const first = makeProduct(1, { ...glove, customerEmail: " " + email + " " });
  const second = makeProduct(2, { ...glove, customerEmail: email }, 2);
  const third = makeProduct(3, { ...bags, customerEmail: "" });
  const outside = makeProduct(4, { ...glove, customerEmail: email }, 4);
  const products = [first, second, third];
  const admin = adminReturning((document, variables) => {
    if (document.includes("ArtworkSearchResults")) {
      return {
        nodes: variables.ids.map((id) =>
          products.find((product) => product.id === id),
        ),
      };
    }
    if (document.includes("RepairArtworkIndex")) return { product: third };
    return {
      products: {
        nodes: variables.after ? [third] : [first, second],
        pageInfo: {
          hasNextPage: !variables.after,
          endCursor: variables.after ? null : "next",
        },
      },
    };
  });
  await indexArtwork("other-shop", outside, outside.source.jsonValue);
  for (let i = 0; i < 2; i++)
    assert.equal(await backfillArtwork({ shop: "test-shop", admin }), 3);
  assert.equal(
    await backfillArtwork({ shop: "test-shop", admin, productId: third.id }),
    1,
  );
  assert.equal(await db.artworkSearch.count(), 4);
  const byEmail = await searchArtwork(
    admin,
    "test-shop",
    email.toUpperCase(),
    0,
  );
  assert.deepEqual(
    byEmail.results.map((row) => row.id),
    ["2", "1"],
  );
  assert.equal(byEmail.results[0].status, "DRAFT");
  assert.equal(
    (await searchArtwork(admin, "test-shop", "Gearbags", 0)).results[0].id,
    "3",
  );
  assert.equal(
    (await searchArtwork(admin, "test-shop", "20002", 0)).results[0].id,
    "3",
  );
});

test("options can be withdrawn and restored, including sizeless gear", () => {
  const groups = artworkGroups(glove);
  const all = availableCount(groups, []);
  assert.equal(availableCount(groups, [smallBlack]), all - 1);
  assert.equal(
    availableCount(groups, [black]),
    all - groups[0].colors[0].sizes.length,
  );
  const gear = artworkGroups(bags);
  assert.equal(
    availableCount(gear, [{ itemId: "2146S", color: "019", sizeCode: "" }]),
    availableCount(gear, []) - 1,
  );
});

test("server enforces the final combination, current import, and simultaneous saves", async () => {
  const product = makeProduct(1, glove);
  const writes = [];
  const admin = adminReturning((document, variables) => {
    if (document.includes("ArtworkEditor")) return { product };
    writes.push(variables.fields[0]);
    return { metafieldsSet: { userErrors: [] } };
  });
  const base = { digest: null, sourceDigest: "import-1" };
  const groups = (await loadArtwork(admin, "1")).groups;
  const allColors = groups.flatMap((item) =>
    item.colors.map((entry) => ({ itemId: item.itemId, color: entry.color })),
  );
  for (const rules of [allColors, [{ ...smallBlack, sizeCode: "gone" }]]) {
    assert.equal(
      (await saveArtwork(admin, "1", { ...base, rules })).status,
      422,
    );
  }
  assert.equal(
    (await saveArtwork(admin, "1", { ...base, sourceDigest: "old", rules: [] }))
      .status,
    409,
  );
  assert.equal(writes.length, 0);
  assert.deepEqual(
    await saveArtwork(admin, "1", { ...base, rules: [smallBlack] }),
    { ok: true },
  );
  assert.equal(writes[0].key, "disabled_options");
  assert.equal(writes[0].compareDigest, null);
  assert.deepEqual(JSON.parse(writes[0].value), [smallBlack]);
  product.overrides = { compareDigest: "revision-2", jsonValue: [smallBlack] };
  assert.equal(
    (await saveArtwork(admin, "1", { ...base, rules: [] })).status,
    409,
  );
  assert.deepEqual(
    await saveArtwork(admin, "1", { ...base, digest: "revision-2", rules: [] }),
    { ok: true },
  );
  assert.equal(writes[1].value, "[]");
  const racing = adminReturning((document) =>
    document.includes("ArtworkEditor")
      ? { product }
      : {
          metafieldsSet: {
            userErrors: [{ code: "STALE_OBJECT", message: "Conflict" }],
          },
        },
  );
  assert.equal(
    (
      await saveArtwork(racing, "1", {
        ...base,
        digest: "revision-2",
        rules: [],
      })
    ).status,
    409,
  );
});
