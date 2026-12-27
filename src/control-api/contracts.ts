export const uiProtocolVersion = 1 as const;
export interface Surface {
  apiVersion: "squadron/v3";
  kind: "WorkbenchSurface";
  id: string;
  version: "1.0.0";
  publisher: "vectorplane";
  route: string;
  group: "workspace" | "assurance" | "operations";
  en: string;
  pt: string;
  permission: string;
  source: string;
  activation: "on-demand";
  dependencies: string[];
  retention: "memory";
  navigation: "keyboard";
  evidence: string;
}
