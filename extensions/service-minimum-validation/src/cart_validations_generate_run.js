// @ts-check

/**
 * @typedef {import("../generated/api").CartValidationsGenerateRunInput} CartValidationsGenerateRunInput
 * @typedef {import("../generated/api").CartValidationsGenerateRunResult} CartValidationsGenerateRunResult
 */

/**
 * @param {CartValidationsGenerateRunInput} input
 * @returns {CartValidationsGenerateRunResult}
 */
export function cartValidationsGenerateRun(input) {
  if (input.buyerJourney.step === "CART_INTERACTION") {
    return buildResult([]);
  }

  const availabilityErrors = [];
  for (const line of input.cart.lines) {
    const message = withdrawnSelectionMessage(line);
    if (message) availabilityErrors.push({ target: "$.cart", message });
  }
  const minimums = getServiceMinimums(input);
  if (!minimums) return buildResult(availabilityErrors);

  const serviceQuantities = collectServiceQuantities(input.cart.lines);
  const errors = Object.entries(serviceQuantities)
    .filter(([serviceId, quantity]) => {
      const minimum = minimums[serviceId];
      return Number.isInteger(minimum) && quantity > 0 && quantity < minimum;
    })
    .map(([serviceId, quantity]) => {
      const minimum = minimums[serviceId];
      const remaining = minimum - quantity;
      return {
        message: `Add ${remaining} more item(s) using ${serviceId} to meet the minimum of ${minimum}.`,
        target: "$.cart",
      };
    });

  return buildResult([...availabilityErrors, ...errors]);
}

/** @param {CartValidationsGenerateRunInput['cart']['lines'][number]} line */
function withdrawnSelectionMessage(line) {
  const merchandise = line.merchandise;
  if (merchandise?.__typename !== "ProductVariant") return "";
  const rules = merchandise.product.disabledOptions?.jsonValue;
  if (!Array.isArray(rules) || !rules.length) return "";

  const itemId = toCleanString(line.baseitemId?.value);
  const color = parseJson(line.color?.value);
  const size = parseJson(line.size?.value);
  if (!isCustomArtworkLine(line) || !itemId || !isPlainObject(color) || !isPlainObject(size)) {
    return `Choose an available option for ${merchandise.product.title} before checking out.`;
  }
  const colorCode = toCleanString(color.itemColor) || toCleanString(color.itemColorDescription) || "Color";
  const sizeCode = toCleanString(size.itemSize) || toCleanString(size.itemSizeDescription);
  // Older sizeless carts used "Size" in both fields.
  const sizeless = sizeCode.toLowerCase() === "size" && toCleanString(size.itemSizeDescription).toLowerCase() === "size";
  const withdrawn = rules.some(rule => rule?.itemId === itemId && rule.color === colorCode &&
    (rule.sizeCode === undefined || rule.sizeCode === sizeCode || (sizeless && rule.sizeCode === "")));
  if (!withdrawn) return "";
  const selection = [toCleanString(size.itemSizeDescription) || sizeCode, toCleanString(color.itemColorDescription) || colorCode]
    .filter(label => label && label.toLowerCase() !== "size").join(" / ");
  const title = toCleanString(line.lineTitle?.value) || [merchandise.product.title, selection].filter(Boolean).join(" - ");
  return `${title} is no longer available. Remove it or choose another option.`;
}

/**
 * @param {CartValidationsGenerateRunInput} input
 */
function getServiceMinimums(input) {
  const rawMinimums =
    input.shop.serviceMinimums?.jsonValue ??
    parseJson(input.shop.serviceMinimums?.value);

  if (!isPlainObject(rawMinimums)) {
    return null;
  }

  return Object.entries(rawMinimums).reduce((minimums, [serviceId, value]) => {
    const normalizedServiceId = toCleanString(serviceId).toUpperCase();
    const minimum = Number(value);

    if (normalizedServiceId && Number.isInteger(minimum) && minimum > 0) {
      minimums[normalizedServiceId] = minimum;
    }

    return minimums;
  }, {});
}

/**
 * @param {CartValidationsGenerateRunInput['cart']['lines']} cartLines
 */
function collectServiceQuantities(cartLines) {
  return cartLines.reduce((serviceQuantities, cartLine) => {
    if (!isCustomArtworkLine(cartLine)) {
      return serviceQuantities;
    }

    const customServices = parseJson(cartLine.customServices?.value);
    if (!Array.isArray(customServices)) {
      return serviceQuantities;
    }

    for (const service of customServices) {
      if (!isPlainObject(service)) {
        continue;
      }

      const serviceId = toCleanString(service.customServiceItem).toUpperCase();
      if (!serviceId) {
        continue;
      }

      const serviceQuantity = parsePositiveNumber(
        service.customServiceQuantity,
        1,
      );
      serviceQuantities[serviceId] =
        (serviceQuantities[serviceId] || 0) +
        cartLine.quantity * serviceQuantity;
    }

    return serviceQuantities;
  }, {});
}

/**
 * @param {CartValidationsGenerateRunInput['cart']['lines'][number]} cartLine
 */
function isCustomArtworkLine(cartLine) {
  const value = toCleanString(cartLine.isCustomProduct?.value).toLowerCase();
  return value === "true" || value === "1" || value === "yes";
}

/**
 * @param {{ message: string, target: string }[]} errors
 * @returns {CartValidationsGenerateRunResult}
 */
function buildResult(errors) {
  return {
    operations: [
      {
        validationAdd: {
          errors,
        },
      },
    ],
  };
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
