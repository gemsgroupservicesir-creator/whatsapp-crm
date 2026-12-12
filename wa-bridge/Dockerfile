FROM node:22-slim

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git && rm -rf /var/lib/apt/lists/*

COPY package*.json ./
RUN npm ci --omit=dev

COPY src ./src

ENV NODE_ENV=production
ENV PORT=3001
ENV SESSIONS_DIR=/data/sessions

RUN mkdir -p /data/sessions

EXPOSE 3001

CMD ["node", "src/index.mjs"]
