/**
 * The Python Battuta brings (plan of Flujos, §3): CPython 3.13 from python-build-standalone, its
 * «install_only_stripped» package, a whole Python that installs nothing in the system. One version,
 * pinned: for each system its package with its size and sha256 (they match the release's SHA256SUMS,
 * which is not signed: only these, written in Battuta's own code, are trusted), how many entries and
 * bytes of files it holds, the sha256 of its tree's list (extract-tree.ts, `treeText`: every path with
 * its type, size and sha256 or link) and where its interpreter is. A new Python is a change to this
 * file, measured again and reviewed like any other: before a version of Battuta is published, look
 * for a security fix of Python 3.13 and pin it (nobody else watches it).
 *
 * x64 Linux is the plain build (it runs on older processors too); musl for Alpine and other small images.
 */
export interface PythonAsset {
  /** The package's name in the release. */
  file: string;
  size: number;
  sha256: string;
  /** Entries in the archive (files and links; the folders are implied) and bytes of files in all. */
  files: number;
  bytes: number;
  /** sha256 of the tree's list, as `treeText` writes it. */
  tree: string;
  /** The interpreter, inside the tree. */
  exe: string;
}

export interface PythonRelease {
  /** Python's version, as the interpreter says it. */
  version: string;
  /** python-build-standalone's release, by its date. */
  build: string;
  /** Where the release's files are: an address on GitHub, the only host downloads may reach. */
  base: string;
  assets: Partial<Record<string, PythonAsset>>;
}

const NAME = 'cpython-3.13.18+20261208';

export const PYTHON_RELEASE: PythonRelease = {
  version: '3.13.18',
  build: '20261208',
  base: 'https://github.com/astral-sh/python-build-standalone/releases/download/20261208',
  assets: {
    'darwin-arm64': { file: `${NAME}-aarch64-apple-darwin-install_only_stripped.tar.gz`, size: 22533496, sha256: '84822e190b61355cb221ae0f376a29e386f0017e908876914c6bc0a15886b45a', files: 1755, bytes: 61436719, tree: 'a913129dd5eb905801b4d2cf9dcb0e241a960d5be2dd15e8a9bf17e108061c5b', exe: 'python/bin/python3.13' },
    'darwin-x64': { file: `${NAME}-x86_64-apple-darwin-install_only_stripped.tar.gz`, size: 22007255, sha256: '6680a3d717b40d522eb4b5bc3ee564b12d78e1b9dfb4a04630d8f158640aa1d0', files: 1752, bytes: 59721785, tree: '61859aaa88c07820a750f98cfddd585940b7807026e0530a88766e883910df02', exe: 'python/bin/python3.13' },
    'linux-arm64': { file: `${NAME}-aarch64-unknown-linux-gnu-install_only_stripped.tar.gz`, size: 26821183, sha256: 'a430cb35e503b93af0722a968e98e04eeb708b088de08b5c9961efe345cd7083', files: 4626, bytes: 73226049, tree: 'ba7548cf9c0686b989900eb3b832ebfb78d3aed10682f0eab9375cb4e2b86b5d', exe: 'python/bin/python3.13' },
    'linux-arm64-musl': { file: `${NAME}-aarch64-unknown-linux-musl-install_only_stripped.tar.gz`, size: 25358596, sha256: '77630ce7cdde88f9b72ccd64fc3d775451f89798cd1ba5f707eb427aea3e8c9e', files: 4623, bytes: 70822109, tree: 'afeee929840f71c92789b628215a39100f88076c69887e6b8af02fe3ffd82220', exe: 'python/bin/python3.13' },
    'linux-x64': { file: `${NAME}-x86_64-unknown-linux-gnu-install_only_stripped.tar.gz`, size: 31121343, sha256: '7bbc44ee15a9fc40f164506682064d1014695a9cbec99e3c1cba7ae7e37a2f4b', files: 4626, bytes: 92407388, tree: '98a47a1efaf6ff227254eb8ab1c802f069e6328b320358072c58dd715542f9a8', exe: 'python/bin/python3.13' },
    'linux-x64-musl': { file: `${NAME}-x86_64-unknown-linux-musl-install_only_stripped.tar.gz`, size: 25020285, sha256: '14fbb5f479529b1b4f16b865596881dbb4fc8c5636941800f0bc18c012effb71', files: 4623, bytes: 70340114, tree: '2f62ddf8b44b84c6e186b4850836ec8bbc604ca3e1d0e7c727502fd8ec8d84c4', exe: 'python/bin/python3.13' },
    'windows-arm64': { file: `${NAME}-aarch64-pc-windows-msvc-install_only_stripped.tar.gz`, size: 21406862, sha256: 'c1959375e663afd42bc970613eb234a53093678d7a10b4fed5ba9ebedd9add56', files: 3386, bytes: 64731918, tree: '2be6a2ebf03385004f9dc87b54aea311e18c98c0f279d384450789b6e1d4e5aa', exe: 'python/python.exe' },
    'windows-x64': { file: `${NAME}-x86_64-pc-windows-msvc-install_only_stripped.tar.gz`, size: 22422103, sha256: '6d098792842b513c60c6e96f087257553cc705b9e06e8d7a200e10021eaf1c05', files: 3386, bytes: 63852492, tree: '27969b419960bd361604c5dd7dbc64b68c4d75d18b67e613cd2d88227e6e916b', exe: 'python/python.exe' },
  },
};
