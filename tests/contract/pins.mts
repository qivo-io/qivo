/* Byte pins shared by the contract suites.
 *
 * The two tools/list sha256 hashes are copied VERBATIM from
 * convex/tests/mcp.test.ts (SHA_TOOLS_LEGACY / SHA_TOOLS_MODERN): the hash of
 * the legacy SSE `data:` payload (id 2) and of the whole modern JSON body (id 3).
 * If a tool's wire bytes ever change deliberately, regenerate BOTH pins there
 * first — this file only mirrors them. */

export const SHA_TOOLS_LEGACY = '84ae0c8ddcffddd8304a39c69b292aa45a28ebe688c4cf5664f8c0885cf6ae11'
export const SHA_TOOLS_MODERN = 'c7fb001be10dde357532234db15612276a9a573d1095d0339fc7372a0f742166'
