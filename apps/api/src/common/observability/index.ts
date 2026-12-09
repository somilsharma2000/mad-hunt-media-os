// apps/api/src/common/observability/index.ts — R29-E barrel.
// Correlation-id propagation, structured JSON logging, and local alert
// emission hooks. See each module header for contracts and honest
// limits (no metrics scraper, no paging — LOCAL_LOG_ONLY).
export * from "./correlation";
export * from "./structured-logger";
export * from "./alert-rules";
export * from "./alert-emitter";
export * from "./alert-signals";
export * from "./remaining-alert-signals";
export * from "./break-glass-use-audit";
export * from "./http-observability";
