import { readFile } from "node:fs/promises";
import path from "node:path";
import prisma from "./db.server";

const MINIMUMS_CSV_PATH = path.resolve("customs-assets/service-mimimums.csv");
const SERVICE_ID_PATTERN = /^[A-Z0-9]+$/;

const SHOP_QUERY = `#graphql
  query ServiceMinimumsShop {
    shop {
      id
    }
  }
`;

const SET_SERVICE_MINIMUMS_METAFIELD_MUTATION = `#graphql
  mutation SetServiceMinimumsMetafield($metafields: [MetafieldsSetInput!]!) {
    metafieldsSet(metafields: $metafields) {
      metafields {
        id
        key
        namespace
      }
      userErrors {
        field
        message
        code
      }
    }
  }
`;

export async function seedMinimumsIfEmpty() {
  const count = await prisma.serviceMinimum.count();
  if (count > 0) {
    return false;
  }

  const csvContent = await readFile(MINIMUMS_CSV_PATH, "utf8");
  const lines = csvContent
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    throw new Error("service-mimimums.csv is empty");
  }

  if (lines[0].toLowerCase() !== "id,minimumvalue") {
    throw new Error(
      "service-mimimums.csv header must be exactly id,minimumValue",
    );
  }

  const rawRows = lines.slice(1).map((line, index) => {
    const [serviceId, minimumValue] = line.split(",");
    if (serviceId === undefined || minimumValue === undefined) {
      throw new Error(`Invalid CSV row at line ${index + 2}`);
    }

    return { serviceId, minimumValue };
  });

  const normalizedResult = normalizeMinimumRows(rawRows);
  if (normalizedResult.error) {
    throw new Error(normalizedResult.error);
  }

  await prisma.$transaction(
    normalizedResult.rows.map((row) =>
      prisma.serviceMinimum.create({
        data: row,
      }),
    ),
  );

  return true;
}

export async function getServiceMinimumRows() {
  return prisma.serviceMinimum.findMany({
    orderBy: { serviceId: "asc" },
  });
}

export async function upsertServiceMinimumRows(rows) {
  await prisma.$transaction(
    rows.map((row) =>
      prisma.serviceMinimum.upsert({
        where: { serviceId: row.serviceId },
        create: row,
        update: { minimumValue: row.minimumValue },
      }),
    ),
  );
}

export function normalizeMinimumRows(inputRows) {
  if (!Array.isArray(inputRows)) {
    return { error: "rowsJson must be an array" };
  }

  const normalizedRows = [];
  const seenIds = new Set();

  for (let index = 0; index < inputRows.length; index += 1) {
    const row = inputRows[index];
    if (!isPlainObject(row)) {
      return { error: `Row ${index + 1} must be an object` };
    }

    const serviceId = String(row.serviceId ?? row.id ?? "")
      .trim()
      .toUpperCase();

    if (!serviceId || !SERVICE_ID_PATTERN.test(serviceId)) {
      return {
        error: `Row ${index + 1} has an invalid serviceId`,
      };
    }

    if (seenIds.has(serviceId)) {
      return {
        error: `Duplicate serviceId found: ${serviceId}`,
      };
    }
    seenIds.add(serviceId);

    const parsedMinimum = parseMinimumValue(row.minimumValue);
    if (parsedMinimum === null || parsedMinimum < 1) {
      return {
        error: `Row ${index + 1} has an invalid minimumValue`,
      };
    }

    normalizedRows.push({
      serviceId,
      minimumValue: parsedMinimum,
    });
  }

  return { rows: normalizedRows };
}

export function buildServiceMinimumMap(rows) {
  return rows.reduce((minimumMap, row) => {
    minimumMap[row.serviceId] = row.minimumValue;
    return minimumMap;
  }, {});
}

export async function syncServiceMinimumsMetafield(admin, rows) {
  const shopId = await getShopId(admin);
  const minimumMap = buildServiceMinimumMap(rows);

  const response = await admin.graphql(
    SET_SERVICE_MINIMUMS_METAFIELD_MUTATION,
    {
      variables: {
        metafields: [
          {
            ownerId: shopId,
            namespace: "$app",
            key: "service_minimums",
            type: "json",
            value: JSON.stringify(minimumMap),
          },
        ],
      },
    },
  );
  const responseJson = await response.json();

  if (responseJson.errors?.length) {
    throw new Error(
      `Shopify GraphQL errors while syncing service minimums: ${JSON.stringify(
        responseJson.errors,
      )}`,
    );
  }

  const userErrors = responseJson.data?.metafieldsSet?.userErrors || [];
  if (userErrors.length > 0) {
    throw new Error(
      `Shopify rejected service minimums metafield sync: ${JSON.stringify(
        userErrors,
      )}`,
    );
  }

  return responseJson.data?.metafieldsSet?.metafields?.[0] || null;
}

async function getShopId(admin) {
  const response = await admin.graphql(SHOP_QUERY);
  const responseJson = await response.json();

  if (responseJson.errors?.length) {
    throw new Error(
      `Shopify GraphQL errors while reading shop ID: ${JSON.stringify(
        responseJson.errors,
      )}`,
    );
  }

  const shopId = responseJson.data?.shop?.id;
  if (!shopId) {
    throw new Error("Shopify returned no shop ID");
  }

  return shopId;
}

function parseMinimumValue(value) {
  if (typeof value === "number") {
    return Number.isInteger(value) ? value : null;
  }

  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    return Number.parseInt(value.trim(), 10);
  }

  return null;
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
