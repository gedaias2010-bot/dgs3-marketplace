# Dgs3 marketplace - Node puro, sem dependências externas
FROM node:24-alpine

WORKDIR /app

# Código (não há node_modules a instalar - zero dependências)
COPY package.json ./
COPY server.js ./
COPY public ./public

# Persistência: monte um volume persistente em /app/data (ex.: Render disk, Fly volume, volume Docker)
RUN mkdir -p /app/data
VOLUME ["/app/data"]

ENV NODE_ENV=production \
    PORT=3000 \
    HOST=0.0.0.0

EXPOSE 3000

CMD ["node", "server.js"]
