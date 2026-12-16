ARG FACTORY_BASE_IMAGE
FROM ${FACTORY_BASE_IMAGE}

# System packages, as root (the base image ends as agent).
USER root
# Node 26: package.json's engines, CI and the README ask for it; the base image has Node 22.
# Only the node binary is swapped in; the base image's npm, global Playwright and npm config stay.
# The same Node as the Assistant's image (packages/assistant/Dockerfile), for the build's architecture.
COPY --from=node:26.3.1-bookworm-slim /usr/local/bin/node /usr/local/bin/node
RUN node --version | grep -q '^v26\.'

USER agent
