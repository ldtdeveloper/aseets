FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev && npm install tsx@4
COPY tsconfig.json ./
COPY src ./src
COPY migrations ./migrations
ENV PORT=4000 UPLOAD_DIR=/data/uploads
EXPOSE 4000
CMD ["npx", "tsx", "src/index.ts"]
