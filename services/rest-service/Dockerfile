FROM node:20-alpine
WORKDIR /app
COPY services/rest-service/package*.json ./
RUN npm install --omit=dev
COPY services/rest-service/ ./
ENV PORT=4002
EXPOSE 4002
HEALTHCHECK --interval=15s --timeout=3s --retries=5 CMD wget -qO- http://localhost:4002/health || exit 1
CMD ["node", "src/index.js"]
