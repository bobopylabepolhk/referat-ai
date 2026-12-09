FROM node:22-bookworm-slim

WORKDIR /app

COPY tex-editor/packages/document-model /app/tex-editor/packages/document-model
COPY skills /app/skills
COPY referat-core /app/referat-core

WORKDIR /app/tex-editor/packages/document-model
RUN npm install --ignore-scripts && npm run build

WORKDIR /app/referat-core
RUN npm install --omit=dev \
  && mkdir -p /var/lib/referat/artifacts \
  && chown -R node:node /app /var/lib/referat/artifacts

USER node

ENV NODE_ENV=production
ENV PORT=3100
ENV ARTIFACT_STORAGE_DIR=/var/lib/referat/artifacts
ENV SKILLS_DIR=/app/skills
ENV LOG_LEVEL=info

EXPOSE 3100

CMD ["node", "--experimental-strip-types", "src/index.ts"]
