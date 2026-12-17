// @ts-check

/**
 * @typedef {import("../generated/api").CartTransformRunInput} CartTransformRunInput
 * @typedef {import("../generated/api").CartTransformRunResult} CartTransformRunResult
 */

/**
 * @type {CartTransformRunResult}
 */
const NO_CHANGES = {
  operations: [],
};

/**
 * @param {CartTransformRunInput} input
 * @returns {CartTransformRunResult}
 */
export function cartTransformRun(input) {
  const presentmentCurrencyRate = parsePositiveNumber(
    input.presentmentCurrencyRate,
    1,
  );
  const operations = input.cart.lines
    .map((cartLine) =>
      buildArtworkLineUpdate(cartLine, presentmentCurrencyRate),
    )
    .filter(Boolean);

  return operations.length > 0 ? { operations } : NO_CHANGES;
}

/**
 * @param {CartTransformRunInput['cart']['lines'][number]} cartLine
 * @param {number} presentmentCurrencyRate
 */
function buildArtworkLineUpdate(cartLine, presentmentCurrencyRate) {
  if (!isCustomArtworkLine(cartLine)) {
    return null;
  }

  const product = getProductVariantProduct(cartLine);
  if (!product) {
    logTransformDebug("custom_artwork_line_without_product_variant", cartLine);
    return null;
  }

  const importJson =
    product?.importJson?.jsonValue ?? parseJson(product?.importJson?.value);

  if (!importJson) {
    logTransformDebug("missing_import_json", cartLine);
    throw new Error("Custom artwork line is missing import_json metafield.");
  }

  const selection = {
    baseitemId: getRawAttributeValue(cartLine.baseitemId),
    color: parseJson(getRawAttributeValue(cartLine.color)),
    size: parseJson(getRawAttributeValue(cartLine.size)),
  };
  const selectedLine = findSelectedLine(importJson, selection);
  const selectedPrice = selectedLine?.price;

  if (!Number.isFinite(selectedPrice) || selectedPrice <= 0) {
    logTransformDebug("invalid_selected_price", cartLine, {
      selection: summarizeSelection(selection),
      variantCount: Array.isArray(importJson?.variants)
        ? importJson.variants.length
        : null,
    });
    throw new Error("Custom artwork line has no valid selected price.");
  }

  const fixedPricePerUnit =
    selectedPrice + calculateCustomServiceCharge(importJson);
  const previewImage = buildPreviewImageInput(cartLine);
  const customTitle = buildCustomLineTitle(
    selectedLine?.variant,
    selectedLine?.sizeVariant,
  );
  logTransformDebug("priced_custom_line", cartLine, {
    selection: summarizeSelection(selection),
    selectedPrice,
    serviceCharge: calculateCustomServiceCharge(importJson),
    fixedPricePerUnit,
    hasPreviewImage: Boolean(previewImage),
    previewImageUrl: previewImage?.url || null,
    customTitle: customTitle || null,
  });

  const lineUpdate = {
    cartLineId: cartLine.id,
    image: previewImage || undefined,
    title: customTitle || undefined,
    price: {
      adjustment: {
        fixedPricePerUnit: {
          amount: formatMoney(fixedPricePerUnit * presentmentCurrencyRate),
        },
      },
    },
  };

  return {
    lineUpdate,
  };
}

/**
 * @param {CartTransformRunInput['cart']['lines'][number]} cartLine
 */
function isCustomArtworkLine(cartLine) {
  const value = getRawAttributeValue(cartLine.isCustomProduct).toLowerCase();
  return value === "true" || value === "1" || value === "yes";
}

/**
 * @param {CartTransformRunInput['cart']['lines'][number]} cartLine
 */
function getProductVariantProduct(cartLine) {
  if (cartLine.merchandise.__typename !== "ProductVariant") {
    return null;
  }

  return cartLine.merchandise.product;
}

/**
 * @param {unknown} importJson
 * @param {{ baseitemId: string, color: unknown, size: unknown }} selection
 */
function findSelectedLine(importJson, selection) {
  if (!isPlainObject(importJson) || !Array.isArray(importJson.variants)) {
    return null;
  }

  if (
    !selection.baseitemId ||
    !isPlainObject(selection.color) ||
    !isPlainObject(selection.size)
  ) {
    return null;
  }

  const itemColor = toCleanString(selection.color.itemColor);
  const itemColorDescription = toCleanString(
    selection.color.itemColorDescription,
  );
  const itemSize = toCleanString(selection.size.itemSize);
  const itemSizeDescription = toCleanString(selection.size.itemSizeDescription);

  for (const variant of importJson.variants) {
    if (!isPlainObject(variant)) {
      continue;
    }

    if (toCleanString(variant.itemId) !== selection.baseitemId) {
      continue;
    }

    const colorMatches =
      toCleanString(variant.itemColor) === itemColor &&
      toCleanString(variant.itemColorDescription) === itemColorDescription;

    if (!colorMatches || !Array.isArray(variant.itemSizeVariants)) {
      continue;
    }

    const selectedSize = variant.itemSizeVariants.find(
      (sizeVariant) =>
        isPlainObject(sizeVariant) &&
        sizeMatches(sizeVariant, itemSize, itemSizeDescription),
    );

    if (!selectedSize) {
      continue;
    }

    return {
      price: Number(selectedSize.price),
      variant,
      sizeVariant: selectedSize,
    };
  }

  return null;
}

/**
 * @param {unknown} variant
 * @param {unknown} sizeVariant
 */
function buildCustomLineTitle(variant, sizeVariant) {
  if (!isPlainObject(variant)) {
    return "";
  }

  const itemDescription = toCleanString(variant.itemDescription);
  const sizeLabel = isPlainObject(sizeVariant)
    ? getUsefulOptionLabel(
        sizeVariant.itemSizeDescription,
        sizeVariant.itemSize,
      )
    : "";
  const colorLabel = getUsefulOptionLabel(
    variant.itemColorDescription,
    variant.itemColor,
  );
  const optionLabel = [sizeLabel, colorLabel].filter(Boolean).join(" / ");

  if (itemDescription && optionLabel) {
    return `${itemDescription} - ${optionLabel}`;
  }

  return itemDescription || optionLabel;
}

/**
 * @param {unknown} description
 * @param {unknown} code
 */
function getUsefulOptionLabel(description, code) {
  const label = toCleanString(description) || toCleanString(code);
  return isPlaceholderOptionLabel(label) ? "" : label;
}

/**
 * @param {unknown} importJson
 */
function calculateCustomServiceCharge(importJson) {
  if (!isPlainObject(importJson) || !Array.isArray(importJson.customServices)) {
    return 0;
  }

  return importJson.customServices.reduce((total, service) => {
    if (!isPlainObject(service)) {
      return total;
    }

    const servicePrice = Number(service.customServicePrice);
    if (!Number.isFinite(servicePrice) || servicePrice <= 0) {
      return total;
    }

    const rawServiceQuantity = Number(service.customServiceQuantity);
    const serviceQuantity =
      Number.isFinite(rawServiceQuantity) && rawServiceQuantity > 0
        ? rawServiceQuantity
        : 1;

    return total + servicePrice * serviceQuantity;
  }, 0);
}

/**
 * @param {CartTransformRunInput['cart']['lines'][number]} cartLine
 */
function buildPreviewImageInput(cartLine) {
  const previewImageUrl = getValidPublicUrl(
    getRawAttributeValue(cartLine.previewImageUrl),
  );

  return previewImageUrl ? { url: previewImageUrl } : null;
}

/**
 * @param {string} value
 */
function getValidPublicUrl(value) {
  return /^https?:\/\//i.test(value) ? value : "";
}

/**
 * @param {unknown} sizeVariant
 * @param {string} selectedItemSize
 * @param {string} selectedItemSizeDescription
 */
function sizeMatches(
  sizeVariant,
  selectedItemSize,
  selectedItemSizeDescription,
) {
  if (!isPlainObject(sizeVariant)) {
    return false;
  }

  const variantItemSize = toCleanString(sizeVariant.itemSize);
  const variantItemSizeDescription = toCleanString(
    sizeVariant.itemSizeDescription,
  );

  if (
    variantItemSize === selectedItemSize &&
    variantItemSizeDescription === selectedItemSizeDescription
  ) {
    return true;
  }

  return (
    !variantItemSize &&
    !variantItemSizeDescription &&
    isPlaceholderSize(selectedItemSize, selectedItemSizeDescription)
  );
}

/**
 * @param {string} itemSize
 * @param {string} itemSizeDescription
 */
function isPlaceholderSize(itemSize, itemSizeDescription) {
  const normalizedItemSize = itemSize.toLowerCase();
  const normalizedItemSizeDescription = itemSizeDescription.toLowerCase();

  return (
    (!itemSize && !itemSizeDescription) ||
    (normalizedItemSize === "size" && normalizedItemSizeDescription === "size")
  );
}

/**
 * @param {string} label
 */
function isPlaceholderOptionLabel(label) {
  return label.toLowerCase() === "size";
}

/**
 * @param {{ value?: string | null } | null | undefined} attribute
 */
function getRawAttributeValue(attribute) {
  return toCleanString(attribute?.value);
}

/**
 * @param {unknown} value
 */
function parseJson(value) {
  if (typeof value !== "string" || value.trim().length === 0) {
    return null;
  }

  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/**
 * @param {unknown} value
 * @param {number} fallback
 */
function parsePositiveNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

/**
 * @param {string} reason
 * @param {CartTransformRunInput['cart']['lines'][number]} cartLine
 * @param {unknown} details
 */
function logTransformDebug(reason, cartLine, details = {}) {
  console.log(
    "artwork-price-transform",
    JSON.stringify({
      reason,
      cartLineId: cartLine.id,
      quantity: cartLine.quantity,
      merchandiseType: cartLine.merchandise.__typename,
      isCustomProduct: getRawAttributeValue(cartLine.isCustomProduct),
      baseitemId: getRawAttributeValue(cartLine.baseitemId),
      color: getRawAttributeValue(cartLine.color),
      size: getRawAttributeValue(cartLine.size),
      details,
    }),
  );
}

/**
 * @param {{ baseitemId: string, color: unknown, size: unknown }} selection
 */
function summarizeSelection(selection) {
  return {
    baseitemId: selection.baseitemId,
    color: isPlainObject(selection.color)
      ? {
          itemColor: toCleanString(selection.color.itemColor),
          itemColorDescription: toCleanString(
            selection.color.itemColorDescription,
          ),
        }
      : null,
    size: isPlainObject(selection.size)
      ? {
          itemSize: toCleanString(selection.size.itemSize),
          itemSizeDescription: toCleanString(
            selection.size.itemSizeDescription,
          ),
        }
      : null,
  };
}

/**
 * @param {number} amount
 */
function formatMoney(amount) {
  return amount.toFixed(2);
}

/**
 * @param {unknown} value
 */
function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param {unknown} value
 */
function toCleanString(value) {
  return typeof value === "string" ? value.trim() : "";
}
