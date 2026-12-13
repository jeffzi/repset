// Makes this process report the runtime versions the `PRETEND_VERSIONS` variable holds as JSON.

const text = process.env["PRETEND_VERSIONS"] ?? "";
const pretended: unknown = JSON.parse(text);

// Anything else would leave the real versions in place, and a test could pass on them.
const entries: [string, unknown][] =
  typeof pretended === "object" && pretended !== null ? Object.entries(pretended) : [];
const holdsVersions = entries.every(
  ([runtime, version]) => ["node", "bun"].includes(runtime) && typeof version === "string",
);
if (entries.length === 0 || !holdsVersions) {
  throw new TypeError(`PRETEND_VERSIONS holds no Node or Bun versions: ${text}`);
}

Object.defineProperty(process, "versions", {
  value: { ...process.versions, ...Object.fromEntries(entries) },
});
