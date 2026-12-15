import { bench } from "repset";

declare const document: { createElement(tag: string): { readonly tagName: string } };

bench("div", () => document.createElement("div").tagName);
