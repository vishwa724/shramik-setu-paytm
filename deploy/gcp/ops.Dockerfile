# Operations image for Google Cloud: migrations, demo seed and the ledger
# check, run as Cloud Run jobs against Cloud SQL. Same scripts as the
# docker-compose stack; only the way they are started changes.
FROM postgres:16-alpine
RUN apk add --no-cache bash curl
WORKDIR /work
COPY db ./db
COPY scripts ./scripts
ENTRYPOINT ["bash", "-c"]
