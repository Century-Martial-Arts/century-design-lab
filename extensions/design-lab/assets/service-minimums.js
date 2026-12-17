"use strict";

(function () {
  const ROOT_SELECTOR = "[data-design-lab-minimums]";
  const READY_ATTRIBUTE = "data-design-lab-minimums-ready";
  const CHECKOUT_DISABLED_CLASS = "design-lab-minimums__checkout-disabled";
  const CHECKOUT_SELECTOR = [
    'button[name="checkout"]',
    'input[name="checkout"]',
    'a[href$="/checkout"]',
    'a[href*="/checkout?"]',
    'form[action$="/cart"] [type="submit"][name="checkout"]',
  ].join(",");

  function initAll() {
    document.querySelectorAll(ROOT_SELECTOR).forEach(init);
  }

  function init(root) {
    if (root.hasAttribute(READY_ATTRIBUTE)) {
      return;
    }

    root.setAttribute(READY_ATTRIBUTE, "true");

    const minimums = normalizeMinimums(
      parseJsonElement(root.querySelector("[data-design-lab-minimums-json]")),
    );

    if (!minimums) {
      root.hidden = true;
      return;
    }

    const state = {
      blocking: false,
      minimums,
      messages: root.querySelector("[data-design-lab-minimums-messages]"),
      root,
    };

    refresh(state);
    document.addEventListener("cart:updated", () => refresh(state));
    document.addEventListener("shopify:section:load", () => refresh(state));
    document.addEventListener(
      "click",
      (event) => handleCheckoutClick(event, state),
      true,
    );
    document.addEventListener("change", () => scheduleRefresh(state));
    document.addEventListener("click", () => scheduleRefresh(state));
  }

  async function refresh(state) {
    try {
      const cart = await fetchCart();
      const missingMinimums = getMissingMinimums(cart, state.minimums);
      render(state, missingMinimums);
      updateCheckoutControls(missingMinimums.length > 0);
    } catch (error) {
      console.warn(
        "Design Lab service minimums could not read the cart.",
        error,
      );
      state.root.hidden = true;
      state.blocking = false;
      updateCheckoutControls(false);
    }
  }

  function scheduleRefresh(state) {
    window.clearTimeout(state.refreshTimer);
    state.refreshTimer = window.setTimeout(() => refresh(state), 700);
  }

  async function fetchCart() {
    const response = await fetch(`${getRoutesRoot()}cart.js`, {
      headers: {
        Accept: "application/json",
      },
    });

    if (!response.ok) {
      throw new Error("Unable to fetch cart.");
    }

    return response.json();
  }

  function getMissingMinimums(cart, minimums) {
    const serviceQuantities = collectServiceQuantities(cart.items || []);

    return Object.entries(serviceQuantities)
      .filter(([serviceId, quantity]) => {
        const minimum = minimums[serviceId];
        return Number.isInteger(minimum) && quantity > 0 && quantity < minimum;
      })
      .map(([serviceId, quantity]) => {
        const minimum = minimums[serviceId];
        return {
          minimum,
          quantity,
          remaining: minimum - quantity,
          serviceId,
        };
      });
  }

  function collectServiceQuantities(items) {
    return items.reduce((serviceQuantities, item) => {
      const properties = item.properties || {};

      if (!isTruthy(properties.isCustomProduct)) {
        return serviceQuantities;
      }

      const customServices = parseJson(properties.customServices);
      if (!Array.isArray(customServices)) {
        return serviceQuantities;
      }

      for (const service of customServices) {
        if (!isPlainObject(service)) {
          continue;
        }

        const serviceId = cleanString(service.customServiceItem).toUpperCase();
        if (!serviceId) {
          continue;
        }

        const serviceQuantity = parsePositiveNumber(
          service.customServiceQuantity,
          1,
        );
        serviceQuantities[serviceId] =
          (serviceQuantities[serviceId] || 0) +
          Number(item.quantity || 0) * serviceQuantity;
      }

      return serviceQuantities;
    }, {});
  }

  function render(state, missingMinimums) {
    state.blocking = missingMinimums.length > 0;
    state.root.hidden = !state.blocking;

    if (!state.messages) {
      return;
    }

    state.messages.replaceChildren(
      ...missingMinimums.map((minimum) => {
        const message = document.createElement("p");
        message.className = "design-lab-minimums__message";

        message.append(
          document.createTextNode("Add "),
          createEmphasis(String(minimum.remaining)),
          document.createTextNode(" more item(s) using "),
          createEmphasis(minimum.serviceId),
          document.createTextNode(" to meet the "),
          createEmphasis(`minimum of ${minimum.minimum}`),
          document.createTextNode("."),
        );

        return message;
      }),
    );
  }

  function updateCheckoutControls(isDisabled) {
    document.querySelectorAll(CHECKOUT_SELECTOR).forEach((control) => {
      if (isDisabled) {
        control.classList.add(CHECKOUT_DISABLED_CLASS);
        control.setAttribute("aria-disabled", "true");

        if ("disabled" in control && !control.disabled) {
          control.dataset.designLabMinimumsDisabled = "true";
          control.disabled = true;
        } else {
          control.setAttribute("tabindex", "-1");
        }
      } else {
        control.classList.remove(CHECKOUT_DISABLED_CLASS);
        control.removeAttribute("aria-disabled");

        if (
          "disabled" in control &&
          control.dataset.designLabMinimumsDisabled === "true"
        ) {
          control.disabled = false;
          delete control.dataset.designLabMinimumsDisabled;
        } else {
          control.removeAttribute("tabindex");
        }
      }
    });
  }

  function handleCheckoutClick(event, state) {
    if (!state.blocking) {
      return;
    }

    const checkoutControl = event.target.closest(CHECKOUT_SELECTOR);
    if (!checkoutControl) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    state.root.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  function normalizeMinimums(value) {
    if (!isPlainObject(value)) {
      return null;
    }

    return Object.entries(value).reduce((minimums, [serviceId, minimum]) => {
      const normalizedServiceId = cleanString(serviceId).toUpperCase();
      const normalizedMinimum = Number(minimum);

      if (
        normalizedServiceId &&
        Number.isInteger(normalizedMinimum) &&
        normalizedMinimum > 0
      ) {
        minimums[normalizedServiceId] = normalizedMinimum;
      }

      return minimums;
    }, {});
  }

  function parseJsonElement(element) {
    if (!element) {
      return null;
    }

    return parseJson(element.textContent);
  }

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

  function parsePositiveNumber(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : fallback;
  }

  function isPlainObject(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }

  function isTruthy(value) {
    const normalizedValue = cleanString(value).toLowerCase();
    return (
      normalizedValue === "true" ||
      normalizedValue === "1" ||
      normalizedValue === "yes"
    );
  }

  function cleanString(value) {
    return typeof value === "string" ? value.trim() : "";
  }

  function createEmphasis(text) {
    const strong = document.createElement("strong");
    strong.className = "design-lab-minimums__emphasis";
    strong.textContent = text;
    return strong;
  }

  function getRoutesRoot() {
    return window.Shopify?.routes?.root || "/";
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initAll);
  } else {
    initAll();
  }

  document.addEventListener("shopify:section:load", initAll);
})();
