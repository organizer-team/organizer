// The editor is shipped as one HTML file (assets/editor.html) bundled as a static asset.
const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);
config.resolver.assetExts.push("html");
module.exports = config;
