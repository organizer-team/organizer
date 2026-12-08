// `require("./assets/editor.html")` returns a Metro asset module id.
declare module "*.html" {
  const asset: number;
  export default asset;
}
