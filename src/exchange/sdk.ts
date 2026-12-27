/** Public, serializable data only. No paths, identity tokens or executable hooks. */
export const apiVersion = "squadron.exchange/v1";
export type Channel = "stable" | "beta" | "experimental";
export type Kind = "Plugin" | "Skill" | "Pack" | "Specialist" | "Blueprint";
export interface Target {
  kind: "Plugin" | "Skill";
  id: string;
  version: string;
  digest: string;
  size: number;
  channel: Channel;
}
export interface ExchangeIndex {
  apiVersion: typeof apiVersion;
  kind: "ExchangeIndex";
  origin: string;
  sequence: number;
  expires: string;
  releases: Target[];
  revoked: string[];
}
export interface Root {
  origin: string;
  namespaces: string[];
  threshold: number;
  keys: string[];
}
export interface RegistryPort {
  read(root: Root): { index: ExchangeIndex; digest: string; signers: number };
}
export interface Pack {
  apiVersion: typeof apiVersion;
  kind: "Pack";
  id: string;
  version: string;
  members: string[];
  license: string;
}
export interface PackageView {
  kind: Kind;
  id: string;
  version: string;
  digest: string;
  origin: string;
  size: number;
  publisher: string;
  license: string;
  channel: Channel;
  trust: string;
  signature: "UNSIGNED" | "VERIFIED_INDEX" | "NOT_VERIFIED";
  status: string;
  installed: boolean;
  permissions: string[];
  dependencies: string[];
  issues: string[];
  pinned: boolean;
}
export function handle(p: Pick<PackageView, "kind" | "id" | "version">) {
  return p.kind.toLowerCase() + ":" + p.id + "@" + p.version;
}
