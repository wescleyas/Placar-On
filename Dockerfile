# Placar — imagem de produção.
# Build: docker build -t placar .
# Rodar: docker run -p 8080:8080 -e PUBLIC_URL=https://seu-endereco-fixo placar

FROM node:22-alpine

WORKDIR /app

# Só o necessário para instalar: as dependências mudam pouco, então essa
# camada fica em cache e o rebuild é rápido.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

COPY server.js ./
COPY src ./src
COPY public ./public

# O cache em disco (arquivo de jogos, clipes, VAPID) e as assinaturas de push
# ficam em /app/.cache — o usuário `node` precisa poder escrever ali.
RUN mkdir -p /app/.cache && chown -R node:node /app

ENV NODE_ENV=production \
    PORT=8080 \
    HOST=0.0.0.0 \
    PLACAR_DATA_DIR=/app/.cache

EXPOSE 8080

USER node

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD wget -qO- http://127.0.0.1:8080/api/ping >/dev/null 2>&1 || exit 1

CMD ["node", "server.js"]
