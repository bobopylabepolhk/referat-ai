FROM node:22-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
    texlive-latex-base \
    texlive-latex-recommended \
    texlive-latex-extra \
    texlive-lang-cyrillic \
    texlive-fonts-recommended \
    texlive-science \
    latexmk \
    cm-super \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy shared workspace packages built or buildable in place
COPY tex-editor/packages/document-model /app/tex-editor/packages/document-model
COPY tex-editor/packages/tex-exporter /app/tex-editor/packages/tex-exporter
COPY document-service /app/document-service

WORKDIR /app/tex-editor/packages/document-model
RUN npm install --ignore-scripts && npm run build

WORKDIR /app/tex-editor/packages/tex-exporter
RUN npm install --ignore-scripts && npm run build

WORKDIR /app/document-service
RUN npm install --omit=dev \
  && mkdir -p /var/lib/referat/artifacts \
  && chown -R node:node /app /var/lib/referat/artifacts

USER node

ENV NODE_ENV=production
ENV PORT=3000
ENV ARTIFACT_STORAGE_DIR=/var/lib/referat/artifacts
ENV TEX_ENGINE=pdflatex

EXPOSE 3000

CMD ["node", "--experimental-strip-types", "src/index.ts"]
