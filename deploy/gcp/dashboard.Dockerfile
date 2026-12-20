# Dashboard for Cloud Run. Identical app build; the only change is that nginx
# proxies /v1 and /health to the API's Cloud Run URL instead of the compose
# hostname "api". The official nginx image renders /etc/nginx/templates/*.template
# with envsubst at start-up, so API_URL and API_HOST come from the deploy.
FROM node:22-alpine AS build
WORKDIR /app
COPY apps/dashboard/package.json apps/dashboard/package-lock.json ./
RUN npm ci
COPY apps/dashboard/tsconfig.json apps/dashboard/vite.config.ts apps/dashboard/index.html ./
COPY apps/dashboard/src ./src
RUN npm run build

FROM nginx:1.27-alpine
COPY --from=build /app/dist /usr/share/nginx/html
COPY deploy/gcp/nginx.conf.template /etc/nginx/templates/default.conf.template
ENV NGINX_ENVSUBST_FILTER="^API_"
EXPOSE 8080
