const path = require('path');
const grpc = require('@grpc/grpc-js');
const loader = require('@grpc/proto-loader');
const PROTO_PATH = process.env.PROTO_PATH || path.join(__dirname, '../../../proto/telemetry.proto');
const def = loader.loadSync(PROTO_PATH, { keepCase: false, longs: Number, enums: String, defaults: true, oneofs: true });
module.exports = { grpc, telemetry: grpc.loadPackageDefinition(def).smarthealth.telemetry.v1 };
