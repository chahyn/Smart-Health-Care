FROM node:20-alpine
WORKDIR /app
COPY services/gateway/package*.json ./
RUN npm install --omit=dev
COPY services/gateway/ ./
COPY proto/ ./proto/
ENV PROTO_PATH=/app/proto/telemetry.protoENV PORT=8080
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --retries=5 CMD wget -qO- http://localhost:8080/health || exit 1
CMD ["node", "src/index.js"]
