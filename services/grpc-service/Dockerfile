FROM node:20-alpine
WORKDIR /app
COPY services/grpc-service/package*.json ./
RUN npm install --omit=dev
COPY services/grpc-service/ ./
COPY proto/ ./proto/
ENV PROTO_PATH=/app/proto/telemetry.proto PORT=4004
EXPOSE 4004
HEALTHCHECK --interval=15s --timeout=3s --retries=5 CMD nc -z localhost 4004 || exit 1
# Le capteur IoT virtuel réutilise cette image : command: ["node","src/sensor-simulator.js"]
CMD ["node", "src/index.js"]
