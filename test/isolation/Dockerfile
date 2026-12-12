# Build only the dependency toolchain online. The actual test run has no network.
FROM docker.io/library/node:22.23.5-bookworm-slim
WORKDIR /work/commitflow-security-candidate
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund && npm cache clean --force
WORKDIR /app
USER 65534:65534
