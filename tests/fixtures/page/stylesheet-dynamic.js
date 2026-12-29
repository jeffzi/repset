import { bench } from "repset";

const { default: sheet } = await import("./stylesheet.css", { with: { type: "css" } });

for (const rule of sheet.cssRules) bench(rule.selectorText, () => rule.cssText);
