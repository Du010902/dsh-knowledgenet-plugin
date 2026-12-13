/** build.mjs 内联的面板样式及上游图引擎用到的构建常量。 */
declare module "kn-panel-css" {
  export const KN_PANEL_CSS: string;
}

interface ImportMeta {
  readonly env: { readonly DEV: boolean };
}
