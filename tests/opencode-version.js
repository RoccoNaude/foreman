import assert from "node:assert/strict"

// Support claim: OpenCode V2 2.2.5 or newer (see shared/model-levels.md).
export function assertSupportedOpenCode(version) {
  assert.ok(/^2\./.test(version) && version.localeCompare("2.2.5", undefined, { numeric: true }) >= 0,
    `OpenCode V2 2.2.5 or newer required, found ${version}`)
}
