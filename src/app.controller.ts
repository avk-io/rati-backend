import { Controller, Get, Header, ServiceUnavailableException } from "@nestjs/common";
import { SkipThrottle } from "@nestjs/throttler";
import { PrismaService } from "./prisma/prisma.service";

const CHECKOUT_SCRIPT = `/**
 * Rati Checkout client — v1
 *
 * Drop this on the brand's site and point data-endpoint at the brand's own
 * server route. The brand server creates the Rati session with its secret API
 * key and returns { checkoutUrl }. No secret or price ever reaches the browser.
 *
 * <script src="https://api.rati.example/checkout.js"
 *         data-endpoint="/api/rati/checkout"></script>
 */
(function () {
  "use strict";

  if (window.RatiCheckout) return;

  var script = document.currentScript || document.querySelector('script[src*="checkout.js"]');
  var endpoint = script?.getAttribute("data-endpoint") || "/api/rati/checkout";
  var selector =
    script?.getAttribute("data-selector") ||
    ".rati-buy-now, [data-rati-checkout], #buy-now-btn";

  function parsePayload(btn) {
    if (!btn) return {};
    var dataset = btn.dataset || {};
    if (dataset.items) {
      try {
        return { items: JSON.parse(dataset.items) };
      } catch (e) {
        console.error("[Rati Checkout] data-items is not valid JSON");
      }
    }
    if (dataset.productName || dataset.itemName || dataset.name) {
      return {
        items: [
          {
            name: dataset.productName || dataset.itemName || dataset.name,
            quantity: parseInt(dataset.quantity || dataset.qty || "1", 10),
            sku: dataset.sku || dataset.productSku,
          },
        ],
      };
    }
    return {};
  }

  function redirectTo(url) {
    window.location.href = url;
  }

  function fail(btn, originalText, err) {
    console.error("[Rati Checkout]", err && err.message ? err.message : err);
    btn.disabled = false;
    btn.removeAttribute("aria-busy");
    btn.innerHTML = originalText;
    btn.dispatchEvent(
      new CustomEvent("rati:checkout-error", { bubbles: true, detail: { message: "Checkout failed" } }),
    );
  }

  function startCheckout(btn, payload) {
    if (!btn || btn.disabled || btn.getAttribute("aria-busy") === "true") return;
    var originalText = btn.innerHTML;
    btn.disabled = true;
    btn.setAttribute("aria-busy", "true");

    fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(payload),
    })
      .then(function (res) {
        if (!res.ok) throw new Error("Brand checkout endpoint returned " + res.status);
        return res.json();
      })
      .then(function (data) {
        var url = data.checkoutUrl || (data.data && data.data.checkoutUrl);
        if (!url) throw new Error("No checkoutUrl in response");
        redirectTo(url);
      })
      .catch(function (err) {
        fail(btn, originalText, err);
      });
  }

  function handleClick(e) {
    e.preventDefault();
    startCheckout(e.currentTarget, parsePayload(e.currentTarget));
  }

  function attachListeners() {
    var buttons = document.querySelectorAll(selector);
    for (var i = 0; i < buttons.length; i++) {
      var btn = buttons[i];
      if (!btn.getAttribute("data-rati-bound")) {
        btn.setAttribute("data-rati-bound", "true");
        btn.addEventListener("click", handleClick);
      }
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", attachListeners);
  } else {
    attachListeners();
  }

  window.RatiCheckout = {
    version: 1,
    init: attachListeners,
    buy: function (customPayload, button) {
      return startCheckout(button || null, customPayload || {});
    },
  };
})();
`;

@Controller()
export class AppController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  getInfo() {
    return {
      name: "Rati API",
      status: "ok",
      version: process.env.npm_package_version || "0.0.0",
      docs: "/checkout.js",
    };
  }

  @Get("health")
  @SkipThrottle()
  getHealth() {
    return { status: "ok", uptime: Math.round(process.uptime()) };
  }

  @Get("health/ready")
  @SkipThrottle()
  async getReady() {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return { status: "ready" };
    } catch {
      throw new ServiceUnavailableException("Database is not reachable");
    }
  }

  @Get("checkout.js")
  @Header("Content-Type", "application/javascript; charset=utf-8")
  @Header("Cache-Control", "public, max-age=300, stale-while-revalidate=60")
  getCheckoutScript(): string {
    return CHECKOUT_SCRIPT;
  }
}
