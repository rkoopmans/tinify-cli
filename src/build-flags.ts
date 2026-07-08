// Compile-time feature flags. Override via Bun's --define at build time.
// Example: bun build --define BUILD_REGISTER_ENABLED=true ...
declare const BUILD_REGISTER_ENABLED: boolean | undefined;

export const REGISTER_ENABLED: boolean =
  typeof BUILD_REGISTER_ENABLED !== "undefined" ? BUILD_REGISTER_ENABLED : false;
