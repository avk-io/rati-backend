import bwipjs from "bwip-js";

import type { LabelBrand, LabelOrder, LabelShipment } from "./adapter";

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function rupees(paise: number): string {
  return `₹${(paise / 100).toFixed(2)}`;
}

function barcodeSvg(awb: string): string {
  try {
    return bwipjs.toSVG({
      bcid: "code128",
      text: awb,
      scale: 3,
      height: 10,
      includetext: false,
      paddingwidth: 0,
      paddingheight: 0,
    });
  } catch {
    // A barcode failure must not produce a fake barcode; the AWB is still
    // printed in full below the empty frame.
    return "";
  }
}

/**
 * 4x6 shipping label rendered entirely from shipment data.
 *
 * Nothing is stored: the route renders this on every request from the shipment,
 * order and brand rows, so a label can never drift from the shipment it belongs
 * to.
 */
export function renderLabelHtml(
  shipment: LabelShipment,
  order: LabelOrder,
  brand: LabelBrand,
): string {
  const payment =
    order.paymentMode === "cod"
      ? `COD ${rupees(order.codAmountPaise)}`
      : "PREPAID";

  const addressLine = [order.address.house, order.address.landmark]
    .filter(Boolean)
    .join(", ");

  const pickupLine = [
    brand.pickup.house,
    brand.pickup.landmark,
    `${brand.pickup.city}, ${brand.pickup.state} ${brand.pickup.pincode}`,
  ]
    .filter(Boolean)
    .join(", ");

  const items = order.items
    .map((item) => `${escapeHtml(item.name)} × ${item.quantity}`)
    .join(" · ");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(shipment.awb)} — ${escapeHtml(shipment.courier)} label</title>
<style>
  @page { size: 4in 6in; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body {
    width: 4in; height: 6in;
    font-family: "Helvetica Neue", Arial, sans-serif;
    color: #000; background: #fff;
    padding: 5mm;
    display: flex; flex-direction: column; gap: 3mm;
    font-size: 9pt; line-height: 1.25;
  }
  .row { display: flex; justify-content: space-between; align-items: flex-start; gap: 4mm; }
  .courier { font-size: 15pt; font-weight: 800; letter-spacing: .2px; }
  .service { font-size: 8pt; text-transform: uppercase; letter-spacing: .6px; }
  .demo {
    border: 1.2pt solid #000; padding: 1mm 2mm; font-size: 7pt;
    font-weight: 800; letter-spacing: .5px; white-space: nowrap;
  }
  .barcode { border-top: 1pt solid #000; border-bottom: 1pt solid #000; padding: 2mm 0; text-align: center; }
  .barcode svg { width: 100%; height: auto; max-height: 16mm; }
  .awb { font-family: "Courier New", monospace; font-size: 16pt; font-weight: 700; letter-spacing: 2px; }
  .label { font-size: 6.5pt; text-transform: uppercase; letter-spacing: .7px; color: #333; }
  .block { border: 1pt solid #000; padding: 2mm; }
  .block.grow { flex: 1; }
  .name { font-size: 11pt; font-weight: 700; }
  .phone { font-family: "Courier New", monospace; font-size: 10pt; font-weight: 700; }
  .pay { font-size: 12pt; font-weight: 800; }
  table { width: 100%; border-collapse: collapse; font-size: 8pt; }
  td { padding: 1mm 0; vertical-align: top; }
  td.k { color: #333; width: 34%; }
  .items { font-size: 7.5pt; }
  .sold { border-top: 1pt dashed #000; padding-top: 1.5mm; font-size: 7pt; }
  .foot { font-size: 6.5pt; text-align: center; margin-top: auto; }
  @media print { .toolbar { display: none !important; } }
  .toolbar {
    position: fixed; top: 8px; left: 8px; right: 8px;
    display: flex; gap: 8px; justify-content: center;
    font-family: system-ui, sans-serif;
  }
  .toolbar button {
    font: inherit; font-size: 13px; padding: 8px 14px; cursor: pointer;
    border-radius: 6px; border: 1px solid #111; background: #111; color: #fff;
  }
  .toolbar button.secondary { background: #fff; color: #111; }
</style>
</head>
<body>
  <div class="toolbar">
    <button onclick="window.print()">Print / Save as PDF</button>
    <button class="secondary" onclick="window.close()">Close</button>
  </div>

  <div class="row">
    <div>
      <div class="courier">${escapeHtml(shipment.courier)}</div>
      <div class="service">${escapeHtml(shipment.service)}${shipment.serviceCode ? ` · ${escapeHtml(shipment.serviceCode)}` : ""}</div>
    </div>
    ${shipment.isDemo ? '<div class="demo">DEMO · NOT A REAL BOOKING</div>' : ""}
  </div>

  <div class="barcode">
    ${barcodeSvg(shipment.awb)}
    <div class="awb">${escapeHtml(shipment.awb)}</div>
  </div>

  <div class="block">
    <div class="label">Ship to</div>
    <div class="name">${escapeHtml(order.customer.name)}</div>
    <div>${escapeHtml(addressLine)}</div>
    <div>${escapeHtml(order.city)}, ${escapeHtml(order.state)} <strong>${escapeHtml(order.pincode)}</strong></div>
    <div class="phone">${escapeHtml(order.customer.phone)}</div>
  </div>

  <div class="row">
    <div class="block" style="flex:1">
      <div class="label">Payment</div>
      <div class="pay">${escapeHtml(payment)}</div>
    </div>
    <div class="block" style="flex:1">
      <div class="label">Weight</div>
      <div class="pay">${(shipment.weightGrams / 1000).toFixed(2)} kg</div>
    </div>
  </div>

  <table>
    <tr><td class="k">Order</td><td><strong>${escapeHtml(order.orderRef)}</strong></td></tr>
    <tr><td class="k">Pickup</td><td>${escapeHtml(shipment.pickupDate)}</td></tr>
    <tr><td class="k">Expected</td><td>${escapeHtml(shipment.expectedDelivery)}</td></tr>
    <tr><td class="k">Contents</td><td class="items">${items || "—"}</td></tr>
  </table>

  <div class="sold">
    <div class="label">Sold by</div>
    <div><strong>${escapeHtml(brand.name)}</strong></div>
    <div>${escapeHtml(pickupLine)}</div>
  </div>

  <div class="foot">
    ${shipment.isDemo
      ? "Demo shipment generated in the Rati dashboard. No courier was contacted."
      : `Pickup reference: ${escapeHtml(shipment.serviceCode ?? shipment.awb)}`}
  </div>
</body>
</html>`;
}
