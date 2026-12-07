FROM node:20-alpine
WORKDIR /app
COPY services/orchestrator/package*.json ./
RUN npm install --omit=dev
COPY services/orchestrator/ ./
COPY proto/ ./proto/
ENV PROTO_PATH=/app/proto/telemetry.protoENV PORT=4005
EXPOSE 4005
HEALTHCHECK --interval=15s --timeout=3s --retries=5 CMD wget -qO- http://localhost:4005/health || exit 1
CMD ["node", "src/index.js"]
