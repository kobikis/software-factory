ARG FACTORY_BASE_IMAGE
FROM ${FACTORY_BASE_IMAGE}

# System packages, as root (the base image ends as agent).
USER root
# Node 26: package.json's engines, CI and the README ask for it; the base image has Node 22.
# Only the node binary, beside the base image's (whose node stays first on PATH for the factory's own
# commands): the Run Recipe's Boot and Test put /opt/node26/bin first on PATH for themselves, and the base
# image's npm, global Playwright and npm config stay in use. The same Node as packages/assistant/Dockerfile.
COPY --from=node:26.3.1-bookworm-slim /usr/local/bin/node /opt/node26/bin/node
RUN /opt/node26/bin/node --version | grep -q '^v26\.'

USER agent
