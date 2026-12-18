import type { BinaryRelease } from './assistant-binary.ts';

/**
 * The OpenCode Battuta runs: one version, pinned. Each platform's archive from its release on
 * GitHub, with its size and sha256 (they match the release's SHA256SUMS, which is not signed: the
 * sums are written here, in Battuta's own code, and only this copy is trusted), and the one
 * executable inside it with its own size and sha256. A new OpenCode is a change to this file,
 * measured again and reviewed like any other. On x64, the «baseline» builds: they run on older
 * processors too (the others need newer instructions).
 *
 * Before pinning a new version, check its tools again: every tool that reads files must ask,
 * and only the short list in `OPENCODE_ALLOWED` (src/core/opencode-launch.ts) may run without asking.
 * `test/opencode-real-outside.test.ts`, run with the new program, fails when the tools it offers change.
 */
export const OPENCODE_RELEASE: BinaryRelease = {
  id: 'opencode',
  version: '2.3.0',
  base: 'https://github.com/anomalyco/opencode/releases/download/v2.3.0',
  assets: {
    'darwin-arm64': { file: 'opencode-darwin-arm64.zip', size: 108043550, sha256: '7907df2b12720a840fbb49c5b978b9b82925b6bf75479a5fd216afa8932b6702', member: 'opencode', binarySize: 223583968, binarySha256: '9f3147cae4ca323827d3ca39451b0d3431b2906e79a08e9b09d1eb34bb703f52' },
    'darwin-x64': { file: 'opencode-darwin-x64-baseline.zip', size: 113407056, sha256: 'b4985f65e2e4d624ebe5a490df66cbbce06a4146b8ddfab86473f73c2cc57ea2', member: 'opencode', binarySize: 238289120, binarySha256: 'e3d8af509109b820369a3782f5062867f10b29edc5e7b0bd20ddfb34a1e867fb' },
    'linux-arm64': { file: 'opencode-linux-arm64.tar.gz', size: 120097883, sha256: '3207fb5cdec448d479242c0f1a14f4f7bdfcad3a79209b5eb8f9003725e93711', member: 'opencode', binarySize: 245681144, binarySha256: '5c7d89bc2d5fa5d83cc7768b813ca671368e70b8b9eda9d1ca9e6ec6b66d8ce0' },
    'linux-arm64-musl': { file: 'opencode-linux-arm64-musl.tar.gz', size: 119406453, sha256: 'a0c7a2cbde0f888fe784e31170332f738db1f110509dc3981f5a2760c6323c40', member: 'opencode', binarySize: 245505128, binarySha256: 'f093a3ea0b1572176c5d95504e910fc25d35dfe460cce466fcb6d64c1547951c' },
    'linux-x64': { file: 'opencode-linux-x64-baseline.tar.gz', size: 121569810, sha256: 'fc0f81522aceeabac47693d88389efa2bc517ce74c2c38fd6967819fcc6e4d3b', member: 'opencode', binarySize: 250685616, binarySha256: '2e0e4656521ca56e5ba16a00d48429958b8105b3fa6466710a4350e68759381f' },
    'linux-x64-musl': { file: 'opencode-linux-x64-baseline-musl.tar.gz', size: 121385777, sha256: 'dcefa5e90cbd3dc37f7d9741854854021b4b4d495644a6c2bfaf5b0c1634c986', member: 'opencode', binarySize: 252884392, binarySha256: '9e0cb0e096666f955c3f72d1b517fd2cb5cca65c2876e1012492d955fc974a7b' },
    'windows-arm64': { file: 'opencode-windows-arm64.zip', size: 117824331, sha256: '86217da9616447404b96c599bee08a1c2d932c92fb58b0f60cfe835e2b61926a', member: 'opencode.exe', binarySize: 237135240, binarySha256: '34ca6637c30ea332d7ba43c8bf889062ce49441752ce1f4f784ff30264668a0b' },
    'windows-x64': { file: 'opencode-windows-x64-baseline.zip', size: 124586663, sha256: 'a3abde3f736a1b51acb28466001333189184507096cb2fe0d684fe822cbd37ec', member: 'opencode.exe', binarySize: 257553288, binarySha256: '2359208e2f81539fd16eb755a4d8a747e87c6fd5cd59a49bb552f8a610d33eb9' },
  },
};
