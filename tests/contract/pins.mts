/* Byte pins shared by the contract suites.
 *
 * The two tools/list sha256 hashes are copied VERBATIM from
 * convex/tests/mcp.test.ts (SHA_TOOLS_LEGACY / SHA_TOOLS_MODERN): the hash of
 * the legacy SSE `data:` payload (id 2) and of the whole modern JSON body (id 3).
 * If a tool's wire bytes ever change deliberately, regenerate BOTH pins there
 * first — this file only mirrors them. */

export const SHA_TOOLS_LEGACY = '098a0260ab3aa2fd03beea4a292e06c69e08db14abf082b98a78093ebe11aa07'
export const SHA_TOOLS_MODERN = '5588a84356ec5af8a2d029d2df588ac9ecacc8017ebe5ee1e9070a75f6a07db8'
