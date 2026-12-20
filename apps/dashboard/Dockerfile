# Compliance dashboard.
#
# Built to static files and served by nginx. No Node in the runtime image —
# the dashboard is a bundle, not a server.

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json vite.config.ts index.html ./
COPY src ./src
RUN npm run build

FROM nginx:1.27-alpine AS runtime
COPY --from=build /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
# 127.0.0.1, not localhost. In this image localhost resolves to ::1 first and
# nginx listens on IPv4 only, so the check connected to an address nothing was
# bound to and reported the container unhealthy for seven days while it served
# every request correctly.
HEALTHCHECK --interval=30s --timeout=3s --retries=3 \
  CMD wget -qO- http://127.0.0.1/ >/dev/null || exit 1
