/**
 * The confirmation email a paid order sends. Square emails its own receipt;
 * this one carries what the receipt doesn't: the pickup day and time, the
 * pickup instructions and the order number. Styled like the reservation emails.
 */
import type { CarrierEmail } from "@archival/carrier";
import { lineName, money, optionsSummary, type PricedLine } from "./menu.ts";

export type Confirmation = {
  number: string;
  name: string;
  email: string;
  /** e.g. "Friday, December 11 at 12:30 PM" */
  pickup: string;
  lines: PricedLine[];
  subtotalCents: number;
  taxCents: number;
  tipCents: number;
  totalCents: number;
  instructions: string;
  address: string;
  siteUrl: string;
};

export type Message = { subject: string; text: string; html: string };

const INK = "#161410";
const INK_70 = "#4a463f";
const INK_50 = "#76716a";
const INK_30 = "#a8a299";
const BODY_FONT = "'Nunito', 'Avenir Next', 'Avenir', Helvetica, Arial, sans-serif";
const TITLE_FONT = `'Perrrot', ${BODY_FONT}`;

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char);

const fill = (template: string, vars: Record<string, string>): string =>
  template.replace(/\{(\w+)\}/g, (_, key) => (key in vars ? vars[key] : `{${key}}`));

const firstName = (name: string): string => name.trim().split(/\s+/)[0] || "there";

const lineText = (line: PricedLine): string => {
  const options = optionsSummary(line);
  return `${line.quantity} × ${lineName(line.item, line.variation)}${options ? ` (${options})` : ""} — ${money(line.totalCents)}`;
};

const totals = (order: Confirmation): [string, string][] => [
  ["Subtotal", money(order.subtotalCents)],
  ["Tax", money(order.taxCents)],
  ...(order.tipCents ? ([["Tip", money(order.tipCents)]] as [string, string][]) : []),
  ["Total", money(order.totalCents)],
];

const label = (text: string): string =>
  `<span style="font-family:${TITLE_FONT};font-size:12px;letter-spacing:0.18em;text-transform:uppercase;color:${INK_50};">${text}</span>`;

const row = (name: string, valueHtml: string, first: boolean): string =>
  `<tr><td style="padding:11px 16px 10px;${first ? "" : `border-top:1.5px solid ${INK};`}">` +
  `<table role="presentation" cellpadding="0" cellspacing="0" width="100%"><tr>` +
  `<td style="width:84px;vertical-align:top;padding-top:2px;">${label(name)}</td>` +
  `<td style="font-family:${BODY_FONT};font-size:15px;line-height:1.5;font-weight:700;color:${INK};">${valueHtml}</td>` +
  `</tr></table></td></tr>`;

const itemsHtml = (lines: PricedLine[]): string =>
  lines
    .map((line) => {
      const options = optionsSummary(line);
      return (
        `<div style="padding:2px 0;">${line.quantity} × ${escapeHtml(lineName(line.item, line.variation))}` +
        (options ? `<br><span style="font-weight:400;color:${INK_70};font-size:13px;">${escapeHtml(options)}</span>` : "") +
        `</div>`
      );
    })
    .join("");

const totalsHtml = (order: Confirmation): string =>
  totals(order)
    .map(
      ([name, value], index, all) =>
        `<tr><td style="font-family:${BODY_FONT};font-size:14px;line-height:1.7;color:${index === all.length - 1 ? INK : INK_70};${index === all.length - 1 ? "font-weight:700;" : ""}">${name}</td>` +
        `<td align="right" style="font-family:${BODY_FONT};font-size:14px;line-height:1.7;color:${index === all.length - 1 ? INK : INK_70};${index === all.length - 1 ? "font-weight:700;" : ""}">${value}</td></tr>`,
    )
    .join("");

const wave = `<div style="font-family:${BODY_FONT};font-size:15px;line-height:1;letter-spacing:0.18em;white-space:nowrap;overflow:hidden;color:${INK};" aria-hidden="true">~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~</div>`;

export const confirmationEmail = (subjectTemplate: string, order: Confirmation): Message => {
  const subject = fill(subjectTemplate || "Your Nice Dream order {number}", {
    number: order.number,
    pickup: order.pickup,
  }).replace(/\s+/g, " ").trim();

  const text = [
    `Hi ${firstName(order.name)},`,
    "",
    `Thanks for your order! It'll be ready for pickup on ${order.pickup}.`,
    "",
    `Order number: ${order.number}`,
    `Pickup: ${order.pickup}`,
    `Where: ${order.address}`,
    "",
    ...order.lines.map(lineText),
    "",
    ...totals(order).map(([name, value]) => `${name}: ${value}`),
    "",
    order.instructions,
    "",
    "Nice Dream · Sugar Water",
  ].join("\n");

  const site = (path: string) => `${order.siteUrl.replace(/\/+$/, "")}${path}`;
  const paragraph = `font-family:${BODY_FONT};font-size:15px;line-height:1.75;color:${INK_70};`;
  const sections = [
    `<tr><td align="center" style="padding:0 0 14px;"><img src="${site("/img/confirm-karen.png")}" width="150" height="150" alt="" style="display:block;width:150px;height:150px;border:0;"></td></tr>`,
    `<tr><td align="center" style="font-family:${TITLE_FONT};font-size:34px;line-height:1.1;letter-spacing:0.06em;text-transform:uppercase;font-weight:700;color:${INK};padding:0 0 18px;">Order<br>placed.</td></tr>`,
    `<tr><td align="center" style="padding:0 0 20px;">${wave}</td></tr>`,
    `<tr><td style="${paragraph}">Thanks, <strong style="color:${INK};">${escapeHtml(firstName(order.name))}</strong>! Your order will be ready for pickup on <strong style="color:${INK};">${escapeHtml(order.pickup)}</strong>.</td></tr>`,
    `<tr><td style="padding:20px 0 0;"><table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="border:1.5px solid ${INK};border-radius:11px;">` +
      row("Order", escapeHtml(order.number), true) +
      row("Pickup", escapeHtml(order.pickup), false) +
      row("Where", escapeHtml(order.address), false) +
      row("Items", itemsHtml(order.lines), false) +
      `</table></td></tr>`,
    `<tr><td style="padding:16px 4px 0;"><table role="presentation" cellpadding="0" cellspacing="0" width="100%">${totalsHtml(order)}</table></td></tr>`,
    `<tr><td style="padding:16px 0 0;"><div style="border:1.5px solid ${INK};border-radius:11px;background:#fbf7ee;padding:12px 15px;${paragraph}font-size:13px;line-height:1.65;">${escapeHtml(order.instructions)}</div></td></tr>`,
  ];

  const html =
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">` +
    `<style>@font-face{font-family:'Perrrot';src:url('${site("/fonts/perrrot.otf")}') format('opentype');font-weight:normal;font-style:normal;}</style>` +
    `<title>Order placed</title></head>` +
    `<body style="margin:0;padding:0;background:#ffffff;">` +
    `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="background:#ffffff;"><tr><td align="center" style="padding:36px 16px 48px;">` +
    `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="max-width:520px;">` +
    `<tr><td align="center" style="padding:0 0 22px;"><a href="${escapeHtml(site("/"))}"><img src="${site("/img/nice-dream-logo.png")}" width="184" alt="Nice Dream" style="display:block;width:184px;height:auto;border:0;"></a></td></tr>` +
    `<tr><td style="background:#ffffff;border:1.5px solid ${INK};border-radius:18px;padding:36px 32px 30px;box-shadow:7px 9px 0 rgba(22,20,16,0.9);">` +
    `<table role="presentation" cellpadding="0" cellspacing="0" width="100%">${sections.join("")}</table>` +
    `</td></tr>` +
    `<tr><td align="center" style="padding:26px 0 0;font-family:${TITLE_FONT};font-size:11px;letter-spacing:0.3em;text-transform:uppercase;color:${INK_30};">Nice Dream · Sugar Water</td></tr>` +
    `</table></td></tr></table></body></html>`;

  return { subject, text, html };
};

/** Never rejects: the order is already paid, so a failed send is only logged. */
export const sendConfirmation = async (
  email: CarrierEmail,
  from: string,
  replyTo: string,
  order: Confirmation,
  message: Message,
): Promise<void> => {
  try {
    await email.send({ ...(from ? { from } : {}), to: order.email, replyTo, ...message });
  } catch (error) {
    console.error(`Could not email the confirmation for order ${order.number}:`, error);
  }
};
