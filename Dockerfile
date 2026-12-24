FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends aapt apksigner default-jre-headless ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY members.mjs inspect.mjs store.mjs server.mjs index.html ui.js style.css ./
RUN mkdir /data && chown node:node /data
ENV HOST=0.0.0.0 DATA_DIR=/data
USER node
EXPOSE 8787
CMD ["node","server.mjs"]
