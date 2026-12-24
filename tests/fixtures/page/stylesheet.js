import { bench } from "repset";

import sheet from "./stylesheet.css" with { type: "css" };

for (const rule of sheet.cssRules) bench(rule.selectorText, () => rule.cssText);
