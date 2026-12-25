# syntax=docker/dockerfile:1

# ---- build -------------------------------------------------------------------
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run lint && npm run build

# ---- runtime -----------------------------------------------------------------
FROM nginxinc/nginx-unprivileged:1.27-alpine
ENV GUACAMOLE_UPSTREAM=http://guacamole:8080/guacamole \
    CUSTOM_API_UPSTREAM=http://custom-api:3001 \
    NGINX_RESOLVER=127.0.0.11 \
    TRUSTED_PROXY_CIDRS="127.0.0.1,::1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fc00::/7"
COPY --chmod=755 nginx/15-trusted-proxies.sh /docker-entrypoint.d/15-trusted-proxies.sh
COPY nginx/default.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 8080
