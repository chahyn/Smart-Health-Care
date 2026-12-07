FROM node:20-alpine
WORKDIR /app
COPY services/graphql-service/package*.json ./
RUN npm install --omit=dev
COPY services/graphql-service/ ./
ENV PORT=4003
EXPOSE 4003
HEALTHCHECK --interval=15s --timeout=3s --retries=5 CMD wget -qO- http://localhost:4003/health || exit 1
CMD ["node", "src/index.js"]
