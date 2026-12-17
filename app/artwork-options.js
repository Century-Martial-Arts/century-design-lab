// A missing size on a rule withdraws the entire color. An empty size code
// identifies an actual sizeless combination (for example, a gear bag).
export function artworkGroups(payload) {
  const items = new Map();
  for (const variant of Array.isArray(payload?.variants)
    ? payload.variants
    : []) {
    const itemId = code(variant?.itemId);
    if (!itemId) continue;
    const color =
      code(variant.itemColor) || code(variant.itemColorDescription) || "Color";
    if (!items.has(itemId))
      items.set(itemId, {
        itemId,
        label: variant.itemDescription || itemId,
        colors: new Map(),
      });
    const colors = items.get(itemId).colors;
    if (!colors.has(color))
      colors.set(color, {
        color,
        label: variant.itemColorDescription || color,
        sizes: new Map(),
      });
    const sizes = colors.get(color).sizes;
    for (const row of Array.isArray(variant.itemSizeVariants)
      ? variant.itemSizeVariants
      : []) {
      if (!Number.isFinite(Number(row?.price)) || Number(row.price) <= 0)
        continue;
      const size = code(row.itemSize) || code(row.itemSizeDescription);
      sizes.set(size, {
        size,
        label: row.itemSizeDescription || size || "One size",
      });
    }
  }
  return Array.from(items.values(), (item) => ({
    ...item,
    colors: Array.from(item.colors.values(), (color) => ({
      ...color,
      sizes: [...color.sizes.values()],
    })).filter((color) => color.sizes.length),
  })).filter((item) => item.colors.length);
}

function code(value) {
  return typeof value === "string" ? value.trim() : "";
}

export function sameColor(rule, itemId, color) {
  return rule.itemId === itemId && rule.color === color;
}

export function isWithdrawn(rules, itemId, color, size) {
  return rules.some(
    (rule) =>
      sameColor(rule, itemId, color) &&
      (rule.sizeCode === undefined || rule.sizeCode === size),
  );
}

export function availableCount(groups, rules) {
  let count = 0;
  for (const { itemId, colors } of groups) {
    for (const { color, sizes } of colors) {
      count += sizes.filter(
        ({ size }) => !isWithdrawn(rules, itemId, color, size),
      ).length;
    }
  }
  return count;
}

export function validateRules(groups, rules) {
  if (!Array.isArray(rules)) return "Expected a list of disabled options.";
  for (const rule of rules) {
    if (!matchesImportedOption(groups, rule)) {
      return "The import does not contain that option. Reload the artwork and review your changes.";
    }
  }
  return availableCount(groups, rules)
    ? null
    : "Keep at least one purchasable combination available.";
}

export function matchesImportedOption(groups, rule) {
  const item = groups.find((item) => item.itemId === rule?.itemId);
  const color = item?.colors.find((entry) => entry.color === rule.color);
  return Boolean(
    color &&
    (rule.sizeCode === undefined ||
      color.sizes.some((row) => row.size === rule.sizeCode)),
  );
}
