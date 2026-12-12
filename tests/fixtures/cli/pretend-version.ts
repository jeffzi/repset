// Makes this process report the runtime versions the `PRETEND_VERSIONS` variable holds as JSON.

const pretended: unknown = JSON.parse(process.env["PRETEND_VERSIONS"] ?? "");

Object.defineProperty(process, "versions", {
  value: Object.assign({ ...process.versions }, pretended),
});
