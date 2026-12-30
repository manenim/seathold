const { NodeSDK } = require("@opentelemetry/sdk-node");
const { HttpInstrumentation } = require("@opentelemetry/instrumentation-http");
const { PgInstrumentation } = require("@opentelemetry/instrumentation-pg");
const sdk = new NodeSDK({
  serviceName: "seathold",
  instrumentations: [
    new HttpInstrumentation(),
    new PgInstrumentation({ enhancedDatabaseReporting: false }),
  ],
});
sdk.start();
process.once("SIGTERM", () => sdk.shutdown().finally(() => process.exit(0)));
