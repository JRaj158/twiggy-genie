FROM node:24-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build && mkdir -p /app/var
ENV PORT=8787
ENV HOST=0.0.0.0
ENV SQLITE_PATH=/app/var/twiggy.sqlite
EXPOSE 8787
CMD ["node","scripts/local.mjs"]
