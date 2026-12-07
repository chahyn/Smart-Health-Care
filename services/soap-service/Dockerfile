FROM node:20-alpine
WORKDIR /app
COPY services/soap-service/package*.json ./
RUN npm install --omit=dev
COPY services/soap-service/ ./
ENV PORT=4001
EXPOSE 4001
HEALTHCHECK --interval=15s --timeout=3s --retries=5 CMD wget -qO- http://localhost:4001/health || exit 1
CMD ["node", "src/index.js"]
