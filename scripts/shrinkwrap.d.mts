export type BunLock = {
  // [ident, registry, metadata, integrity] per placement path.
  // biome-ignore lint/suspicious/noExplicitAny: bun.lock metadata is free-form.
  packages: Record<string, any[]>;
  [key: string]: unknown;
};
export type Shrinkwrap = {
  name: string;
  version: string;
  lockfileVersion: 3;
  requires: true;
  packages: Record<string, Record<string, unknown>>;
};
export declare function parseBunLock(text: string): BunLock;
export declare function shrinkwrapFromBunLock(
  lockText: string,
  packageJson: {
    name: string;
    version: string;
    license?: string;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
    peerDependenciesMeta?: Record<string, { optional?: boolean }>;
    bin?: unknown;
    engines?: unknown;
  },
): Shrinkwrap;
export declare function renderShrinkwrap(shrinkwrap: Shrinkwrap): string;
